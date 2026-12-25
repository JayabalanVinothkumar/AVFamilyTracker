package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"
)

// Connections to other apps the family already uses. Each one is a small
// connector (see connectors.go); this file keeps their settings, runs them
// and makes sure that nothing arrives twice or comes back after it was
// ticked or deleted here.

type link struct {
	s                         *server
	kind, address, login, key string
	options                   map[string]any
	token                     string // given for a while, not stored
}

type choice struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type connector struct {
	address string                                                          // fixed address, empty when the family types it
	test    func(ctx context.Context, l *link) (map[string][]choice, error) // also returns what can be chosen
	sync    func(ctx context.Context, l *link) (count, error)
	leave   func(ctx context.Context, l *link) // tidy up on the other side
}

type count struct {
	Added   int `json:"added"`
	Changed int `json:"changed"`
	Removed int `json:"removed"`
}

func (c *count) add(o count) { c.Added += o.Added; c.Changed += o.Changed; c.Removed += o.Removed }

const connectTables = `
CREATE TABLE IF NOT EXISTS connections(kind TEXT PRIMARY KEY, address TEXT NOT NULL, login TEXT NOT NULL, key TEXT NOT NULL, options TEXT NOT NULL, every TEXT NOT NULL, at INTEGER NOT NULL DEFAULT 0, problem TEXT NOT NULL DEFAULT '', result TEXT NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS taken(kind TEXT NOT NULL, part TEXT NOT NULL, outside TEXT NOT NULL, row TEXT NOT NULL, sign TEXT NOT NULL, own INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL, PRIMARY KEY(kind, part, outside));
`

var (
	privateNetwork = os.Getenv("VA_PRIVATE_NETWORK") == "1" // also allow apps at home or on this server
	everyHours     = map[string]time.Duration{"never": 0, "hour": time.Hour, "6hours": 6 * time.Hour, "day": 24 * time.Hour}
	running        sync.Mutex // one connection at a time is kind to a small server
)

// ---- Asking the other app ----

type answerError struct {
	code int
	text string
}

func (e *answerError) Error() string { return e.text }

func (l *link) auth(r *http.Request) {
	switch l.kind {
	case "grocy":
		r.Header.Set("GROCY-API-KEY", l.key)
	case "gemini":
		r.Header.Set("x-goog-api-key", l.key)
	case "claude":
		r.Header.Set("x-api-key", l.key)
		r.Header.Set("anthropic-version", "2023-06-01")
	case "immich":
		r.Header.Set("x-api-key", l.key)
	case "nextcloud":
		r.SetBasicAuth(l.login, l.key)
	default:
		if l.token != "" {
			r.Header.Set("Authorization", "Bearer "+l.token)
		} else if l.key != "" {
			r.Header.Set("Authorization", "Bearer "+l.key)
		}
	}
}

// ask sends one request. in may be nil, a string (sent as it is), url.Values
// or anything that becomes JSON.
func (l *link) ask(ctx context.Context, method, path string, in, out any) ([]byte, error) {
	var body io.Reader
	kind := ""
	switch v := in.(type) {
	case nil:
	case string:
		body, kind = strings.NewReader(v), "application/xml"
	case url.Values:
		body, kind = strings.NewReader(v.Encode()), "application/x-www-form-urlencoded"
	default:
		b, err := json.Marshal(v)
		if err != nil {
			return nil, err
		}
		body, kind = bytes.NewReader(b), "application/json"
	}
	address := path
	if !strings.HasPrefix(path, "http") {
		address = l.address + path
	}
	r, err := http.NewRequestWithContext(ctx, method, address, body)
	if err != nil {
		return nil, bad("Enter a complete web address, starting with https://")
	}
	if kind != "" {
		r.Header.Set("Content-Type", kind)
	}
	r.Header.Set("Accept", "application/json, */*;q=0.5")
	r.Header.Set("User-Agent", "FamilyApp/1.0")
	if method == "PROPFIND" {
		r.Header.Set("Depth", "1")
	}
	l.auth(r)
	resp, err := l.s.connect.Do(r)
	if err != nil {
		return nil, unreachable(err)
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, 30<<20+1))
	if err != nil || len(b) > 30<<20 {
		return nil, bad("The answer was too large or broke off.")
	}
	if resp.StatusCode >= 300 {
		text := fmt.Sprintf("The other app answered with code %d.", resp.StatusCode)
		switch resp.StatusCode {
		case 401, 403:
			text = "The other app refused the key or password."
		case 404, 405:
			text = "The other app was not found at this address."
		case 429:
			text = "The other app asks to wait before trying again."
		}
		return b, &answerError{resp.StatusCode, text}
	}
	if out != nil {
		if err := json.Unmarshal(b, out); err != nil {
			return b, bad("This address answers, but not like the app that is expected there.")
		}
	}
	return b, nil
}

