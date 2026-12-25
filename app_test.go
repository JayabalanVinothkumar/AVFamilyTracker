package main

import (
	"bytes"
	"crypto/ecdh"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

var berlin, _ = time.LoadLocation("Europe/Berlin")

// ---- Repeating dates ----

func datesOf(t *testing.T, rule, start string, n int) string {
	t.Helper()
	r, err := parseRule(rule)
	if err != nil {
		t.Fatalf("%s: %v", rule, err)
	}
	s, _ := time.Parse(dateForm, start)
	var out []string
	r.each(s, s.AddDate(30, 0, 0), func(d time.Time) bool {
		out = append(out, d.Format("06-01-02"))
		return len(out) < n
	})
	return strings.Join(out, " ")
}

func TestRules(t *testing.T) {
	for _, c := range []struct{ rule, start, want string }{
		{"FREQ=DAILY;INTERVAL=3", "2026-12-30", "26-12-30 27-01-02 27-01-05"},
		{"FREQ=WEEKLY;BYDAY=TU,TH", "2026-12-22", "26-12-22 26-12-24 26-12-29"},
		{"FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU", "2026-12-21", "26-12-21 26-12-27 27-01-04 27-01-10"},
		{"FREQ=WEEKLY;BYDAY=TU", "2026-12-21", "26-12-21 26-12-22 26-12-29"}, // the first date always counts
		{"FREQ=MONTHLY", "2026-01-31", "26-01-31 26-03-31 26-05-31"},
		{"FREQ=MONTHLY;BYDAY=2TU", "2026-01-13", "26-01-13 26-02-10 26-03-10"},
		{"FREQ=MONTHLY;BYDAY=-1FR", "2026-01-30", "26-01-30 26-02-27 26-03-27"},
		{"FREQ=MONTHLY;BYMONTHDAY=-1", "2026-01-31", "26-01-31 26-02-28 26-03-31"},
		{"FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1", "2026-01-30", "26-01-30 26-02-27 26-03-31"},
		{"FREQ=YEARLY", "2024-02-29", "24-02-29 28-02-29 32-02-29"},
		{"FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU", "2026-03-29", "26-03-29 27-03-28 28-03-26"},
		{"FREQ=DAILY;COUNT=2", "2026-01-01", "26-01-01 26-01-02"},
		{"FREQ=DAILY;UNTIL=20260102", "2026-01-01", "26-01-01 26-01-02"},
	} {
		n := len(strings.Fields(c.want))
		if strings.Contains(c.rule, "COUNT") || strings.Contains(c.rule, "UNTIL") {
			n++ // would show one too many
		}
		if got := datesOf(t, c.rule, c.start, n); got != c.want {
			t.Errorf("%s from %s\n got %s\nwant %s", c.rule, c.start, got, c.want)
		}
	}
	for _, r := range []string{"FREQ=HOURLY", "FREQ=DAILY;INTERVAL=0", "INTERVAL=2", "FREQ=WEEKLY;BYDAY=XX", "FREQ=YEARLY;BYWEEKNO=3"} {
		if _, err := parseRule(r); err == nil {
			t.Errorf("%s should be refused", r)
		}
	}
}

func TestClockChange(t *testing.T) {
	p := plan{start: "2026-03-23T18:00", end: "2026-03-23T19:30", rule: "FREQ=WEEKLY"}
	from := time.Date(2026, 3, 20, 0, 0, 0, 0, berlin)
	got := p.between(from, from.AddDate(0, 0, 14), berlin)
	if len(got) != 2 || got[0].start.UTC().Hour() != 17 || got[1].start.UTC().Hour() != 16 || got[1].start.Hour() != 18 {
		t.Fatalf("18:00 must stay 18:00 in summer time: %v", got)
	}
	// A night shift over the change ends at the time on the clock.
	p = plan{start: "2026-10-24T22:00", end: "2026-10-25T06:00"}
	got = p.between(time.Date(2026, 10, 25, 0, 0, 0, 0, berlin), time.Date(2026, 10, 26, 0, 0, 0, 0, berlin), berlin)
	if len(got) != 1 || got[0].end.Hour() != 6 || got[0].end.Sub(got[0].start) != 9*time.Hour {
		t.Fatalf("night shift: %v", got)
	}
	// A weekly call at 9:00 in India moves by an hour in Berlin.
	p = plan{start: "2026-03-23T09:00", end: "2026-03-23T10:00", rule: "FREQ=WEEKLY", zone: "Asia/Kolkata"}
	got = p.between(from, from.AddDate(0, 0, 14), berlin)
	if got[0].start.In(berlin).Format("15:04") != "04:30" || got[1].start.In(berlin).Format("15:04") != "05:30" {
		t.Fatalf("other zone: %v", got)
	}
}

func TestAdvanceKeepsMonthEnd(t *testing.T) {
	d := civil(2026, 1, 31)
	var got []string
	for range 4 {
		d, _ = advance(d, "monthly", 1, 31)
		got = append(got, d.Format("01-02"))
	}
	if strings.Join(got, " ") != "02-28 03-31 04-30 05-31" {
		t.Fatal(got)
	}
}

// ---- A whole family ----

type fixture struct {
	t     *testing.T
	s     *server
	url   string
	clock atomic.Int64
}

func start(t *testing.T, at string) *fixture {
	t.Helper()
	s, err := newServer(t.TempDir(), "https://family.example", "Europe/Berlin")
	if err != nil {
		t.Fatal(err)
	}
	f := &fixture{t: t, s: s}
	f.set(at)
	s.now = func() time.Time { return time.UnixMilli(f.clock.Load()) }
	if err := s.startPush(true); err != nil {
		t.Fatal(err)
	}
	h := httptest.NewServer(s.handler())
	s.baseURL = h.URL // cookies need the address the test really uses
	f.url = h.URL
	t.Cleanup(func() { h.Close(); s.db.Close() })
	return f
}

func (f *fixture) set(at string) {
	d, err := time.ParseInLocation(stampForm, at, berlin)
	if err != nil {
		f.t.Fatal(err)
	}
	f.clock.Store(d.UnixMilli())
}

type user struct {
	*fixture
	http *http.Client
}

func (f *fixture) guest() *user {
	jar, _ := cookiejar.New(nil)
	return &user{f, &http.Client{Jar: jar}}
}

func (u *user) raw(method, path string, body []byte) (int, []byte) {
	u.t.Helper()
	req, _ := http.NewRequest(method, u.url+path, bytes.NewReader(body))
	req.Header.Set("X-VA-Family", "1")
	resp, err := u.http.Do(req)
	if err != nil {
		u.t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b
}

func (u *user) try(method, path string, body any) (int, map[string]any) {
	u.t.Helper()
	b, _ := json.Marshal(body)
	code, out := u.raw(method, path, b)
	m := map[string]any{}
	_ = json.Unmarshal(out, &m)
	return code, m
}

func (u *user) ok(method, path string, body any) map[string]any {
	u.t.Helper()
	code, m := u.try(method, path, body)
	if code != 200 {
		u.t.Fatalf("%s %s: %d %v", method, path, code, m)
	}
	return m
}

func (u *user) list(path string) []map[string]any {
	u.t.Helper()
	code, b := u.raw("GET", path, nil)
	var out []map[string]any
	if err := json.Unmarshal(b, &out); err != nil || code != 200 {
		u.t.Fatalf("%s: %d %s", path, code, b)
	}
	return out
}

func (f *fixture) parent() *user {
	f.t.Helper()
	code, _ := f.s.setupCode()
	u := f.guest()
	u.ok("POST", "/api/setup", map[string]any{"code": code, "family": "Test", "name": "First", "email": "first@example.com", "password": "correct horse"})
	return u
}

func (u *user) join(name, role string) (*user, string) {
	u.t.Helper()
	p := u.ok("POST", "/api/c/people", map[string]any{"name": name, "role": role})
	id := p["id"].(string)
	link := u.ok("POST", "/api/people/"+id+"/invite", nil)["link"].(string)
	_, token, _ := strings.Cut(link, "#")
	g := u.guest()
	g.ok("POST", "/api/invite/"+token, map[string]any{"email": name + "@example.com", "password": "correct horse"})
	if code, _ := u.guest().try("POST", "/api/invite/"+token, map[string]any{"email": "x@example.com", "password": "correct horse"}); code != 404 {
		u.t.Fatal("an invite link must work only once")
	}
	return g, id
}

func TestWhoMayDoWhat(t *testing.T) {
	f := start(t, "2026-12-25T12:00")
	g := f.guest()
	if code, _ := g.try("POST", "/api/setup", map[string]any{"code": "WRONG", "name": "X", "email": "x@example.com", "password": "correct horse"}); code != 400 {
		t.Fatal("setup without the code")
	}
	mum := f.parent()
	if code, _ := f.guest().try("POST", "/api/setup", map[string]any{"code": f.s.setting("setup_code"), "name": "X", "email": "x@example.com", "password": "correct horse"}); code != 403 {
		t.Fatal("a second setup must be refused")
	}
	// Nothing is readable or writable without signing in.
	for name := range collections {
		for _, c := range [][2]string{{"GET", ""}, {"POST", ""}, {"PATCH", "/12345678"}, {"DELETE", "/12345678"}} {
			if code, _ := g.try(c[0], "/api/c/"+name+c[1], map[string]any{}); code != 401 {
				t.Errorf("%s %s without sign-in: %d", c[0], name, code)
			}
		}
	}
	for _, p := range []string{"calendar", "calendar/link", "money", "export", "backup", "live", "notifications", "pictures/x"} {
		if code, _ := g.raw("GET", "/api/"+p, nil); code != 401 {
			t.Errorf("GET %s without sign-in: %d", p, code)
		}
	}
	kid, kidID := mum.join("kid", "child")
	for name, c := range collections {
		if code, _ := kid.raw("GET", "/api/c/"+name, nil); code != 200 {
			t.Errorf("child reads %s: %d", name, code)
		}
		if !c.parentsOnly {
			continue
		}
		for _, x := range [][2]string{{"POST", ""}, {"PATCH", "/" + kidID}, {"DELETE", "/" + kidID}} {
			if code, _ := kid.try(x[0], "/api/c/"+name+x[1], map[string]any{"role": "parent"}); code != 403 {
				t.Errorf("child %s %s: %d", x[0], name, code)
			}
		}
	}
	for _, p := range [][2]string{{"GET", "/api/export"}, {"GET", "/api/backup"}, {"POST", "/api/calendar/link"}, {"PATCH", "/api/family"}, {"POST", "/api/people/" + kidID + "/invite"}} {
		if code, _ := kid.try(p[0], p[1], map[string]any{}); code != 403 {
			t.Errorf("child %s %s: %d", p[0], p[1], code)
		}
	}
	kid.ok("POST", "/api/c/tasks", map[string]any{"title": "Feed the fish"})

	// The last parent stays.
	me := mum.ok("GET", "/api/hello", nil)["me"].(map[string]any)["id"].(string)
	if code, _ := mum.try("PATCH", "/api/c/people/"+me, map[string]any{"role": "child"}); code != 400 {
		t.Error("the last parent became a child")
	}
	// A change from another website is refused.
	req, _ := http.NewRequest("POST", f.url+"/api/c/tasks", strings.NewReader(`{"title":"x"}`))
	if resp, _ := mum.http.Do(req); resp.StatusCode != 403 {
		t.Error("a request without the app's header got through")
	}
	req.Header.Set("X-VA-Family", "1")
	req.Header.Set("Origin", "https://evil.example")
	req.Body = io.NopCloser(strings.NewReader(`{"title":"x"}`))
	if resp, _ := mum.http.Do(req); resp.StatusCode != 403 {
		t.Error("a request from another website got through")
	}
	// Removing a child ends the child's access at once and tidies the lists.
	ev := mum.ok("POST", "/api/c/events", map[string]any{"title": "Zoo", "starts": "2026-12-26T10:00", "ends": "2026-12-26T12:00", "people": []string{kidID, me}})
	mum.ok("DELETE", "/api/c/people/"+kidID, nil)
	if code, _ := kid.try("GET", "/api/c/tasks", nil); code != 401 {
		t.Error("a removed person is still signed in")
	}
	for _, e := range mum.list("/api/c/events") {
		if e["id"] == ev["id"] && fmt.Sprint(e["people"]) != "["+me+"]" {
			t.Errorf("people after removal: %v", e["people"])
		}
	}
}

func TestSignIn(t *testing.T) {
	f := start(t, "2026-12-25T12:00")
	mum := f.parent()
	in := func(u *user, pw string) int {
		code, _ := u.try("POST", "/api/sign-in", map[string]any{"email": "First@Example.com", "password": pw})
		return code
	}
	other := f.guest()
	if in(other, "correct horse") != 200 {
		t.Fatal("sign-in failed")
	}
	mum.ok("POST", "/api/password", map[string]any{"old": "correct horse", "new": "battery staple"})
	if code, _ := other.try("GET", "/api/c/tasks", nil); code != 401 {
		t.Error("a new password must sign out other devices")
	}
	mum.ok("GET", "/api/calendar?from=2026-12-01&to=2026-12-31", map[string]any{})
	for range 8 {
		if in(f.guest(), "wrong password") != 400 {
			t.Fatal("wrong password accepted")
		}
	}
	if in(f.guest(), "battery staple") != 429 {
		t.Error("too many attempts must be stopped")
	}
	f.clock.Add(16 * 60 * 1000)
	if in(f.guest(), "battery staple") != 200 {
		t.Error("after waiting, sign-in must work")
	}
	link, err := f.s.resetLink("first@example.com")
	if err != nil {
		t.Fatal(err)
	}
	f.clock.Add(8 * 24 * 3600 * 1000)
	_, token, _ := strings.Cut(link, "#")
	if code, _ := f.guest().try("GET", "/api/invite/"+token, nil); code != 404 {
		t.Error("an old link still works")
	}
	mum.ok("POST", "/api/sign-out-everywhere", nil)
	if code, _ := mum.try("GET", "/api/c/tasks", nil); code != 401 {
		t.Error("still signed in")
	}
}

func TestEvents(t *testing.T) {
	f := start(t, "2026-12-25T12:00")
	mum := f.parent()
	me := mum.ok("GET", "/api/hello", nil)["me"].(map[string]any)["id"].(string)
	mum.ok("PATCH", "/api/c/people/"+me, map[string]any{"birthday": "1992-02-29"})
	ev := mum.ok("POST", "/api/c/events", map[string]any{"title": "Swimming", "starts": "2027-02-01T17:00", "ends": "2027-02-01T18:00", "rule": "FREQ=WEEKLY", "id": "client-made-id"})
	if again := mum.ok("POST", "/api/c/events", map[string]any{"title": "Swimming", "starts": "2027-02-01T17:00", "ends": "2027-02-01T18:00", "id": "client-made-id"}); again["rule"] != ev["rule"] {
		t.Error("sending the same event twice must not make a second one")
	}
	show := func() string {
		var out []string
		for _, i := range mum.list("/api/calendar?from=2027-02-01&to=2027-02-28") {
			out = append(out, fmt.Sprintf("%s %v", i["title"], i["start"]))
		}
		return strings.Join(out, ", ")
	}
	want := "Swimming 2027-02-01T17:00, Swimming 2027-02-08T17:00, Swimming 2027-02-15T17:00, Swimming 2027-02-22T17:00, First 2027-02-28"
	if got := show(); got != want {
		t.Fatalf("\n got %s\nwant %s", got, want)
	}
	mum.ok("POST", "/api/events/client-made-id/dates/2027-02-08", map[string]any{"event": map[string]any{"title": "Swimming late", "starts": "2027-02-09T19:00", "ends": "2027-02-09T20:00"}})
	mum.ok("POST", "/api/events/client-made-id/dates/2027-02-15", map[string]any{})
	if code, _ := mum.try("POST", "/api/events/client-made-id/dates/2027-02-16", map[string]any{}); code != 400 {
		t.Error("a date outside the series was accepted")
	}
	want = "Swimming 2027-02-01T17:00, Swimming late 2027-02-09T19:00, Swimming 2027-02-22T17:00, First 2027-02-28"
	if got := show(); got != want {
		t.Fatalf("\n got %s\nwant %s", got, want)
	}
	// Moving the series by a day moves the removed dates along.
	mum.ok("PATCH", "/api/c/events/client-made-id", map[string]any{"starts": "2027-02-02T17:00", "ends": "2027-02-02T18:00"})
	want = "Swimming 2027-02-02T17:00, Swimming late 2027-02-09T19:00, Swimming 2027-02-23T17:00, First 2027-02-28"
	if got := show(); got != want {
		t.Fatalf("\n got %s\nwant %s", got, want)
	}
	if code, _ := mum.try("POST", "/api/c/events", map[string]any{"title": "Back", "starts": "2027-02-02T17:00", "ends": "2027-02-01T18:00"}); code != 400 {
		t.Error("an event ending before it starts was accepted")
	}

	// What we write, we can read again.
	link := mum.ok("POST", "/api/calendar/link", map[string]any{})["link"].(string)
	resp, err := http.Get(link)
	if err != nil {
		t.Fatal(err)
	}
	file, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	for _, l := range strings.Split(string(file), "\r\n") {
		if len(l) > 75 {
			t.Errorf("line too long: %s", l)
		}
	}
	back, failed, err := f.s.readCalendar(string(file))
	if err != nil || failed != 0 || len(back) != 3 {
		t.Fatalf("reading our own file: %v %d %d\n%s", err, failed, len(back), file)
	}
	mum.ok("POST", "/api/calendar/link", map[string]any{"off": true})
	if resp, _ := http.Get(link); resp.StatusCode != 404 {
		t.Error("a link that was turned off still works")
	}
}

const sampleFile = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:a\r\nSUMMARY:Football\\, away\r\nDTSTART;TZID=\"W. Europe Standard Time\":20270104T180000\r\nDTEND;TZID=\"W. Europe Standard Time\":20270104T193000\r\nRRULE:FREQ=WEEKLY;UNTIL=20270125T170000Z\r\nEXDATE;TZID=Europe/Berlin:20270111T180000\r\nBEGIN:VALARM\r\nTRIGGER:-PT30M\r\nDESCRIPTION:not the notes\r\nEND:VALARM\r\nEND:VEVENT\r\n" +
	"BEGIN:VEVENT\r\nUID:a\r\nRECURRENCE-ID:20270118T170000Z\r\nSUMMARY:Football at home\r\nDTSTART:20270119T170000Z\r\nDURATION:PT1H\r\nEND:VEVENT\r\n" +
	"BEGIN:VEVENT\r\nUID:b\r\nSUMMARY:School holi\r\n days\r\nDTSTART;VALUE=DATE:20270201\r\nDTEND;VALUE=DATE:20270206\r\nEND:VEVENT\r\n" +
	"BEGIN:VEVENT\r\nUID:c\r\nSUMMARY:Odd\r\nDTSTART:20270201T100000Z\r\nRRULE:FREQ=HOURLY\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"

func TestCalendarFiles(t *testing.T) {
	f := start(t, "2026-12-25T12:00")
	mum := f.parent()
	want := "Football, away 2027-01-04T18:00, Football at home 2027-01-19T18:00, Football, away 2027-01-25T18:00, School holidays 2027-02-01"
	show := func() string {
		var out []string
		for _, i := range mum.list("/api/calendar?from=2027-01-01&to=2027-03-01") {
			out = append(out, fmt.Sprintf("%s %v", i["title"], i["start"]))
		}
		return strings.Join(out, ", ")
	}
	for i, w := range []string{"added:3 failed:1 known:0", "added:0 failed:1 known:3"} {
		_, b := mum.raw("POST", "/api/calendar/import", []byte(sampleFile))
		m := map[string]int{}
		_ = json.Unmarshal(b, &m)
		if got := fmt.Sprintf("added:%d failed:%d known:%d", m["added"], m["failed"], m["known"]); got != w {
			t.Errorf("import %d: %s", i+1, got)
		}
		if got := show(); got != want {
			t.Fatalf("\n got %s\nwant %s", got, want)
		}
	}
	for _, e := range mum.list("/api/c/events") {
		if e["title"] == "Football, away" && (fmt.Sprint(e["reminders"]) != "[30]" || e["notes"] != "") {
			t.Errorf("details: %v", e)
		}
		mum.ok("DELETE", "/api/c/events/"+e["id"].(string), nil)
	}
	// The same file as an outside calendar that breaks later.
	broken := false
	outside := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if broken {
			http.Error(w, "no", 500)
			return
		}
		io.WriteString(w, sampleFile)
	}))
	defer outside.Close()
	c := mum.ok("POST", "/api/c/outside_calendars", map[string]any{"name": "Club", "url": outside.URL})
	f.s.refreshOne(c["id"].(string))
	broken = true
	f.s.refreshOne(c["id"].(string))
	if got := show(); got != want {
		t.Fatalf("outside\n got %s\nwant %s", got, want)
	}
	if l := mum.list("/api/c/outside_calendars"); l[0]["problem"] == "" {
		t.Error("the problem is not shown")
	}
	mum.ok("DELETE", "/api/c/outside_calendars/"+c["id"].(string), nil)
	if got := show(); got != "" {
		t.Errorf("left over: %s", got)
	}
}

