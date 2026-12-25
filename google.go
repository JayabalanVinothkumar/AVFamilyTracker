package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Google Calendar: our own events are sent to one chosen calendar there.
// Google asks for a client of one's own, so the family creates one (login =
// client id, key = client secret) and then signs in once.

var (
	googleSignIn = "https://accounts.google.com/o/oauth2/v2/auth"
	googleTokens = "https://oauth2.googleapis.com/token"
	googleRevoke = "https://oauth2.googleapis.com/revoke"
)

func testGoogle(ctx context.Context, l *link) (map[string][]choice, error) {
	if !strings.HasSuffix(l.login, ".apps.googleusercontent.com") {
		return nil, bad("The client ID ends in .apps.googleusercontent.com")
	}
	if str(l.options["refresh"]) == "" {
		return nil, nil // the sign-in at Google comes next
	}
	if err := googleToken(ctx, l); err != nil {
		return nil, err
	}
	var all struct {
		Items []struct{ ID, Summary string } `json:"items"`
	}
	if _, err := l.ask(ctx, "GET", "/users/me/calendarList?minAccessRole=writer", nil, &all); err != nil {
		return nil, err
	}
	list := []choice{}
	for _, c := range all.Items {
		list = append(list, choice{c.ID, c.Summary})
	}
	return map[string][]choice{"calendars": list}, nil
}

func googleToken(ctx context.Context, l *link) error {
	refresh, err := l.s.reveal(str(l.options["refresh"]))
	if err != nil || refresh == "" {
		return bad("Sign in at Google first.")
	}
	if l.token != "" {
		return nil
	}
	var t struct {
		Access string `json:"access_token"`
	}
	_, err = l.plainAsk(ctx, googleTokens, url.Values{"client_id": {l.login}, "client_secret": {l.key}, "refresh_token": {refresh}, "grant_type": {"refresh_token"}}, &t)
	if c := codeOf(err); c == 400 || c == 401 {
		return bad("Google ended the sign-in. Sign in there again.")
	} else if err != nil {
		return err
	}
	l.token = t.Access
	return nil
}

// plainAsk leaves out the key: it is already in the form.
func (l *link) plainAsk(ctx context.Context, address string, form url.Values, out any) ([]byte, error) {
	bare := &link{s: l.s, kind: "form"}
	return bare.ask(ctx, "POST", address, form, out)
}

// handleGoogleStart returns the address of Google's sign-in page.
func (s *server) handleGoogleStart(w http.ResponseWriter, _ *http.Request, _ *person) error {
	l, err := s.linkOf("google")
	if err != nil {
		return err
	}
	state := secret()
	if err := setSetting(s.db, "google_state", digest(state)+" "+itoa(s.now().Add(15*time.Minute).UnixMilli())); err != nil {
		return err
	}
	return reply(w, map[string]string{"open": googleSignIn + "?" + url.Values{"client_id": {l.login}, "redirect_uri": {s.baseURL + "/api/google/back"}, "response_type": {"code"}, "scope": {"https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly"}, "access_type": {"offline"}, "prompt": {"consent"}, "state": {state}}.Encode()})
}

// handleGoogleBack is open without a cookie, because a phone may show Google's
// page in another window. The one-time state proves where the request began.
func (s *server) handleGoogleBack(w http.ResponseWriter, r *http.Request, _ *person) error {
	back := func(problem string) error {
		http.Redirect(w, r, "/#/connections/"+problem, http.StatusSeeOther)
		return nil
	}
	parts := strings.Fields(s.setting("google_state"))
	q := r.URL.Query()
	if len(parts) != 2 || parts[0] != digest(q.Get("state")) || parts[1] < itoa(s.now().UnixMilli()) {
		return back("google-expired")
	}
	_ = setSetting(s.db, "google_state", "")
	if q.Get("code") == "" {
		return back("google-cancelled")
	}
	l, err := s.linkOf("google")
	if err != nil {
		return back("google-failed")
	}
	var t struct {
		Refresh string `json:"refresh_token"`
	}
	if _, err := l.plainAsk(r.Context(), googleTokens, url.Values{"client_id": {l.login}, "client_secret": {l.key}, "code": {q.Get("code")}, "redirect_uri": {s.baseURL + "/api/google/back"}, "grant_type": {"authorization_code"}}, &t); err != nil || t.Refresh == "" {
		return back("google-failed")
	}
	l.options["refresh"] = s.hide(t.Refresh)
	options, _ := json.Marshal(l.options)
	if _, err := s.db.Exec("UPDATE connections SET options=?, problem='' WHERE kind='google'", string(options)); err != nil {
		return err
	}
	return back("google-connected")
}

