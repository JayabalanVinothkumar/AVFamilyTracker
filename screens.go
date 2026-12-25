package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"html/template"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Simple screens that show the family's day without signing in, and the
// weather for the wall display.

// ---- Display links ----

func (s *server) screenToken(id string) string {
	m := hmac.New(sha256.New, s.key)
	m.Write([]byte("screen/" + id))
	return id + "." + b64.EncodeToString(m.Sum(nil))[:32]
}

func (s *server) handleScreens(w http.ResponseWriter, _ *http.Request, _ *person) error {
	rows, err := s.db.Query("SELECT id,name,created_at,seen_at FROM screens ORDER BY created_at")
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, name string
		var made, seen int64
		if err := rows.Scan(&id, &name, &made, &seen); err != nil {
			return err
		}
		out = append(out, map[string]any{"id": id, "name": name, "created_at": made, "seen_at": seen, "link": s.baseURL + "/show/" + s.screenToken(id)})
	}
	return reply(w, out)
}

func (s *server) handleNewScreen(w http.ResponseWriter, r *http.Request, _ *person) error {
	var in struct{ Name string }
	if err := readJSON(r, &in); err != nil {
		return err
	}
	if in.Name = short(in.Name, 100); in.Name == "" {
		return bad("Fill in the name.")
	}
	if err := s.fewerThan("screens", 10, "There can be 10 display links. Delete one first."); err != nil {
		return err
	}
	if _, err := s.db.Exec("INSERT INTO screens(id,name,created_at) VALUES(?,?,?)", newID(), in.Name, s.now().UnixMilli()); err != nil {
		return err
	}
	return s.handleScreens(w, r, nil)
}

type showLine struct {
	Time, Text, Small string
	Done              bool
}

type showBlock struct {
	Name, Title string
	Lines       []showLine
	More        string
}

var showBlocks = []string{"today", "tomorrow", "meals", "people", "tasks", "shopping", "notes"}

var showPage = template.Must(template.New("show").Parse(`<!doctype html>
<html lang="{{.Lang}}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow">
{{if .Reload}}<meta http-equiv="refresh" content="{{.Reload}}">{{end}}<title>{{.Family}}</title><link rel="stylesheet" href="/show.css"></head>
<body class="{{.Size}}"><header><h1>{{.Day}}</h1><p>{{.Time}}</p></header><main>{{range .Blocks}}
<section class="{{.Name}}"><h2>{{.Title}}</h2><ul>{{range .Lines}}<li>{{if .Time}}<i>{{.Time}}</i> {{end}}<b>{{.Text}}</b>{{if .Small}} <span>{{.Small}}</span>{{end}}</li>{{end}}{{if .More}}<li class="more">{{.More}}</li>{{end}}</ul></section>{{end}}
</main></body></html>`))

func (s *server) handleShow(w http.ResponseWriter, r *http.Request, _ *person) error {
	id, _, _ := strings.Cut(r.PathValue("token"), ".")
	var seen int64
	if !hmac.Equal([]byte(r.PathValue("token")), []byte(s.screenToken(id))) || s.db.QueryRow("SELECT seen_at FROM screens WHERE id=?", id).Scan(&seen) != nil {
		return &userError{404, "This display link does not exist any more."}
	}
	now := s.now()
	if now.UnixMilli()-seen > 60_000 {
		if _, err := s.db.Exec("UPDATE screens SET seen_at=? WHERE id=?", now.UnixMilli(), id); err != nil {
			return err
		}
	}
	q := r.URL.Query()
	lang := pickLanguage(q.Get("lang"))
	reload := 15
	if n, err := strconv.Atoi(q.Get("reload")); err == nil {
		reload = min(max(n, 0), 1440)
	}
	size := q.Get("size")
	if !has([]string{"small", "large", "huge"}, size) {
		size = "normal"
	}
	names := showBlocks
	if b := q.Get("blocks"); b != "" {
		names = strings.Split(b, ",")
	}
	blocks, err := s.dayBlocks(lang, names)
	if err != nil {
		return err
	}
	local := now.In(s.home())
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	return showPage.Execute(w, map[string]any{"Lang": lang, "Reload": reload * 60, "Family": s.setting("family_name"), "Size": size, "Day": dayText(lang, local), "Time": local.Format("15:04"), "Blocks": blocks})
}