func TestPrivateAddressesAreRefused(t *testing.T) {
	inside := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { io.WriteString(w, "secret") }))
	defer inside.Close()
	if _, err := outsideClient(false).Get(inside.URL); err == nil {
		t.Fatal("the app reached an address inside the server")
	}
}

func TestTasks(t *testing.T) {
	f := start(t, "2027-03-10T12:00")
	mum := f.parent()
	id := mum.ok("POST", "/api/c/tasks", map[string]any{"title": "Rent", "due": "2027-01-31", "repeat": "monthly", "remind": true})["id"].(string)
	mum.ok("PATCH", "/api/c/tasks/"+id, map[string]any{"done": true})
	open := func() string {
		var out []string
		for _, x := range mum.list("/api/c/tasks") {
			if x["done"] == false {
				out = append(out, x["due"].(string))
			}
		}
		return strings.Join(out, " ")
	}
	if open() != "2027-03-31" {
		t.Fatalf("next task: %s", open())
	}
	mum.ok("PATCH", "/api/c/tasks/"+id, map[string]any{"done": false})
	if open() != "2027-01-31" {
		t.Fatalf("after taking the tick back: %s", open())
	}
	// Without a due date the next one opens with the next period.
	id = mum.ok("POST", "/api/c/tasks", map[string]any{"title": "x", "repeat": "weekly"})["id"].(string)
	next := mum.ok("PATCH", "/api/c/tasks/"+id, map[string]any{"done": true})["next_id"].(string)
	for _, x := range mum.list("/api/c/tasks") {
		if x["id"] == next && (x["opens"] != "2027-03-15" || x["due"] != "") {
			t.Errorf("next one opens on %v", x["opens"])
		}
	}
}