func unreachable(err error) error {
	switch {
	case strings.Contains(err.Error(), "is not a public address"):
		return bad("This address is inside a private network, which this server does not allow.")
	case errors.Is(err, context.DeadlineExceeded), strings.Contains(err.Error(), "Timeout"), strings.Contains(err.Error(), "timeout"):
		return bad("The other app took too long to answer.")
	}
	return bad("The other app can't be reached. Check the address.")
}

func codeOf(err error) int {
	var a *answerError
	if errors.As(err, &a) {
		return a.code
	}
	return 0
}

// ---- Taking things over ----

// thing is one item of the other app. Its sign tells whether it changed; load
// is only called when it is new or changed.
type thing struct {
	id, sign string
	load     func() (map[string]any, error)
}

func ready(id string, v map[string]any) thing {
	b, _ := json.Marshal(v)
	return thing{id, digest(string(b))[:16], func() (map[string]any, error) { return v, nil }}
}

type taken struct {
	row, sign string
	own       bool // was here before, so it is never removed
	at        int64
}

func (s *server) takenOf(q querier, kind, part string) (map[string]taken, error) {
	rows, err := q.Query("SELECT outside,row,sign,own,at FROM taken WHERE kind=? AND part=?", kind, part)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]taken{}
	for rows.Next() {
		var id string
		var t taken
		if err := rows.Scan(&id, &t.row, &t.sign, &t.own, &t.at); err != nil {
			return nil, err
		}
		out[id] = t
	}
	return out, rows.Err()
}

// takeOver brings the things of another app into one of ours. What was ticked
// or deleted here stays that way. What is gone there leaves here as well, if
// tidy is set and nobody touched it.
func (s *server) takeOver(kind, part string, things []thing, tidy bool) (count, error) {
	var n count
	c := collections[part]
	had, err := s.takenOf(s.db, kind, part)
	if err != nil {
		return n, err
	}
	type job struct {
		thing
		values map[string]any
	}
	var jobs []job
	there := map[string]bool{}
	for _, t := range things {
		if there[t.id] {
			continue
		}
		there[t.id] = true
		if h, ok := had[t.id]; ok && h.sign == t.sign {
			continue
		}
		v, err := t.load()
		if err != nil {
			return n, err
		}
		if v != nil {
			jobs = append(jobs, job{t, v})
		}
	}
	err = s.inTx(func(tx *sql.Tx) error {
		n = count{}
		now := s.now().UnixMilli()
		keep := func(t thing, row string, own bool) error {
			_, err := tx.Exec("INSERT INTO taken(kind,part,outside,row,sign,own,at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(kind,part,outside) DO UPDATE SET sign=excluded.sign, at=excluded.at", kind, part, t.id, row, t.sign, own, now)
			return err
		}
		for _, j := range jobs {
			h, known := had[j.id]
			if known {
				row, err := getRow(tx, c, h.row)
				if err != nil && !errors.Is(err, errGone) {
					return err
				}
				if err == nil && row["done"] != true {
					if _, err := s.save(tx, c, h.row, j.values, nil); err != nil {
						return fmt.Errorf("%s: %w", str(j.values["name"])+str(j.values["title"]), err)
					}
					n.Changed++
				}
				if err := keep(j.thing, h.row, h.own); err != nil {
					return err
				}
				continue
			}
			if part == "shopping_items" {
				var id string
				_ = tx.QueryRow("SELECT id FROM shopping_items WHERE done=0 AND list=? AND name=? COLLATE NOCASE", j.values["list"], j.values["name"]).Scan(&id)
				if id != "" {
					if err := keep(j.thing, id, true); err != nil {
						return err
					}
					continue
				}
			}
			row, err := s.save(tx, c, "", j.values, nil)
			var u *userError
			if errors.As(err, &u) {
				log.Printf("%s: one item was left out: %v", kind, err)
				continue
			} else if err != nil {
				return err
			}
			if err := keep(j.thing, str(row["id"]), false); err != nil {
				return err
			}
			n.Added++
		}
		if !tidy {
			return nil
		}
		for id, h := range had {
			if there[id] {
				continue
			}
			if _, err := tx.Exec("DELETE FROM taken WHERE kind=? AND part=? AND outside=?", kind, part, id); err != nil {
				return err
			}
			row, err := getRow(tx, c, h.row)
			if errors.Is(err, errGone) || err == nil && (h.own || row["done"] == true || num(row["updated_at"]) > h.at) {
				continue
			} else if err != nil {
				return err
			}
			if c.remove != nil {
				if err := c.remove(s, tx, row, nil); err != nil {
					return err
				}
			}
			if _, err := tx.Exec("DELETE FROM "+part+" WHERE id=?", h.row); err != nil {
				return err
			}
			n.Removed++
		}
		return nil
	})
	if err != nil {
		return count{}, err
	}
	if n != (count{}) {
		s.changed(append([]string{part}, c.touches...)...)
	}
	return n, nil
}