func (s *server) dayBlocks(lang string, names []string) ([]showBlock, error) {
	hiddenParts := s.familySettings().Hidden
	people, err := readRows(s.db, collections["people"], "")
	if err != nil {
		return nil, err
	}
	name := map[string]string{}
	for _, p := range people {
		name[str(p["id"])] = str(p["name"])
	}
	who := func(v any) string {
		var out []string
		for _, id := range strs(v) {
			if name[id] != "" {
				out = append(out, name[id])
			}
		}
		return strings.Join(out, ", ")
	}
	local := s.now().In(s.home())
	midnight := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, s.home())
	day := func(d time.Time, clock string) ([]showLine, error) {
		items, err := s.calendarItems(d, d.AddDate(0, 0, 1))
		if err != nil {
			return nil, err
		}
		var lines []showLine
		for _, i := range items {
			l := showLine{Text: i.Title, Small: joined(who(toAny(i.People)), i.Place)}
			if !i.AllDay {
				if l.Time = i.Start[11:]; i.Start[:10] < d.Format(dateForm) {
					l.Time = "00:00"
				}
				if i.End[:10] == d.Format(dateForm) && i.End[11:] < clock {
					continue // over
				}
			}
			lines = append(lines, l)
		}
		plan, err := s.planOn(d)
		if err != nil {
			return nil, err
		}
		if !has(hiddenParts, "week") {
			for _, x := range plan {
				if str(x["ends"]) > str(x["starts"]) && str(x["ends"]) < clock {
					continue
				}
				lines = append(lines, showLine{Time: str(x["starts"]), Text: str(x["title"]), Small: joined(who(x["people"]), str(x["place"]))})
			}
		}
		sort.SliceStable(lines, func(a, b int) bool { return lines[a].Time < lines[b].Time })
		return lines, nil
	}
	var out []showBlock
	add := func(part, title string, lines []showLine, most int) {
		b := showBlock{Name: part, Title: title, Lines: lines}
		if len(lines) > most {
			b.Lines, b.More = lines[:most], say(lang, "{n} more", "n", itoa(int64(len(lines)-most)))
		}
		if len(lines) > 0 || part == "today" {
			if len(lines) == 0 {
				b.Lines = []showLine{{Text: say(lang, "Nothing planned")}}
			}
			out = append(out, b)
		}
	}
	for _, n := range names {
		switch n {
		case "today":
			l, err := day(midnight, local.Format("15:04"))
			if err != nil {
				return nil, err
			}
			add(n, say(lang, "Today"), l, 12)
		case "tomorrow":
			l, err := day(midnight.AddDate(0, 0, 1), "")
			if err != nil {
				return nil, err
			}
			add(n, say(lang, "Tomorrow"), l, 8)
		case "meals":
			if has(hiddenParts, "meals") {
				continue
			}
			rows, err := readRows(s.db, collections["meals"], "WHERE date>=? AND date<=?", s.today(), midnight.AddDate(0, 0, 1).Format(dateForm))
			if err != nil {
				return nil, err
			}
			order := map[string]int{"breakfast": 0, "lunch": 1, "snack": 2, "dinner": 3}
			sort.SliceStable(rows, func(a, b int) bool {
				return str(rows[a]["date"])+itoa(int64(order[str(rows[a]["slot"])])) < str(rows[b]["date"])+itoa(int64(order[str(rows[b]["slot"])]))
			})
			var l []showLine
			for _, m := range rows {
				small := say(lang, map[string]string{"breakfast": "Breakfast", "lunch": "Lunch", "snack": "Snack", "dinner": "Dinner"}[str(m["slot"])])
				if m["date"] != s.today() {
					small = say(lang, "Tomorrow") + ", " + small
				}
				l = append(l, showLine{Text: str(m["title"]), Small: small})
			}
			add(n, say(lang, "Meals"), l, 8)
		case "people":
			if has(hiddenParts, "week") {
				continue
			}
			plan, err := s.planOn(midnight)
			if err != nil {
				return nil, err
			}
			clock := local.Format("15:04")
			var l []showLine
			for _, p := range people {
				text := say(lang, "Free")
				for _, x := range plan {
					late := str(x["ends"]) < str(x["starts"])
					if has(strs(x["people"]), str(p["id"])) && str(x["starts"]) <= clock && (clock < str(x["ends"]) || late) {
						text = joined(str(x["title"]), say(lang, "until {time}", "time", str(x["ends"])))
						if place := str(x["place"]); place != "" {
							text = joined(place, text)
						}
						break
					}
				}
				l = append(l, showLine{Text: str(p["name"]), Small: text})
			}
			add(n, say(lang, "Who is where"), l, 10)
		case "tasks":
			rows, err := readRows(s.db, collections["tasks"], "WHERE done=0 AND (opens='' OR opens<=?1) AND (due='' OR due<=?2)", s.today(), midnight.AddDate(0, 0, 7).Format(dateForm))
			if err != nil {
				return nil, err
			}
			sort.SliceStable(rows, func(a, b int) bool {
				x, y := str(rows[a]["due"]), str(rows[b]["due"])
				return x != "" && (y == "" || x < y)
			})
			var l []showLine
			for _, t := range rows {
				due := ""
				if d, err := time.Parse(dateForm, str(t["due"])); err == nil {
					switch due = dayShort(lang, d); str(t["due"]) {
					case s.today():
						due = say(lang, "Today")
					case midnight.AddDate(0, 0, 1).Format(dateForm):
						due = say(lang, "Tomorrow")
					}
				}
				l = append(l, showLine{Text: str(t["title"]), Small: joined(due, who(t["people"]))})
			}
			add(n, say(lang, "Tasks"), l, 8)
		case "shopping":
			rows, err := readRows(s.db, collections["shopping_items"], "WHERE done=0 AND list IN (SELECT id FROM shopping_lists WHERE saved=0)")
			if err != nil {
				return nil, err
			}
			var l []showLine
			for _, i := range rows {
				l = append(l, showLine{Text: str(i["name"]), Small: str(i["amount"])})
			}
			add(n, say(lang, "Shopping"), l, 14)
		case "notes":
			if has(hiddenParts, "notes") {
				continue
			}
			rows, err := readRows(s.db, collections["notes"], "WHERE until=0 OR until>?", s.now().UnixMilli())
			if err != nil {
				return nil, err
			}
			var l []showLine
			for _, x := range rows {
				title, body := str(x["title"]), short(strings.ReplaceAll(str(x["body"]), "\n", ", "), 200)
				if title == "" {
					title, body = body, ""
				}
				l = append(l, showLine{Text: title, Small: body})
			}
			add(n, say(lang, "Notes"), l, 5)
		}
	}
	return out, nil
}