func TestMoney(t *testing.T) {
	f := start(t, "2027-03-31T12:00")
	mum := f.parent()
	bank := mum.list("/api/c/accounts")[0]["id"].(string)
	mum.ok("PATCH", "/api/c/accounts/"+bank, map[string]any{"opening": 100000})
	cash := mum.ok("POST", "/api/c/accounts", map[string]any{"name": "Cash", "opened": "2027-01-01"})["id"].(string)
	var food, salary string
	for _, c := range mum.list("/api/c/budget_categories") {
		switch c["name"] {
		case "Groceries":
			food = c["id"].(string)
		case "Salary":
			salary = c["id"].(string)
		}
	}
	mum.ok("PATCH", "/api/c/budget_categories/"+food, map[string]any{"month_limit": 5000})
	book := func(m map[string]any) int {
		code, _ := mum.try("POST", "/api/c/transactions", m)
		return code
	}
	for i := 0; i < 10; i++ { // ten times 0.10 must be exactly 1.00
		if book(map[string]any{"type": "out", "amount": 10, "account": bank, "category": food, "date": "2027-03-05"}) != 200 {
			t.Fatal("booking failed")
		}
	}
	book(map[string]any{"type": "in", "amount": 250000, "account": bank, "category": salary, "date": "2027-03-01"})
	book(map[string]any{"type": "move", "amount": 5000, "account": bank, "to_account": cash, "date": "2027-03-02"})
	book(map[string]any{"type": "out", "amount": 99999, "account": bank, "date": "2027-04-15"}) // still ahead
	for _, wrong := range []map[string]any{
		{"type": "out", "amount": 1.5, "account": bank, "date": "2027-03-05"},
		{"type": "out", "amount": -5, "account": bank, "date": "2027-03-05"},
		{"type": "out", "amount": 0, "account": bank, "date": "2027-03-05"},
		{"type": "move", "amount": 5, "account": bank, "to_account": bank, "date": "2027-03-05"},
		{"type": "in", "amount": 5, "account": bank, "category": food, "date": "2027-03-05"},
		{"type": "out", "amount": 5, "account": "nothing-here", "date": "2027-03-05"},
		{"type": "out", "amount": 5, "account": bank, "date": "2027-02-30"},
	} {
		if code := book(wrong); code != 400 {
			t.Errorf("%v was accepted: %d", wrong, code)
		}
	}
	m := mum.ok("GET", "/api/money?month=2027-03", nil)
	bal := m["balances"].(map[string]any)
	if bal[bank] != 344900.0 || bal[cash] != 5000.0 {
		t.Errorf("balances: %v", bal)
	}
	last := m["months"].([]any)[11].(map[string]any)
	if last["in"] != 250000.0 || last["out"] != 100.0 {
		t.Errorf("month: %v", last)
	}
	// Regular payments book themselves, once each, and find the month's end.
	mum.ok("POST", "/api/c/regular_payments", map[string]any{"type": "out", "amount": 1000, "account": cash, "title": "Phone", "next_date": "2027-01-31", "repeat": "monthly"})
	for range 3 {
		if err := f.s.bookRegular(); err != nil {
			t.Fatal(err)
		}
	}
	var dates []string
	for _, b := range mum.list("/api/c/transactions") {
		if b["title"] == "Phone" {
			dates = append(dates, b["date"].(string))
		}
	}
	if strings.Join(dates, " ") != "2027-03-31 2027-02-28 2027-01-31" {
		t.Errorf("regular payments: %v", dates)
	}
	mum.ok("DELETE", "/api/c/accounts/"+cash, nil)
	for _, b := range mum.list("/api/c/transactions") {
		if b["type"] == "move" || b["title"] == "Phone" && b["account"] != "" {
			t.Errorf("after deleting the account: %v", b)
		}
	}
	mum.ok("DELETE", "/api/c/budget_categories/"+food, nil)
	if f.s.money(123456789) != "€1,234,567.89" || f.s.money(-5) != "-€0.05" {
		t.Error("amount text")
	}
}

