package main

import (
	"database/sql"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// Calendar files (.ics): reading outside calendars and imported files, and
// writing ours for the calendar apps on the phones.

type fileEvent struct {
	plan
	uid, title, place, notes string
	reminders                []int
	recurID                  string // set on a changed date of a series
	cancelled                bool
}

type icsLine struct {
	name   string
	params map[string]string
	value  string
}

func icsLines(text string) []icsLine {
	text = strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\r", "\n")
	text = strings.ReplaceAll(strings.ReplaceAll(text, "\n ", ""), "\n\t", "") // long lines are folded
	var out []icsLine
	for _, l := range strings.Split(text, "\n") {
		quoted, colon := false, -1
		var cuts []int
		for i := 0; i < len(l) && colon < 0; i++ {
			switch {
			case l[i] == '"':
				quoted = !quoted
			case quoted:
			case l[i] == ';':
				cuts = append(cuts, i)
			case l[i] == ':':
				colon = i
			}
		}
		if colon < 0 {
			continue
		}
		cuts = append(cuts, colon)
		x := icsLine{name: strings.ToUpper(l[:cuts[0]]), params: map[string]string{}, value: l[colon+1:]}
		for i := 0; i+1 < len(cuts); i++ {
			k, v, _ := strings.Cut(l[cuts[i]+1:cuts[i+1]], "=")
			x.params[strings.ToUpper(k)] = strings.Trim(v, `"`)
		}
		out = append(out, x)
	}
	return out
}

var (
	unescape = strings.NewReplacer(`\\`, `\`, `\n`, "\n", `\N`, "\n", `\,`, ",", `\;`, ";")
	escape   = strings.NewReplacer(`\`, `\\`, "\r", "", "\n", `\n`, ",", `\,`, ";", `\;`)
)

// Outlook writes its own names for time zones.
var outlookZones = map[string]string{"W. Europe Standard Time": "Europe/Berlin", "Central European Standard Time": "Europe/Warsaw", "Romance Standard Time": "Europe/Paris", "Central Europe Standard Time": "Europe/Budapest",
	"GMT Standard Time": "Europe/London", "India Standard Time": "Asia/Kolkata", "Eastern Standard Time": "America/New_York", "Pacific Standard Time": "America/Los_Angeles", "UTC": "UTC"}

func (x icsLine) zone() string {
	z := x.params["TZID"]
	if strings.HasSuffix(x.value, "Z") {
		return "UTC"
	}
	if o, ok := outlookZones[z]; ok {
		return o
	}
	if z != "" && z != "Local" {
		if _, err := time.LoadLocation(z); err == nil {
			return z
		}
	}
	return ""
}

// moment reads a date or a time into our own notation.
func (x icsLine) moment() (stamp string, day bool, err error) {
	v := strings.TrimSuffix(strings.TrimSpace(x.value), "Z")
	if x.params["VALUE"] == "DATE" || len(v) == 8 {
		t, err := time.Parse("20060102", v)
		return t.Format(dateForm), true, err
	}
	t, err := time.Parse("20060102T150405", v)
	return t.Format(stampForm), false, err
}

func icsLength(v string) (time.Duration, error) {
	neg := strings.HasPrefix(v, "-")
	v = strings.TrimLeft(v, "+-")
	if !strings.HasPrefix(v, "P") {
		return 0, errors.New("length")
	}
	var total time.Duration
	n := ""
	units := map[rune]time.Duration{'W': 7 * 24 * time.Hour, 'D': 24 * time.Hour, 'H': time.Hour, 'M': time.Minute, 'S': time.Second}
	for _, c := range v[1:] {
		if c >= '0' && c <= '9' {
			n += string(c)
			continue
		}
		if c == 'T' {
			continue
		}
		k, err := strconv.Atoi(n)
		if err != nil || units[c] == 0 || k > 100000 {
			return 0, errors.New("length")
		}
		total += time.Duration(k) * units[c]
		n = ""
	}
	if neg {
		total = -total
	}
	return total, nil
}

func clip(s string, n int) string {
	s = strings.ToValidUTF8(s, "")
	if utf8.RuneCountInString(s) > n {
		return string([]rune(s)[:n])
	}
	return s
}

// readCalendar returns the events of a file and how many it could not use.
func (s *server) readCalendar(text string) ([]fileEvent, int, error) {
	lines := icsLines(text)
	if len(lines) == 0 || lines[0].name != "BEGIN" && !strings.Contains(text, "BEGIN:VCALENDAR") {
		return nil, 0, bad("This is not a calendar file.")
	}
	var out []fileEvent
	failed := 0
	var cur []icsLine
	depth, alarm := 0, 0
	for _, l := range lines {
		up := strings.ToUpper(l.value)
		switch {
		case l.name == "BEGIN" && up == "VEVENT":
			cur, depth = nil, 1
		case l.name == "END" && up == "VEVENT" && depth > 0:
			depth, alarm = 0, 0
			e, err := s.readEvent(cur)
			if err != nil {
				failed++
			} else {
				out = append(out, e)
			}
			if len(out) > 5000 {
				return nil, 0, bad("That calendar has more than 5,000 events.")
			}
		case depth > 0 && l.name == "BEGIN":
			alarm++
		case depth > 0 && l.name == "END":
			alarm--
		case depth > 0:
			if alarm > 0 {
				if l.name != "TRIGGER" {
					continue
				}
			}
			cur = append(cur, l)
		}
	}
	// A changed date is its own event; the series must leave that date out.
	index := map[string]int{}
	for i, e := range out {
		if e.recurID == "" {
			index[e.uid] = i
		}
	}
	kept := out[:0:0]
	for _, e := range out {
		if e.recurID != "" {
			if i, ok := index[e.uid]; ok {
				out[i].skip = append(out[i].skip, e.recurID)
			}
		}
	}
	for _, e := range out {
		if !e.cancelled {
			kept = append(kept, e)
		}
	}
	return kept, failed, nil
}

func (s *server) readEvent(lines []icsLine) (fileEvent, error) {
	var e fileEvent
	var start, end *icsLine
	var length time.Duration
	var skips, recur []icsLine
	untilZulu := false
	for i, l := range lines {
		switch l.name {
		case "UID":
			e.uid = clip(l.value, 400)
		case "SUMMARY":
			e.title = clip(strings.TrimSpace(unescape.Replace(l.value)), 400)
		case "LOCATION":
			e.place = clip(strings.ReplaceAll(unescape.Replace(l.value), "\n", ", "), 400)
		case "DESCRIPTION":
			e.notes = clip(unescape.Replace(l.value), 8000)
		case "STATUS":
			e.cancelled = strings.EqualFold(l.value, "CANCELLED")
		case "DTSTART":
			start = &lines[i]
		case "DTEND":
			end = &lines[i]
		case "DURATION":
			var err error
			if length, err = icsLength(l.value); err != nil {
				return e, err
			}
		case "RRULE":
			e.rule = strings.ToUpper(l.value)
		case "EXDATE":
			for _, v := range strings.Split(l.value, ",") {
				skips = append(skips, icsLine{params: l.params, value: v})
			}
		case "RECURRENCE-ID":
			recur = append(recur, l)
		case "TRIGGER":
			if d, err := icsLength(l.value); err == nil && d <= 0 && d > -60*24*time.Hour && len(e.reminders) < 5 {
				e.reminders = append(e.reminders, int(-d/time.Minute))
			}
		}
	}
	if start == nil {
		return e, errors.New("no start")
	}
	if e.title == "" {
		e.title = "Untitled"
	}
	var err error
	if e.start, e.allDay, err = start.moment(); err != nil {
		return e, err
	}
	e.zone = start.zone()
	if e.allDay {
		e.zone = ""
	}
	form := stampForm
	if e.allDay {
		form = dateForm
	}
	from, _ := time.Parse(form, e.start)
	to := from.Add(length)
	if end != nil {
		v, day, err := end.moment()
		if err != nil || day != e.allDay {
			return e, errors.New("end")
		}
		to, _ = time.Parse(form, v)
		if !e.allDay && end.zone() != start.zone() {
			// Starts and ends in different zones, like a flight.
			a := e.location(s.home())
			b := plan{zone: end.zone()}.location(s.home())
			real := time.Date(to.Year(), to.Month(), to.Day(), to.Hour(), to.Minute(), 0, 0, b).In(a)
			to, _ = time.Parse(form, real.Format(form))
		}
	} else if e.allDay && length == 0 {
		to = from.AddDate(0, 0, 1)
	}
	if e.allDay {
		to = to.AddDate(0, 0, -1) // files name the day after
	}
	if to.Before(from) {
		to = from
	}
	e.end = to.Format(form)
	inZone := func(l icsLine) string { // the date in the event's own zone
		v, day, err := l.moment()
		if err != nil {
			return ""
		}
		if day || l.zone() == e.zone {
			return v[:10]
		}
		t, _ := time.Parse(stampForm, v)
		l2 := plan{zone: l.zone()}.location(s.home())
		return time.Date(t.Year(), t.Month(), t.Day(), t.Hour(), t.Minute(), 0, 0, l2).In(e.location(s.home())).Format(dateForm)
	}
	for _, l := range skips {
		if d := inZone(l); d != "" {
			e.skip = append(e.skip, d)
		}
	}
	for _, l := range recur {
		if d := inZone(l); d != "" {
			e.recurID = d
		}
		e.rule = ""
	}
	if e.rule != "" {
		r, err := parseRule(e.rule)
		if err != nil {
			return e, err
		}
		untilZulu = strings.HasSuffix(r.untilRaw, "Z")
		if len(r.untilRaw) > 8 {
			// "Until" can be a moment. Turn it into the last date that counts.
			u := icsLine{params: map[string]string{}, value: r.untilRaw}
			v, _, err := u.moment()
			if err != nil {
				return e, err
			}
			t, _ := time.Parse(stampForm, v)
			if untilZulu {
				t, _ = time.Parse(stampForm, t.In(e.location(s.home())).Format(stampForm))
			}
			if !e.allDay && t.Format("15:04") < from.Format("15:04") {
				t = t.AddDate(0, 0, -1)
			}
			e.rule = strings.Replace(e.rule, "UNTIL="+r.untilRaw, "UNTIL="+t.Format("20060102"), 1)
		}
	}
	return e, nil
}

// fileKey names an event of a file, also after it changed there.
func fileKey(e fileEvent) string {
	if e.uid == "" {
		return ""
	}
	return digest(e.uid + "/" + e.recurID)[:40]
}

// ---- Outside calendars ----

const maxCalendarFile = 10 << 20

func checkOutside(_ *server, tx *sql.Tx, old, _ map[string]any, _ *person) error {
	if old != nil {
		return nil
	}
	var n int
	if err := tx.QueryRow("SELECT count(*) FROM outside_calendars").Scan(&n); err != nil {
		return err
	}
	if n >= 10 {
		return bad("Ten calendars are the most. Stop following one first.")
	}
	return nil
}

func checkExtra(_ *server, _ *sql.Tx, _, row map[string]any, _ *person) error {
	if len(strs(row["people"])) > 50 || len(row["reminders"].([]any)) > 5 {
		return bad("Five reminders are the most.")
	}
	return nil
}

// named finds the people whose name, first name or nickname stands in a text.
func named(people []map[string]any, text string) []string {
	words := " " + strings.Join(strings.FieldsFunc(strings.ToLower(text), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }), " ") + " "
	var out []string
	for _, p := range people {
		full := strings.ToLower(str(p["name"]))
		first, _, _ := strings.Cut(full, " ")
		names := []string{full, first}
		for _, n := range strs(p["nicknames"]) {
			names = append(names, strings.ToLower(n))
		}
		for _, n := range names {
			n = strings.Join(strings.FieldsFunc(n, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }), " ")
			if n != "" && (strings.Contains(words, " "+n+" ") || strings.Contains(words, " "+n+"s ")) {
				out = append(out, str(p["id"]))
				break
			}
		}
	}
	return out
}

// outsideEvents gives the events of the followed calendars, with what the
// family added to them. The same event in two calendars counts once.
func (s *server) outsideEvents(withReminders bool) ([]storedEvent, error) {
	extras := map[string]map[string]any{}
	l, err := readRows(s.db, collections["outside_extras"], "")
	if err != nil {
		return nil, err
	}
	reminded := false
	for _, x := range l {
		extras[str(x["key"])] = x
		reminded = reminded || len(x["reminders"].([]any)) > 0
	}
	if withReminders && !reminded {
		return nil, nil
	}
	people, err := readRows(s.db, collections["people"], "")
	if err != nil {
		return nil, err
	}
	rows, err := s.db.Query(`SELECT o.id,o.title,o.place,o.notes,o.starts,o.ends,o.all_day,o.zone,o.rule,o.skip,o.uid,c.name,c.color,c.people,c.by_name FROM outside_events o JOIN outside_calendars c ON c.id=o.calendar WHERE c.hidden=0 ORDER BY c.created_at,o.rowid`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	seen := map[string]bool{}
	var out []storedEvent
	for rows.Next() {
		var e storedEvent
		var skip, uid, who string
		var byName bool
		if err := rows.Scan(&e.id, &e.title, &e.place, &e.notes, &e.start, &e.end, &e.allDay, &e.zone, &e.rule, &skip, &uid, &e.calendar, &e.color, &who, &byName); err != nil {
			return nil, err
		}
		if uid != "" && seen[uid] {
			continue
		}
		seen[uid], e.extra = true, uid
		e.skip, e.people = jsonList[string](skip), jsonList[string](who)
		if byName {
			if found := named(people, e.title); len(found) > 0 {
				e.people, e.color = found, "" // in the colours of these people
			}
		}
		if x := extras[uid]; x != nil && uid != "" {
			if p := strs(x["people"]); len(p) > 0 {
				e.people, e.color = p, ""
			}
			for _, m := range x["reminders"].([]any) {
				n, _ := wholeNumber(m)
				e.reminders = append(e.reminders, int(n))
			}
			if t := str(x["notes"]); t != "" {
				e.notes = strings.TrimSpace(t + "\n\n" + e.notes)
			}
			e.updated = num(x["updated_at"])
		}
		if !withReminders || len(e.reminders) > 0 {
			out = append(out, e)
		}
	}
	return out, rows.Err()
}

func (s *server) refreshAll() {
	rows, err := readRows(s.db, collections["outside_calendars"], "")
	if err != nil {
		log.Printf("outside calendars: %v", err)
		return
	}
	for _, c := range rows {
		s.refreshOne(str(c["id"]))
	}
}

func (s *server) fetchCalendar(address, source string) (string, error) {
	req, err := http.NewRequest("GET", address, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "FamilyCalendar/1.0")
	client := s.push.client
	if source != "" {
		l, err := s.linkOf(source)
		if err != nil || hostOf(l.address) != req.URL.Host {
			return "", errors.New("This calendar belongs to a connection that no longer exists.")
		}
		l.auth(req)
		client = s.connect
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", errors.New("The calendar's server can't be reached.")
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		if resp.StatusCode == 401 || resp.StatusCode == 403 {
			return "", errors.New("This address needs a sign-in. Use the private or secret link of the calendar.")
		}
		return "", fmt.Errorf("The calendar's server answered with code %d. Check the link.", resp.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, maxCalendarFile+1))
	if err != nil {
		return "", errors.New("The calendar could not be loaded completely.")
	}
	if len(b) > maxCalendarFile {
		return "", errors.New("That calendar is larger than 10 MB.")
	}
	if strings.Contains(strings.ToLower(string(b[:min(len(b), 1000)])), "<html") {
		return "", errors.New("This address shows a web page, not a calendar. Look for the link that ends in .ics.")
	}
	return string(b), nil
}

// refreshOne loads a calendar again. If that fails, its last known events stay.
func (s *server) refreshOne(id string) {
	s.refreshing.Lock()
	defer s.refreshing.Unlock()
	row, err := getRow(s.db, collections["outside_calendars"], id)
	if err != nil {
		return
	}
	var stored, address string
	if err := s.db.QueryRow("SELECT url FROM outside_calendars WHERE id=?", id).Scan(&stored); err != nil {
		return
	}
	text := ""
	if address, err = s.reveal(stored); err == nil {
		text, err = s.fetchCalendar(address, str(row["source"]))
	}
	var events []fileEvent
	if err == nil {
		events, _, err = s.readCalendar(text)
	}
	problem := ""
	if err != nil {
		problem = err.Error()
	}
	err = s.inTx(func(tx *sql.Tx) error {
		if _, err := getRow(tx, collections["outside_calendars"], id); err != nil {
			return err // removed while loading
		}
		if problem == "" {
			if _, err := tx.Exec("DELETE FROM outside_events WHERE calendar=?", id); err != nil {
				return err
			}
			add, err := tx.Prepare("INSERT INTO outside_events(id,calendar,title,place,notes,starts,ends,all_day,zone,rule,skip,uid) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
			if err != nil {
				return err
			}
			defer add.Close()
			for _, e := range events {
				if _, err := add.Exec(newID(), id, e.title, e.place, e.notes, e.start, e.end, e.allDay, e.zone, e.rule, listText(e.skip), fileKey(e)); err != nil {
					return err
				}
			}
		}
		if problem == "" {
			if _, err := tx.Exec("UPDATE outside_calendars SET events=? WHERE id=?", len(events), id); err != nil {
				return err
			}
		}
		_, err := tx.Exec("UPDATE outside_calendars SET checked_at=?, problem=? WHERE id=?", s.now().UnixMilli(), problem, id)
		return err
	})
	if err != nil && !errors.Is(err, errGone) {
		log.Printf("outside calendar: %v", err)
	}
	s.changed("outside_calendars", "calendar")
}

func listText(v []string) string {
	if len(v) == 0 {
		return "[]"
	}
	return `["` + strings.Join(v, `","`) + `"]`
}

func (s *server) handleRefresh(w http.ResponseWriter, _ *http.Request, _ *person) error {
	go s.refreshAll()
	return reply(w, map[string]any{"ok": true})
}

// handleImportFile takes a calendar file over into our own calendar. Importing
// the same file again updates what changed in it. With ?try=1 it only counts.
func (s *server) handleImportFile(w http.ResponseWriter, r *http.Request, me *person) error {
	b, err := io.ReadAll(r.Body)
	if err != nil || len(b) > maxCalendarFile {
		return bad("That file is larger than 10 MB.")
	}
	events, failed, err := s.readCalendar(string(b))
	if err != nil {
		return err
	}
	if len(events) == 0 {
		return bad("There are no events in this file.")
	}
	q := r.URL.Query()
	try, byName := q.Get("try") != "", q.Get("names") != ""
	people, err := readRows(s.db, collections["people"], "")
	if err != nil {
		return err
	}
	count := map[string]int{"added": 0, "updated": 0, "known": 0, "failed": failed, "several": 0, "nobody": 0}
	col := collections["events"]
	undo := errors.New("only counting")
	err = s.inTx(func(tx *sql.Tx) error {
		for _, e := range events {
			key := fileKey(e)
			who := named(people, e.title)
			if len(who) > 1 {
				count["several"]++
			} else if len(who) == 0 {
				count["nobody"]++
			}
			reminders := []any{}
			for _, m := range e.reminders {
				reminders = append(reminders, m)
			}
			put := map[string]any{"title": e.title, "place": e.place, "notes": e.notes, "starts": e.start, "ends": e.end, "all_day": e.allDay, "zone": e.zone, "rule": e.rule, "skip": toAny(e.skip)}
			id, sign := "", digest(e.title + "\n" + e.place + "\n" + e.notes + "\n" + e.start + e.end + e.zone + e.rule + strings.Join(e.skip, ","))[:20]
			if key != "" {
				var had string
				err := tx.QueryRow("SELECT id,file_sign FROM events WHERE file_uid=?", key).Scan(&id, &had)
				if err != nil && !errors.Is(err, sql.ErrNoRows) {
					return err
				}
				if err == nil && had == sign {
					count["known"]++ // also when the family changed its copy
					continue
				}
			}
			put["file_uid"], put["file_sign"] = key, sign
			if id == "" {
				put["reminders"] = reminders
				if byName {
					put["people"] = toAny(who)
				}
			}
			_, err := s.save(tx, col, id, put, nil)
			var u *userError
			if errors.As(err, &u) {
				count["failed"]++
				continue
			} else if err != nil {
				return err
			}
			if id == "" {
				count["added"]++
			} else {
				count["updated"]++
			}
		}
		if try {
			return undo
		}
		return nil
	})
	if err != nil && err != undo {
		return err
	}
	if !try {
		s.changed("events", "calendar")
	}
	return reply(w, count)
}

// ---- Our calendar for other apps ----

func (s *server) handleLink(w http.ResponseWriter, _ *http.Request, _ *person) error {
	link := ""
	if t := s.setting("calendar_token"); t != "" {
		link = s.baseURL + "/calendar-link/" + t + ".ics"
	}
	return reply(w, map[string]string{"link": link})
}

// handleNewLink makes a new private link, which also ends the old one.
func (s *server) handleNewLink(w http.ResponseWriter, r *http.Request, me *person) error {
	var in struct{ Off bool }
	if err := readJSON(r, &in); err != nil {
		return err
	}
	t := ""
	if !in.Off {
		t = secret()
	}
	if err := setSetting(s.db, "calendar_token", t); err != nil {
		return err
	}
	return s.handleLink(w, r, me)
}

const berlinZone = "BEGIN:VTIMEZONE\r\nTZID:Europe/Berlin\r\nBEGIN:DAYLIGHT\r\nTZOFFSETFROM:+0100\r\nTZOFFSETTO:+0200\r\nTZNAME:CEST\r\nDTSTART:19810329T020000\r\nRRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU\r\nEND:DAYLIGHT\r\nBEGIN:STANDARD\r\nTZOFFSETFROM:+0200\r\nTZOFFSETTO:+0100\r\nTZNAME:CET\r\nDTSTART:19961027T030000\r\nRRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\n"

func (s *server) handleCalendarFile(w http.ResponseWriter, r *http.Request, _ *person) error {
	token, want := strings.TrimSuffix(r.PathValue("token"), ".ics"), s.setting("calendar_token")
	if want == "" || digest(token) != digest(want) {
		return errGone
	}
	text, err := s.calendarFile()
	if err != nil {
		return err
	}
	w.Header().Set("Content-Type", "text/calendar; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_, err = io.WriteString(w, text)
	return err
}

func (s *server) calendarFile() (string, error) {
	events, err := s.loadEvents()
	if err != nil {
		return "", err
	}
	births, err := s.birthdays()
	if err != nil {
		return "", err
	}
	var b strings.Builder
	line := func(l string) {
		// At most 75 bytes a line, never cutting through a letter.
		for room := 75; len(l) > room; room = 74 {
			cut := room
			for !utf8.RuneStart(l[cut]) {
				cut--
			}
			b.WriteString(l[:cut] + "\r\n ")
			l = l[cut:]
		}
		b.WriteString(l + "\r\n")
	}
	host := "family"
	if u, err := url.Parse(s.baseURL); err == nil {
		host = u.Hostname()
	}
	stamp := s.now().UTC().Format("20060102T150405Z")
	b.WriteString("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//VA Family Tracker//EN\r\nCALSCALE:GREGORIAN\r\nREFRESH-INTERVAL;VALUE=DURATION:PT1H\r\n")
	line("X-WR-CALNAME:" + escape.Replace(s.setting("family_name")))
	if s.home().String() == "Europe/Berlin" {
		b.WriteString(berlinZone)
	}
	short := func(v string) string { return strings.NewReplacer("-", "", ":", "").Replace(v) }
	sort.Slice(events, func(i, j int) bool { return events[i].id < events[j].id })
	for _, e := range events {
		zone := e.zone
		if zone == "" {
			zone = s.home().String()
		}
		line("BEGIN:VEVENT")
		line("UID:" + e.id + "@" + host)
		line("DTSTAMP:" + stamp)
		line("SUMMARY:" + escape.Replace(e.title))
		if e.place != "" {
			line("LOCATION:" + escape.Replace(e.place))
		}
		if e.notes != "" {
			line("DESCRIPTION:" + escape.Replace(e.notes))
		}
		clock := ""
		if e.allDay {
			end, err := time.Parse(dateForm, e.end)
			if err != nil {
				end, _ = time.Parse(dateForm, e.start)
			}
			line("DTSTART;VALUE=DATE:" + short(e.start))
			line("DTEND;VALUE=DATE:" + end.AddDate(0, 0, 1).Format("20060102"))
		} else {
			clock = short(e.start[11:]) + "00"
			line("DTSTART;TZID=" + zone + ":" + short(e.start) + "00")
			line("DTEND;TZID=" + zone + ":" + short(e.end) + "00")
		}
		if e.rule != "" {
			rule := e.rule
			if r, err := parseRule(rule); err == nil && len(r.untilRaw) == 8 && !e.allDay {
				u := r.until.AddDate(0, 0, 1).Add(-time.Second)
				at := time.Date(u.Year(), u.Month(), u.Day(), 23, 59, 59, 0, e.location(s.home())).UTC()
				rule = strings.Replace(rule, "UNTIL="+r.untilRaw, "UNTIL="+at.Format("20060102T150405Z"), 1)
			}
			line("RRULE:" + rule)
			for _, k := range e.skip {
				if e.allDay {
					line("EXDATE;VALUE=DATE:" + short(k))
				} else {
					line("EXDATE;TZID=" + zone + ":" + short(k) + "T" + clock)
				}
			}
		}
		for _, m := range e.reminders {
			line("BEGIN:VALARM")
			line("ACTION:DISPLAY")
			line("DESCRIPTION:" + escape.Replace(e.title))
			if m >= 0 {
				line(fmt.Sprintf("TRIGGER:-PT%dM", m))
			} else {
				line(fmt.Sprintf("TRIGGER:PT%dM", -m))
			}
			line("END:VALARM")
		}
		line("END:VEVENT")
	}
	for _, p := range births {
		line("BEGIN:VEVENT")
		line("UID:birthday-" + p.id + "@" + host)
		line("DTSTAMP:" + stamp)
		line("SUMMARY:" + escape.Replace(say(pickLanguage(s.setting("language")), "{name}’s birthday", "name", p.name)))
		line("DTSTART;VALUE=DATE:" + p.born.Format("20060102"))
		rule := "RRULE:FREQ=YEARLY"
		if p.born.Day() == 29 && p.born.Month() == time.February {
			rule += ";BYMONTH=2;BYMONTHDAY=-1"
		}
		line(rule)
		line("TRANSP:TRANSPARENT")
		line("END:VEVENT")
	}
	line("END:VCALENDAR")
	return b.String(), nil
}
