package main

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"sort"
	"strings"
	"time"
)

const (
	dateForm  = "2006-01-02"
	stampForm = "2006-01-02T15:04"
)

// plan is what is needed to work out when an event takes place. Times are the
// ones on the clock in the event's time zone, never UTC.
type plan struct {
	start, end string // "2006-01-02T15:04", or "2006-01-02" with the end day included
	allDay     bool
	zone       string // empty = the family's own
	rule       string
	skip       []string // dates that were removed or changed on their own
}

type occurrence struct {
	key        string // the date in the series, used to change one date
	start, end time.Time
}

func (p plan) location(home *time.Location) *time.Location {
	if p.zone == "" || p.allDay {
		return home
	}
	if l, err := time.LoadLocation(p.zone); err == nil {
		return l
	}
	return home
}

// between lists the occurrences that touch the time from..to. For all-day
// events, start and end are midnights at home and end is the day after.
func (p plan) between(from, to time.Time, home *time.Location) []occurrence {
	form := stampForm
	if p.allDay {
		form = dateForm
	}
	s, err := time.Parse(form, p.start)
	if err != nil {
		return nil
	}
	e, err := time.Parse(form, p.end)
	if err != nil || e.Before(s) {
		e = s
	}
	if p.allDay {
		e = e.AddDate(0, 0, 1)
	}
	length := e.Sub(s) // measured on the clock, so it survives a clock change
	loc := p.location(home)
	first := civil(s.Year(), s.Month(), s.Day())
	clock := s.Sub(first)
	at := func(t time.Time) time.Time {
		return time.Date(t.Year(), t.Month(), t.Day(), t.Hour(), t.Minute(), 0, 0, loc)
	}
	var out []occurrence
	add := func(d time.Time) {
		key := d.Format(dateForm)
		for _, x := range p.skip {
			if x == key {
				return
			}
		}
		o := occurrence{key, at(d.Add(clock)), at(d.Add(clock + length))}
		if o.start.Before(to) && (o.end.After(from) || o.end.Equal(o.start) && !o.start.Before(from)) {
			out = append(out, o)
		}
	}
	r, err := parseRule(p.rule)
	if r == nil || err != nil {
		add(first)
		return out
	}
	r.each(first, civil(to.Year(), to.Month(), to.Day()).AddDate(0, 0, 1), func(d time.Time) bool {
		add(d)
		return true
	})
	return out
}

type calItem struct {
	ID       string   `json:"id"`
	Kind     string   `json:"kind"` // event, birthday, outside
	Key      string   `json:"key"`
	Title    string   `json:"title"`
	Place    string   `json:"place,omitempty"`
	Notes    string   `json:"notes,omitempty"`
	AllDay   bool     `json:"all_day"`
	Start    string   `json:"start"`
	End      string   `json:"end"` // all day: the last day, included
	People   []string `json:"people"`
	Color    string   `json:"color,omitempty"`
	Calendar string   `json:"calendar,omitempty"`
	Repeats  bool     `json:"repeats"`
	Age      int      `json:"age,omitempty"`
}

func (o occurrence) item(home *time.Location, allDay bool) calItem {
	it := calItem{Key: o.key, AllDay: allDay, People: []string{}}
	if allDay {
		it.Start, it.End = o.start.Format(dateForm), o.end.AddDate(0, 0, -1).Format(dateForm)
	} else {
		it.Start, it.End = o.start.In(home).Format(stampForm), o.end.In(home).Format(stampForm)
	}
	return it
}

type storedEvent struct {
	plan
	id, title, place, notes, color string
	people                         []string
	reminders                      []int
	updated                        int64
}

func jsonList[T any](s string) []T {
	var out []T
	if s != "" {
		_ = json.Unmarshal([]byte(s), &out)
	}
	return out
}