// ---- Settings and running ----

func (s *server) linkOf(kind string) (*link, error) {
	l := &link{s: s, kind: kind}
	var key, options string
	err := s.db.QueryRow("SELECT address,login,key,options FROM connections WHERE kind=?", kind).Scan(&l.address, &l.login, &key, &options)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errGone
	} else if err != nil {
		return nil, err
	}
	if l.key, err = s.reveal(key); err != nil {
		return nil, bad(err.Error())
	}
	_ = json.Unmarshal([]byte(options), &l.options)
	if l.options == nil {
		l.options = map[string]any{}
	}
	return l, nil
}

func (l *link) list(option string) []string { return strs(l.options[option]) }

func (l *link) on(option string) bool {
	v, given := l.options[option].(bool)
	return !given || v
}

// hostOf is all that the app shows of an address again.
func hostOf(address string) string {
	u, err := url.Parse(address)
	if err != nil {
		return ""
	}
	return u.Host
}

func (s *server) handleConnections(w http.ResponseWriter, _ *http.Request, _ *person) error {
	rows, err := s.db.Query("SELECT kind,address,login,options,every,at,problem,result FROM connections")
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var kind, address, login, options, every, problem, result string
		var at int64
		if err := rows.Scan(&kind, &address, &login, &options, &every, &at, &problem, &result); err != nil {
			return err
		}
		var o map[string]any
		_ = json.Unmarshal([]byte(options), &o)
		signedIn := str(o["refresh"]) != ""
		delete(o, "refresh")
		out = append(out, map[string]any{"signed_in": signedIn, "kind": kind, "host": hostOf(address), "login": login, "options": o, "every": every, "at": at, "problem": problem, "result": json.RawMessage(result)})
	}
	return reply(w, map[string]any{"connections": out, "back": s.baseURL + "/api/google/back", "private": privateNetwork || allowLocal})
}

func (s *server) connector(r *http.Request) (string, connector, error) {
	kind := r.PathValue("kind")
	c, ok := connectors[kind]
	if !ok {
		return "", c, errGone
	}
	return kind, c, nil
}

// handleConnect tests the address and key, and only then stores them.
func (s *server) handleConnect(w http.ResponseWriter, r *http.Request, _ *person) error {
	kind, c, err := s.connector(r)
	if err != nil {
		return err
	}
	var in struct {
		Address, Login, Key, Every string
		Options                    map[string]any
	}
	if err := readJSON(r, &in); err != nil {
		return err
	}
	l, err := s.linkOf(kind)
	fresh := errors.Is(err, errGone)
	if fresh || err != nil {
		l = &link{s: s, kind: kind, options: map[string]any{}}
	}
	moved := false
	if a := strings.TrimRight(strings.TrimSpace(in.Address), "/"); a != "" && a != l.address {
		if u, err := url.Parse(a); err != nil || u.Host == "" || u.User != nil || u.Scheme != "https" && u.Scheme != "http" {
			return bad("Enter a complete web address, starting with https://")
		}
		moved, l.address = !fresh, a
	}
	if c.address != "" {
		l.address = c.address
	}
	if v := strings.TrimSpace(in.Login); v != "" {
		l.login = v
	}
	if v := strings.TrimSpace(in.Key); v != "" && v != hidden {
		l.key = v
	} else if moved {
		return bad("Enter the key again for the new address.") // never send it somewhere else
	}
	if l.address == "" || l.key == "" {
		return bad("Fill in the address and the key.")
	}
	delete(in.Options, "refresh")
	for k, v := range in.Options {
		l.options[k] = v
	}
	if _, ok := everyHours[in.Every]; !ok {
		in.Every = "day"
	}
	var choices map[string][]choice
	if c.test != nil {
		ctx, cancel := context.WithTimeout(r.Context(), 40*time.Second)
		defer cancel()
		if choices, err = c.test(ctx, l); err != nil {
			return asBad(err)
		}
	}
	options, _ := json.Marshal(l.options)
	if len(options) > 100_000 {
		return bad("The request could not be read.")
	}
	if _, err := s.db.Exec("INSERT INTO connections(kind,address,login,key,options,every) VALUES(?,?,?,?,?,?) ON CONFLICT(kind) DO UPDATE SET address=excluded.address,login=excluded.login,key=excluded.key,options=excluded.options,every=excluded.every,problem=''", kind, l.address, l.login, s.hide(l.key), string(options), in.Every); err != nil {
		return err
	}
	s.changed("connections")
	return reply(w, map[string]any{"ok": true, "choices": choices})
}

