package main

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"html/template"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// The Android app shows this app in a window of its own and brings its own
// notifications, without any service in between: every quarter of an hour it
// asks what is new, and it gets the reminders of the next two days in advance,
// so that the phone can show each of them to the minute.

const phoneAhead = 48 * time.Hour

func (s *server) handlePhone(w http.ResponseWriter, r *http.Request, me *person) error {
	now := s.now()
	since, _ := strconv.ParseInt(r.URL.Query().Get("since"), 10, 64)
	since = max(since, now.Add(-24*time.Hour).UnixMilli())
	var wants string
	if err := s.db.QueryRow("SELECT wants FROM logins WHERE person=?", me.ID).Scan(&wants); err != nil {
		return err
	}
	type item struct {
		Mark  string `json:"mark"`
		Title string `json:"title"`
		Body  string `json:"body"`
		Open  string `json:"open"`
		At    int64  `json:"at"`
	}
	news, soon := []item{}, []item{}
	rows, err := s.db.Query("SELECT id,title,body,open,at,topic,mark FROM news WHERE person=? AND at>? AND read=0 ORDER BY at LIMIT 50", me.ID, since)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var i item
		var id, topic string
		if err := rows.Scan(&id, &i.Title, &i.Body, &i.Open, &i.At, &topic, &i.Mark); err != nil {
			return err
		}
		if i.Mark == "" {
			i.Mark = id
		}
		if wantsTopic(wants, topic) {
			news = append(news, i)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	list, err := s.remindersBetween(now, now.Add(phoneAhead), now)
	if err != nil {
		return err
	}
	lang := s.languageOf(me.ID)
	for _, x := range list {
		for _, p := range x.who {
			if p == me.ID && wantsTopic(wants, x.topic) && x.at.UnixMilli() >= x.changed-60_000 {
				soon = append(soon, item{x.mark, x.note.Title(lang), x.note.Body(lang), x.note.Open, x.at.UnixMilli()})
			}
		}
	}
	return reply(w, map[string]any{"now": now.UnixMilli(), "news": news, "soon": soon})
}

// ---- Outside sign-in from the app ----
//
// Providers refuse to show their pages inside an app, so the phone's browser
// opens them. The way back leads into the app with a pass. It works once, for
// five minutes, and only together with the secret that the app kept.

type pass struct {
	For, Person, Lock, ID string
	Until                 int64
}

func (s *server) newPass(what, person, lock string) (string, error) {
	b, err := json.Marshal(pass{what, person, lock, secret(), s.now().Add(5 * time.Minute).UnixMilli()})
	return s.hide(string(b)), err
}

func (s *server) openPass(what, text string) (*pass, error) {
	var p pass
	b, err := s.reveal(text)
	if err != nil || json.Unmarshal([]byte(b), &p) != nil || p.For != what || p.Until < s.now().UnixMilli() {
		return nil, bad("That took too long. Try again.")
	}
	res, err := s.db.Exec("INSERT OR IGNORE INTO sent(what,at) VALUES(?,?)", "pass/"+p.ID, s.now().UnixMilli())
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return nil, bad("That took too long. Try again.")
	}
	return &p, nil
}

// handlePhonePass lets the browser act for the person signed in to the app,
// to link an outside account.
func (s *server) handlePhonePass(w http.ResponseWriter, _ *http.Request, me *person) error {
	t, err := s.newPass("start", me.ID, "")
	if err != nil {
		return err
	}
	return reply(w, map[string]string{"pass": t})
}

func (s *server) handlePhoneSignIn(w http.ResponseWriter, r *http.Request, _ *person) error {
	var in struct{ Pass, Secret string }
	if err := readJSON(r, &in); err != nil {
		return err
	}
	p, err := s.openPass("enter", in.Pass)
	if err != nil {
		return err
	}
	sum := sha256.Sum256([]byte(in.Secret))
	if subtle.ConstantTimeCompare([]byte(b64.EncodeToString(sum[:])), []byte(p.Lock)) != 1 {
		return bad("That took too long. Try again.")
	}
	if err := s.startSession(w, r, p.Person); err != nil {
		return err
	}
	return reply(w, map[string]any{"ok": true})
}

var backPage = template.Must(template.New("").Parse(`<!doctype html>
<html lang="{{.Lang}}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>VA Family Tracker</title><link rel="stylesheet" href="/app/style.css">
<div class="door"><div class="card"><img src="/icons/family-192.png" alt="" width="84" height="84"><h1>{{.Title}}</h1><a class="big" href="{{.Link}}">{{.Button}}</a></div></div>
`))

// backToApp ends a sign-in in the phone's browser. The link names our app, so
// that no other one can take the pass, and phones only follow it after a tap.
func (s *server) backToApp(w http.ResponseWriter, r *http.Request, result, pass string) error {
	lang := pickLanguage(strings.ToLower(clip(r.Header.Get("Accept-Language"), 2)))
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	link := "intent://back?" + url.Values{"result": {result}, "pass": {pass}}.Encode() + "#Intent;scheme=vafamily;package=app.vafamily;end"
	return backPage.Execute(w, map[string]any{"Lang": lang, "Title": say(lang, "One more tap"), "Button": say(lang, "Back to the app"), "Link": template.URL(link)})
}