func (s *server) loadEvents() ([]storedEvent, error) {
	rows, err := s.db.Query(`SELECT id,title,place,notes,color,people,reminders,starts,ends,all_day,zone,rule,skip,updated_at FROM events`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []storedEvent
	for rows.Next() {
		var e storedEvent
		var people, reminders, skip string
		if err := rows.Scan(&e.id, &e.title, &e.place, &e.notes, &e.color, &people, &reminders, &e.start, &e.end, &e.allDay, &e.zone, &e.rule, &skip, &e.updated); err != nil {
			return nil, err
		}
		e.people, e.reminders, e.skip = jsonList[string](people), jsonList[int](reminders), jsonList[string](skip)
		out = append(out, e)
	}
	return out, rows.Err()
}

type birthday struct {
	id, name string
	born     time.Time
}

func (s *server) birthdays() ([]birthday, error) {
	rows, err := s.db.Query(`SELECT id,name,birthday FROM people WHERE birthday<>''`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []birthday
	for rows.Next() {
		var b birthday
		var d string
		if err := rows.Scan(&b.id, &b.name, &d); err != nil {
			return nil, err
		}
		if b.born, err = time.Parse(dateForm, d); err == nil {
			out = append(out, b)
		}
	}
	return out, rows.Err()
}

// inYear gives the day a birthday is celebrated: 29 February moves to the 28th.
func (b birthday) inYear(y int) time.Time {
	return civil(y, b.born.Month(), min(b.born.Day(), daysIn(y, b.born.Month())))
}

func (s *server) calendarItems(from, to time.Time) ([]calItem, error) {
	items := []calItem{}
	events, err := s.loadEvents()
	if err != nil {
		return nil, err
	}
	for _, e := range events {
		for _, o := range e.between(from, to, s.home) {
			it := o.item(s.home, e.allDay)
			it.ID, it.Kind, it.Title, it.Place, it.Notes, it.Color, it.Repeats = e.id, "event", e.title, e.place, e.notes, e.color, e.rule != ""
			if e.people != nil {
				it.People = e.people
			}
			items = append(items, it)
		}
	}
	births, err := s.birthdays()
	if err != nil {
		return nil, err
	}
	for _, b := range births {
		for y := from.Year(); y <= to.Year(); y++ {
			d := b.inYear(y)
			day := time.Date(y, d.Month(), d.Day(), 0, 0, 0, 0, s.home)
			if y < b.born.Year() || !day.Before(to) || !day.AddDate(0, 0, 1).After(from) {
				continue
			}
			k := d.Format(dateForm)
			items = append(items, calItem{ID: b.id, Kind: "birthday", Key: k, Title: b.name, AllDay: true, Start: k, End: k, People: []string{b.id}, Age: y - b.born.Year()})
		}
	}
	rows, err := s.db.Query(`SELECT o.id,o.title,o.place,o.notes,o.starts,o.ends,o.all_day,o.zone,o.rule,o.skip,c.name,c.color FROM outside_events o JOIN outside_calendars c ON c.id=o.calendar WHERE c.hidden=0`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var p plan
		var it calItem
		var skip string
		if err := rows.Scan(&it.ID, &it.Title, &it.Place, &it.Notes, &p.start, &p.end, &p.allDay, &p.zone, &p.rule, &skip, &it.Calendar, &it.Color); err != nil {
			return nil, err
		}
		p.skip = jsonList[string](skip)
		for _, o := range p.between(from, to, s.home) {
			x := o.item(s.home, p.allDay)
			x.ID, x.Title, x.Place, x.Notes, x.Calendar, x.Color, x.Kind, x.Repeats = it.ID, it.Title, it.Place, it.Notes, it.Calendar, it.Color, "outside", p.rule != ""
			items = append(items, x)
		}
	}
	sort.SliceStable(items, func(i, j int) bool {
		a, b := items[i], items[j]
		if a.Start[:10] != b.Start[:10] {
			return a.Start < b.Start
		}
		if a.AllDay != b.AllDay {
			return a.AllDay
		}
		if a.Start != b.Start {
			return a.Start < b.Start
		}
		return a.Title < b.Title
	})
	return items, rows.Err()
}

func (s *server) handleCalendar(w http.ResponseWriter, r *http.Request, _ *person) error {
	from, err1 := time.ParseInLocation(dateForm, r.URL.Query().Get("from"), s.home)
	to, err2 := time.ParseInLocation(dateForm, r.URL.Query().Get("to"), s.home)
	if err1 != nil || err2 != nil || to.Before(from) || to.Sub(from) > 800*24*time.Hour {
		return bad("Choose a period of up to two years.")
	}
	items, err := s.calendarItems(from, to.AddDate(0, 0, 1))
	if err != nil {
		return err
	}
	return reply(w, items)
}

// handleChangeOne changes or removes a single date of a repeating event. The
// date leaves the series; a change continues as an event of its own.
func (s *server) handleChangeOne(w http.ResponseWriter, r *http.Request, me *person) error {
	id, key := r.PathValue("id"), r.PathValue("date")
	var body struct {
		Event map[string]any `json:"event"` // nil = remove the date
	}
	if err := readJSON(r, &body); err != nil {
		return err
	}
	col := collections["events"]
	var made map[string]any
	err := s.inTx(func(tx *sql.Tx) error {
		old, err := getRow(tx, col, id)
		if err != nil {
			return err
		}
		if old["rule"] == "" {
			return bad("This event does not repeat.")
		}
		p := planOf(old)
		day, err := time.ParseInLocation(dateForm, key, s.home)
		if err != nil {
			return bad("That date is not part of the event.")
		}
		found := false
		// Two days either side, because the event may live in another time zone.
		for _, o := range p.between(day.AddDate(0, 0, -2), day.AddDate(0, 0, 3), s.home) {
			found = found || o.key == key
		}
		if !found {
			return bad("That date is not part of the event.")
		}
		skip := append(p.skip, key)
		sort.Strings(skip)
		if _, err := s.save(tx, col, id, map[string]any{"skip": toAny(skip)}, me); err != nil {
			return err
		}
		if body.Event == nil {
			return nil
		}
		delete(body.Event, "id")
		body.Event["rule"], body.Event["skip"] = "", []any{}
		body.Event["series"], body.Event["series_date"] = id, key
		made, err = s.save(tx, col, "", body.Event, me)
		return err
	})
	if err != nil {
		return err
	}
	s.changed("events")
	if made == nil {
		made = map[string]any{}
	}
	return reply(w, made)
}

func toAny(in []string) []any {
	out := make([]any, len(in))
	for i, v := range in {
		out[i] = v
	}
	return out
}

func strs(v any) []string {
	var out []string
	list, _ := v.([]any)
	for _, x := range list {
		if t, ok := x.(string); ok {
			out = append(out, t)
		}
	}
	return out
}

func planOf(row map[string]any) plan {
	return plan{start: str(row["starts"]), end: str(row["ends"]), allDay: row["all_day"] == true, zone: str(row["zone"]), rule: str(row["rule"]), skip: strs(row["skip"])}
}

func checkEvent(_ *server, _ *sql.Tx, old, row map[string]any, _ *person) error {
	p := planOf(row)
	form := stampForm
	if p.allDay {
		form = dateForm
		row["zone"] = ""
	}
	start, err1 := time.Parse(form, p.start)
	end, err2 := time.Parse(form, p.end)
	if err1 != nil || err2 != nil {
		return bad("Set a start and an end.")
	}
	if end.Before(start) {
		return bad("The end is before the start.")
	}
	if p.zone != "" {
		if _, err := time.LoadLocation(p.zone); err != nil {
			return bad("Unknown time zone.")
		}
	}
	if _, err := parseRule(p.rule); err != nil {
		return bad("This repeat is not supported.")
	}
	row["rule"] = strings.TrimPrefix(strings.ToUpper(p.rule), "RRULE:")
	// Moving the first date shifts the whole series, so earlier removed dates
	// no longer point at the right days. Shift them by the same distance.
	if old != nil && len(p.skip) > 0 && str(old["starts"]) != p.start {
		if was, err := time.Parse(dateForm, str(old["starts"])[:10]); err == nil {
			now, _ := time.Parse(dateForm, p.start[:10])
			if days := int(now.Sub(was).Hours() / 24); days != 0 && days > -7 && days < 7 {
				for i, k := range p.skip {
					if d, err := time.Parse(dateForm, k); err == nil {
						p.skip[i] = d.AddDate(0, 0, days).Format(dateForm)
					}
				}
				row["skip"] = toAny(p.skip)
			}
		}
	}
	return nil
}