func asBad(err error) error {
	var a *answerError
	if errors.As(err, &a) {
		return bad(a.text)
	}
	return err
}

func (s *server) handleChoices(w http.ResponseWriter, r *http.Request, _ *person) error {
	kind, c, err := s.connector(r)
	if err != nil {
		return err
	}
	l, err := s.linkOf(kind)
	if err != nil {
		return err
	}
	choices, err := c.test(r.Context(), l)
	if err != nil {
		return asBad(err)
	}
	return reply(w, choices)
}

func (s *server) handleSync(w http.ResponseWriter, r *http.Request, _ *person) error {
	kind, _, err := s.connector(r)
	if err != nil {
		return err
	}
	n, err := s.syncNow(kind)
	if err != nil {
		return asBad(err)
	}
	return reply(w, n)
}

func (s *server) syncNow(kind string) (count, error) {
	running.Lock()
	defer running.Unlock()
	l, err := s.linkOf(kind)
	if err != nil {
		return count{}, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	n, err := connectors[kind].sync(ctx, l)
	problem := ""
	if err != nil {
		problem = "Something went wrong. Try again later."
		var u *userError
		var a *answerError
		if errors.As(err, &u) {
			problem = u.text
		} else if errors.As(err, &a) {
			problem = a.text
		} else {
			log.Printf("%s: %v", kind, err)
			err = bad(problem)
		}
	}
	result, _ := json.Marshal(n)
	if _, err := s.db.Exec("UPDATE connections SET at=?, problem=?, result=? WHERE kind=?", s.now().UnixMilli(), problem, string(result), kind); err != nil {
		return n, err
	}
	s.changed("connections")
	return n, err
}

func (s *server) handleDisconnect(w http.ResponseWriter, r *http.Request, _ *person) error {
	kind, c, err := s.connector(r)
	if err != nil {
		return err
	}
	running.Lock()
	defer running.Unlock()
	if l, err := s.linkOf(kind); err == nil && c.leave != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		c.leave(ctx, l)
		cancel()
	}
	// What was taken over stays, and so does the memory of it: connecting
	// again must not bring everything a second time.
	if _, err := s.db.Exec("DELETE FROM connections WHERE kind=?", kind); err != nil {
		return err
	}
	s.changed("connections", "calendar", "outside_calendars")
	return reply(w, map[string]any{"ok": true})
}

// syncDue runs from the clock.
func (s *server) syncDue() {
	rows, err := s.db.Query("SELECT kind,every,at,problem FROM connections WHERE every<>'never'")
	if err != nil {
		log.Printf("connections: %v", err)
		return
	}
	var due []string
	now := s.now()
	for rows.Next() {
		var kind, every, problem string
		var at int64
		if rows.Scan(&kind, &every, &at, &problem) != nil {
			continue
		}
		if now.Sub(time.UnixMilli(at)) >= everyHours[every] && connectors[kind].sync != nil {
			due = append(due, kind)
		}
	}
	rows.Close()
	if len(due) == 0 || !s.syncing.TryLock() {
		return
	}
	go func() {
		defer s.syncing.Unlock()
		for _, k := range due {
			_, _ = s.syncNow(k)
		}
	}()
}

// mainList is where shopping from other apps goes.
func (l *link) mainList() (string, error) {
	id := str(l.options["to_list"])
	if id != "" {
		if _, err := getRow(l.s.db, collections["shopping_lists"], id); err == nil {
			return id, nil
		}
	}
	err := l.s.db.QueryRow("SELECT id FROM shopping_lists WHERE saved=0 ORDER BY created_at LIMIT 1").Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", bad("Make a shopping list first.")
	}
	return id, err
}