// googleEvent is one of our events in Google's words.
func (s *server) googleEvent(e storedEvent, row map[string]any) map[string]any {
	v := map[string]any{"summary": e.title, "location": e.place, "description": str(row["notes"]), "status": "confirmed"}
	zone := e.location(s.home()).String()
	moment := func(at string) map[string]any { return map[string]any{"dateTime": at + ":00", "timeZone": zone} }
	if e.allDay {
		end, _ := time.Parse(dateForm, e.end)
		v["start"], v["end"] = map[string]any{"date": e.start}, map[string]any{"date": end.AddDate(0, 0, 1).Format(dateForm)}
	} else {
		v["start"], v["end"] = moment(e.start), moment(e.end)
	}
	recurrence := []string{}
	if e.rule != "" {
		recurrence = append(recurrence, "RRULE:"+e.rule)
		for _, d := range e.skip {
			day := strings.ReplaceAll(d[:10], "-", "")
			if e.allDay {
				recurrence = append(recurrence, "EXDATE;VALUE=DATE:"+day)
			} else {
				recurrence = append(recurrence, "EXDATE;TZID="+zone+":"+day+"T"+strings.ReplaceAll(e.start[11:], ":", "")+"00")
			}
		}
	}
	v["recurrence"] = recurrence
	reminders := []map[string]any{}
	for _, m := range e.reminders {
		if m >= 0 && m <= 40320 && len(reminders) < 5 { // Google knows no reminder after the start
			reminders = append(reminders, map[string]any{"method": "popup", "minutes": m})
		}
	}
	v["reminders"] = map[string]any{"useDefault": false, "overrides": reminders}
	return v
}

func syncGoogle(ctx context.Context, l *link) (count, error) {
	var n count
	calendar := str(l.options["calendar"])
	if calendar == "" {
		return n, bad("Choose a calendar at Google first.")
	}
	if err := googleToken(ctx, l); err != nil {
		return n, err
	}
	s := l.s
	had, err := s.takenOf(s.db, "google", "events")
	if err != nil {
		return n, err
	}
	rows, err := readRows(s.db, collections["events"], "WHERE file_uid='' AND id NOT IN (SELECT row FROM taken WHERE part='events' AND kind<>'google')")
	if err != nil {
		return n, err
	}
	stored, err := s.loadEvents()
	if err != nil {
		return n, err
	}
	plans := map[string]storedEvent{}
	for _, e := range stored {
		plans[e.id] = e
	}
	base := "/calendars/" + url.PathEscape(calendar) + "/events"
	keep := func(id, row, sign string) error {
		_, err := s.db.Exec("INSERT INTO taken(kind,part,outside,row,sign,own,at) VALUES('google','events',?,?,?,1,?) ON CONFLICT(kind,part,outside) DO UPDATE SET sign=excluded.sign, at=excluded.at", id, row, sign, s.now().UnixMilli())
		return err
	}
	there := map[string]bool{}
	for _, row := range rows {
		e, ok := plans[str(row["id"])]
		if !ok {
			continue
		}
		v := s.googleEvent(e, row)
		b, _ := json.Marshal(v)
		sign := digest(string(b))[:16] + " " + calendar
		id := digest("event/" + e.id + "/" + calendar)[:40] // Google allows these letters
		there[id] = true
		h, known := had[id]
		if known && h.sign == sign {
			continue
		}
		if !known {
			v["id"] = id
			_, err = l.ask(ctx, "POST", base, v, nil)
			if codeOf(err) == 409 { // sent earlier, or deleted there: bring it back
				_, err = l.ask(ctx, "PUT", base+"/"+id, v, nil)
			}
			n.Added++
		} else {
			_, err = l.ask(ctx, "PUT", base+"/"+id, v, nil)
			n.Changed++
		}
		if err != nil {
			return n, err
		}
		if err := keep(id, e.id, sign); err != nil {
			return n, err
		}
	}
	for id, h := range had {
		if !there[id] {
			if err := googleRemove(ctx, l, id, h.sign); err != nil {
				return n, err
			}
			n.Removed++
		}
	}
	return n, nil
}

// googleRemove finds the calendar in the sign, because another one may have
// been chosen since.
func googleRemove(ctx context.Context, l *link, id, sign string) error {
	_, calendar, _ := strings.Cut(sign, " ")
	base := "/calendars/" + url.PathEscape(calendar) + "/events"
	if _, err := l.ask(ctx, "DELETE", base+"/"+id, nil, nil); err != nil && codeOf(err) != 404 && codeOf(err) != 410 {
		return err
	}
	_, err := l.s.db.Exec("DELETE FROM taken WHERE kind='google' AND outside=?", id)
	return err
}

func leaveGoogle(ctx context.Context, l *link) {
	if googleToken(ctx, l) != nil {
		return
	}
	had, _ := l.s.takenOf(l.s.db, "google", "events")
	for id, h := range had {
		if err := googleRemove(ctx, l, id, h.sign); err != nil {
			break
		}
	}
	if refresh, err := l.s.reveal(str(l.options["refresh"])); err == nil {
		_, _ = l.plainAsk(ctx, googleRevoke, url.Values{"token": {refresh}}, nil)
	}
}

// eventsMoved sends changes to Google a few seconds after the last one.
func (s *server) eventsMoved() {
	var n int
	if s.db.QueryRow("SELECT count(*) FROM connections WHERE kind='google'").Scan(&n) != nil || n == 0 {
		return
	}
	s.soonLock.Lock()
	defer s.soonLock.Unlock()
	if s.soon != nil {
		s.soon.Stop()
	}
	s.soon = time.AfterFunc(5*time.Second, func() {
		if _, err := s.syncNow("google"); err != nil && !errors.Is(err, errGone) {
			log.Printf("google: %v", err)
		}
	})
}