func TestShoppingLists(t *testing.T) {
	f := start(t, "2027-03-31T12:00")
	mum := f.parent()
	list := mum.list("/api/c/shopping_lists")[0]["id"].(string)
	for _, n := range []string{"Milk", "Bread"} {
		mum.ok("POST", "/api/c/shopping_items", map[string]any{"list": list, "name": n, "done": n == "Milk"})
	}
	saved := mum.ok("POST", "/api/shopping/"+list+"/copy", map[string]any{"name": "Weekly"})["list"].(string)
	mum.ok("POST", "/api/shopping/"+list+"/clear", nil)
	if n := mum.ok("POST", "/api/shopping/"+saved+"/copy", map[string]any{"to": list})["added"]; n != 1.0 {
		t.Errorf("only the missing milk should be added, got %v", n)
	}
	mum.ok("DELETE", "/api/c/shopping_lists/"+saved, nil)
	if n := len(mum.list("/api/c/shopping_items")); n != 2 {
		t.Errorf("%d items left", n)
	}
}

// ---- Notifications ----

func TestSealing(t *testing.T) { // the worked example of RFC 8291
	dec := func(s string) []byte { b, _ := b64.DecodeString(s); return b }
	mine, err := ecdh.P256().NewPrivateKey(dec("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"))
	if err != nil {
		t.Fatal(err)
	}
	them, err := ecdh.P256().NewPublicKey(dec("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"))
	if err != nil {
		t.Fatal(err)
	}
	got, err := sealWith(mine, them, dec("BTBZMqHH6r4Tts7J_aSIgg"), dec("DGv6ra1nlYgDCS1FRnbzlw"), []byte("When I grow up, I want to be a watermelon"))
	want := "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"
	if err != nil || b64.EncodeToString(got) != want {
		t.Fatalf("%v\n got %s\nwant %s", err, b64.EncodeToString(got), want)
	}
}