func joined(parts ...string) string {
	var out []string
	for _, p := range parts {
		if p != "" {
			out = append(out, p)
		}
	}
	return strings.Join(out, ", ")
}

// planOn lists what the weekly plan holds for a day, in order of time.
func (s *server) planOn(day time.Time) ([]map[string]any, error) {
	rows, err := readRows(s.db, collections["week_plan"], "")
	if err != nil {
		return nil, err
	}
	d, _ := time.Parse(dateForm, day.Format(dateForm))
	weekday := (int(d.Weekday())+6)%7 + 1
	monday := d.AddDate(0, 0, 1-weekday)
	var out []map[string]any
	for _, x := range rows {
		on := false
		days, _ := x["days"].([]any)
		for _, n := range days {
			k, _ := wholeNumber(n)
			on = on || int(k) == weekday
		}
		if !on || has(strs(x["skip"]), d.Format(dateForm)) {
			continue
		}
		if first, err := time.Parse(dateForm, str(x["week"])); err == nil {
			weeks := int(monday.Sub(first).Hours()) / (24 * 7)
			if every := int(num(x["every"])); every == 0 && weeks != 0 || every > 0 && (monday.Before(first) || weeks%every != 0) {
				continue
			}
		}
		out = append(out, x)
	}
	return out, nil
}