func TestReminders(t *testing.T) {
	f := start(t, "2027-03-27T12:00")
	var hits atomic.Int32
	code := http.StatusCreated
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.Header.Get("Authorization"), "vapid t=") || r.Header.Get("Content-Encoding") != "aes128gcm" {
			t.Error("headers of the notification")
		}
		w.WriteHeader(code)
		hits.Add(1)
	}))
	defer server.Close()
	allowLocal = true
	defer func() { allowLocal = false }()
	mum := f.parent()
	key := map[string]any{"p256dh": "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", "auth": "BTBZMqHH6r4Tts7J_aSIgg"}
	mum.ok("POST", "/api/notifications", map[string]any{"endpoint": server.URL + "/family", "keys": key})
	expect := func(what string, want int32) {
		t.Helper()
		if err := f.s.remind(); err != nil {
			t.Fatal(err)
		}
		for range 100 {
			if hits.Load() >= want && len(f.s.push.queue) == 0 {
				break
			}
			time.Sleep(10 * time.Millisecond)
		}
		time.Sleep(60 * time.Millisecond)
		if got := hits.Load(); got != want {
			t.Fatalf("%s: %d notifications, want %d", what, got, want)
		}
	}
	mum.ok("POST", "/api/c/events", map[string]any{"title": "Brunch", "starts": "2027-03-28T10:00", "ends": "2027-03-28T11:00", "reminders": []int{60, 1440}, "rule": "FREQ=DAILY"})
	mum.ok("POST", "/api/c/events", map[string]any{"title": "Trip", "all_day": true, "starts": "2027-03-28", "ends": "2027-03-28", "reminders": []int{-540}})
	mum.ok("POST", "/api/c/tasks", map[string]any{"title": "Bins", "due": "2027-03-28", "due_time": "20:00", "remind": true})
	expect("a day before had passed when it was saved", 0)
	f.set("2027-03-28T08:59")
	expect("too early, on the day the clocks change", 0)
	f.set("2027-03-28T09:00")
	expect("one hour before and all day at 9:00", 2)
	expect("not twice", 2)
	f.set("2027-03-28T10:05")
	expect("one day before tomorrow's", 3)
	f.set("2027-03-28T20:10")
	expect("task", 4)
	mum.ok("PATCH", "/api/notifications", map[string]any{"events": false})
	f.set("2027-03-29T10:01")
	expect("events are turned off", 4)
	mum.ok("PATCH", "/api/notifications", map[string]any{})
	code = http.StatusGone
	f.set("2027-03-30T09:01")
	expect("the phone is gone", 5)
	if n := mum.ok("GET", "/api/notifications", nil)["phones"]; n != 0.0 {
		t.Errorf("a phone that is gone was kept: %v", n)
	}
}