// ---- Weather ----

// Open-Meteo needs no key and no account. The place is asked by its
// coordinates, nothing else is sent.
var (
	weatherAddress = "https://api.open-meteo.com/v1/forecast"
	placesAddress  = "https://geocoding-api.open-meteo.com/v1/search"
)

type weatherStore struct {
	sync.Mutex
	kept map[string]weather
}

type weather struct {
	at   time.Time
	body json.RawMessage
}

func (s *server) lookUp(address string) (json.RawMessage, error) {
	b, _, err := s.fetch(address, 1<<20)
	if err != nil || !json.Valid(b) {
		return nil, bad("The weather can't be loaded at the moment.")
	}
	return b, nil
}

func (s *server) handlePlaces(w http.ResponseWriter, r *http.Request, _ *person) error {
	q := short(r.URL.Query().Get("q"), 80)
	if len(q) < 2 {
		return reply(w, []any{})
	}
	b, err := s.lookUp(placesAddress + "?" + url.Values{"name": {q}, "count": {"8"}, "language": {pickLanguage(r.URL.Query().Get("lang"))}, "format": {"json"}}.Encode())
	if err != nil {
		return err
	}
	var all struct {
		Results []struct {
			Name    string  `json:"name"`
			Region  string  `json:"admin1"`
			Country string  `json:"country"`
			Lat     float64 `json:"latitude"`
			Lon     float64 `json:"longitude"`
		} `json:"results"`
	}
	if err := json.Unmarshal(b, &all); err != nil {
		return bad("The weather can't be loaded at the moment.")
	}
	out := []map[string]any{}
	for _, p := range all.Results {
		out = append(out, map[string]any{"name": p.Name, "detail": joined(p.Region, p.Country), "lat": p.Lat, "lon": p.Lon})
	}
	return reply(w, out)
}

func (s *server) handleWeather(w http.ResponseWriter, r *http.Request, _ *person) error {
	lat, err1 := strconv.ParseFloat(r.URL.Query().Get("lat"), 64)
	lon, err2 := strconv.ParseFloat(r.URL.Query().Get("lon"), 64)
	if err1 != nil || err2 != nil || lat < -90 || lat > 90 || lon < -180 || lon > 180 {
		return bad("Choose a place.")
	}
	unit := "celsius"
	if r.URL.Query().Get("unit") == "f" {
		unit = "fahrenheit"
	}
	key := fmt.Sprintf("%.2f/%.2f/%s", lat, lon, unit)
	s.weather.Lock()
	had, ok := s.weather.kept[key]
	s.weather.Unlock()
	if !ok || s.now().Sub(had.at) > 15*time.Minute {
		b, err := s.lookUp(weatherAddress + "?" + url.Values{"latitude": {fmt.Sprintf("%.2f", lat)}, "longitude": {fmt.Sprintf("%.2f", lon)}, "current": {"temperature_2m,weather_code,is_day"}, "hourly": {"temperature_2m,weather_code,precipitation_probability,is_day"}, "daily": {"temperature_2m_max,temperature_2m_min"}, "forecast_days": {"2"}, "timezone": {"auto"}, "temperature_unit": {unit}}.Encode())
		if err != nil {
			if ok && s.now().Sub(had.at) < 3*time.Hour {
				return reply(w, had.body) // a little old is better than nothing
			}
			return err
		}
		had = weather{s.now(), b}
		s.weather.Lock()
		if s.weather.kept == nil || len(s.weather.kept) > 50 {
			s.weather.kept = map[string]weather{}
		}
		s.weather.kept[key] = had
		s.weather.Unlock()
	}
	return reply(w, had.body)
}