// ---- Backup ----

func TestBackupAndRestore(t *testing.T) {
	f := start(t, "2027-01-01T12:00")
	mum := f.parent()
	mum.ok("POST", "/api/c/tasks", map[string]any{"title": "Before"})
	for i := range 33 {
		f.clock.Store(time.Date(2027, 1, 1+i, 3, 20, 0, 0, berlin).UnixMilli())
		f.s.backupIfDue()
		f.s.backupIfDue()
	}
	list := f.s.nightly()
	if len(list) != 30 || filepath.Base(list[29]) != "family-2027-02-02.db.gz" || filepath.Base(list[0]) != "family-2027-01-04.db.gz" {
		t.Fatalf("%d backups, %v", len(list), list)
	}
	mum.ok("POST", "/api/c/tasks", map[string]any{"title": "After"})
	f.s.db.Close()
	if err := restore(f.s.dataDir, list[29]); err != nil {
		t.Fatal(err)
	}
	s, err := newServer(f.s.dataDir, "https://family.example", "Europe/Berlin")
	if err != nil {
		t.Fatal(err)
	}
	defer s.db.Close()
	rows, err := readRows(s.db, collections["tasks"], "")
	if err != nil || len(rows) != 1 || rows[0]["title"] != "Before" {
		t.Fatalf("after the restore: %v %v", rows, err)
	}
	if err := os.WriteFile(filepath.Join(f.s.dataDir, "bad.gz"), []byte("nonsense"), 0o600); err != nil {
		t.Fatal(err)
	}
	if restore(f.s.dataDir, filepath.Join(f.s.dataDir, "bad.gz")) == nil {
		t.Fatal("a broken file was restored")
	}
}

func TestExportHasNoSecrets(t *testing.T) {
	f := start(t, "2027-01-01T12:00")
	mum := f.parent()
	code, b := mum.raw("GET", "/api/export", nil)
	if code != 200 || !strings.Contains(string(b), `"First"`) {
		t.Fatal("export")
	}
	for _, w := range []string{"argon2id", f.s.setting("push_key"), f.s.setting("setup_code")} {
		if strings.Contains(string(b), w) {
			t.Errorf("the export contains %s", w)
		}
	}
}

func (u *user) parse(b []byte) map[string]any {
	u.t.Helper()
	m := map[string]any{}
	if err := json.Unmarshal(b, &m); err != nil {
		u.t.Fatalf("%v: %s", err, b)
	}
	return m
}
