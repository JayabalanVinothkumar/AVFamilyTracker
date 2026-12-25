package main

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"
)

// Other programs: access keys for reading and changing the family's data at
// /api/v1, and calls to outside addresses when something changes.

const programTables = `
CREATE TABLE IF NOT EXISTS programs(id TEXT PRIMARY KEY, name TEXT NOT NULL, digest TEXT NOT NULL UNIQUE, writes INTEGER NOT NULL, created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS hooks(id TEXT PRIMARY KEY, address TEXT NOT NULL, host TEXT NOT NULL, secret TEXT NOT NULL, kinds TEXT NOT NULL, live INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, at INTEGER NOT NULL DEFAULT 0, code INTEGER NOT NULL DEFAULT 0, problem TEXT NOT NULL DEFAULT '', fails INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS screens(id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL DEFAULT 0);
`

type programPart struct {
	collection string
	writes     bool
	about      string
}

var programParts = map[string]programPart{
	"shopping": {"shopping_items", true, "Things to buy. Without “list”, a new one goes on the main list."},
	"lists":    {"shopping_lists", true, "Shopping lists, and saved lists that can be used again."},
	"pantry":   {"pantry", true, "What is in stock."},
	"tasks":    {"tasks", true, "Tasks."},
	"events":   {"events", true, "Events as they were entered. For what happens on a day, ask /calendar."},
	"meals":    {"meals", true, "The meal plan."},
	"notes":    {"notes", true, "Notes on the family's board."},
	"recipes":  {"recipes", false, "Recipes."},
	"family":   {"people", false, "The people of the family, without health notes."},
	"planning": {"week_plan", false, "The weekly plan of school, work and activities."},
}

// ---- Keys ----

func (s *server) program(r *http.Request) (*person, bool, error) {
	key, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok || key == "" {
		return nil, false, nil
	}
	p := &person{Role: "parent", program: true}
	var writes bool
	var seen int64
	err := s.db.QueryRow("SELECT id,name,writes,seen_at FROM programs WHERE digest=?", digest(key)).Scan(&p.token, &p.Name, &writes, &seen)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, false, nil
	} else if err != nil {
		return nil, false, err
	}
	if now := s.now().UnixMilli(); now-seen > 60_000 {
		if _, err := s.db.Exec("UPDATE programs SET seen_at=? WHERE id=?", now, p.token); err != nil {
			return nil, false, err
		}
	}
	return p, writes, nil
}

func (s *server) handlePrograms(w http.ResponseWriter, _ *http.Request, _ *person) error {
	rows, err := s.db.Query("SELECT id,name,writes,created_at,seen_at FROM programs ORDER BY created_at")
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, name string
		var writes bool
		var made, seen int64
		if err := rows.Scan(&id, &name, &writes, &made, &seen); err != nil {
			return err
		}
		out = append(out, map[string]any{"id": id, "name": name, "writes": writes, "created_at": made, "seen_at": seen})
	}
	return reply(w, out)
}

func (s *server) handleNewProgram(w http.ResponseWriter, r *http.Request, _ *person) error {
	var in struct {
		Name   string
		Writes bool
	}
	if err := readJSON(r, &in); err != nil {
		return err
	}
	if in.Name = short(in.Name, 100); in.Name == "" {
		return bad("Fill in the name.")
	}
	if err := s.fewerThan("programs", 20, "There can be 20 access keys. Delete one first."); err != nil {
		return err
	}
	key := "va_" + secret()
	if _, err := s.db.Exec("INSERT INTO programs(id,name,digest,writes,created_at) VALUES(?,?,?,?,?)", newID(), in.Name, digest(key), in.Writes, s.now().UnixMilli()); err != nil {
		return err
	}
	return reply(w, map[string]string{"key": key})
}

func (s *server) fewerThan(table string, most int, text string) error {
	var n int
	if err := s.db.QueryRow("SELECT count(*) FROM " + table).Scan(&n); err != nil {
		return err
	}
	if n >= most {
		return bad(text)
	}
	return nil
}

func (s *server) handleRemoveFrom(table string) handler {
	return func(w http.ResponseWriter, r *http.Request, _ *person) error {
		if _, err := s.db.Exec("DELETE FROM "+table+" WHERE id=?", r.PathValue("id")); err != nil {
			return err
		}
		return reply(w, map[string]any{"ok": true})
	}
}

// ---- What a key reaches ----

func (s *server) programRoutes(mux *http.ServeMux) {
	guard := func(change bool, h handler) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			err := func() error {
				me, writes, err := s.program(r)
				if err != nil {
					return err
				}
				if me == nil {
					return &userError{401, "Send an access key: Authorization: Bearer va_…"}
				}
				if change && !writes {
					return &userError{403, "This key can only read."}
				}
				return h(w, r, me)
			}()
			s.answerError(w, r, err)
		}
	}
	part := func(change bool, h handler) handler {
		return func(w http.ResponseWriter, r *http.Request, me *person) error {
			p, ok := programParts[r.PathValue("part")]
			if !ok {
				return errGone
			}
			if change && !p.writes {
				return &userError{405, "This part can only be read."}
			}
			r.SetPathValue("name", p.collection)
			return h(w, r, me)
		}
	}
	mux.HandleFunc("GET /api/v1", func(w http.ResponseWriter, r *http.Request) { s.answerError(w, r, reply(w, s.describe())) })
	mux.HandleFunc("GET /api/v1/{part}", guard(false, part(false, s.handleProgramList)))
	mux.HandleFunc("GET /api/v1/{part}/{id}", guard(false, part(false, s.handleProgramGet)))
	mux.HandleFunc("POST /api/v1/{part}", guard(true, part(true, s.handleProgramCreate)))
	mux.HandleFunc("PATCH /api/v1/{part}/{id}", guard(true, part(true, s.handleChange)))
	mux.HandleFunc("DELETE /api/v1/{part}/{id}", guard(true, part(true, s.handleRemove)))
	mux.HandleFunc("GET /api/v1/calendar", guard(false, s.handleCalendar))
	mux.HandleFunc("GET /api/v1/live", guard(false, s.handleLive))
}

func forProgram(part string, row map[string]any) map[string]any {
	if part == "people" {
		out := map[string]any{}
		for _, k := range []string{"id", "name", "role", "color", "birthday", "nicknames", "created_at", "updated_at"} {
			out[k] = row[k]
		}
		return out
	}
	return row
}

func (s *server) handleProgramList(w http.ResponseWriter, r *http.Request, _ *person) error {
	name := r.PathValue("name")
	rows, err := readRows(s.db, collections[name], "")
	if err != nil {
		return err
	}
	for i := range rows {
		rows[i] = forProgram(name, rows[i])
	}
	return reply(w, rows)
}

func (s *server) handleProgramGet(w http.ResponseWriter, r *http.Request, _ *person) error {
	name := r.PathValue("name")
	row, err := getRow(s.db, collections[name], r.PathValue("id"))
	if err != nil {
		return err
	}
	return reply(w, forProgram(name, row))
}

func (s *server) handleProgramCreate(w http.ResponseWriter, r *http.Request, me *person) error {
	if r.PathValue("part") == "shopping" {
		var in map[string]any
		if err := readJSON(r, &in); err != nil {
			return err
		}
		if str(in["list"]) == "" {
			id, err := (&link{s: s}).mainList()
			if err != nil {
				return err
			}
			in["list"] = id
		}
		b, _ := json.Marshal(in)
		r.Body = io.NopCloser(bytes.NewReader(b))
	}
	return s.handleCreate(w, r, me)
}

// describe is the OpenAPI description, made from the same list of fields that
// the database is made from.
func (s *server) describe() map[string]any {
	ref := func(n string) map[string]any { return map[string]any{"$ref": "#/components/schemas/" + n} }
	answer := func(schema any) map[string]any {
		return map[string]any{"200": map[string]any{"description": "OK", "content": map[string]any{"application/json": map[string]any{"schema": schema}}}, "400": map[string]any{"description": "The reason is in “error”."}, "401": map[string]any{"description": "No valid key."}, "404": map[string]any{"description": "Not there any more."}}
	}
	body := func(n string) map[string]any {
		return map[string]any{"required": true, "content": map[string]any{"application/json": map[string]any{"schema": ref(n)}}}
	}
	id := []any{map[string]any{"name": "id", "in": "path", "required": true, "schema": map[string]any{"type": "string"}}}
	paths, schemas := map[string]any{}, map[string]any{}
	for name, p := range programParts {
		props, need := map[string]any{}, []string{}
		for _, k := range []string{"id", "created_by"} {
			props[k] = map[string]any{"type": "string", "readOnly": true}
		}
		for _, k := range []string{"created_at", "updated_at"} {
			props[k] = map[string]any{"type": "integer", "readOnly": true, "description": "Milliseconds since 1970"}
		}
		for _, f := range collections[p.collection].fields {
			v := f.describe()
			if f.inner || !p.writes {
				v["readOnly"] = true
			}
			if f.need && !(name == "shopping" && f.name == "list") {
				need = append(need, f.name)
			}
			props[f.name] = v
		}
		if name == "family" {
			props = forProgram("people", props)
		}
		schemas[name] = map[string]any{"type": "object", "properties": props}
		if len(need) > 0 && p.writes {
			schemas[name].(map[string]any)["required"] = need
		}
		all := map[string]any{"get": map[string]any{"summary": p.about, "responses": answer(map[string]any{"type": "array", "items": ref(name)})}}
		one := map[string]any{"parameters": id, "get": map[string]any{"summary": "One entry", "responses": answer(ref(name))}}
		if p.writes {
			all["post"] = map[string]any{"summary": "Add", "requestBody": body(name), "responses": answer(ref(name))}
			one["patch"] = map[string]any{"summary": "Change; send only the fields that change", "requestBody": body(name), "responses": answer(ref(name))}
			one["delete"] = map[string]any{"summary": "Delete", "responses": answer(map[string]any{"type": "object"})}
		}
		paths["/"+name], paths["/"+name+"/{id}"] = all, one
	}
	day := func(n string) map[string]any {
		return map[string]any{"name": n, "in": "query", "required": true, "schema": map[string]any{"type": "string", "format": "date"}}
	}
	paths["/calendar"] = map[string]any{"get": map[string]any{"summary": "What happens between two days, with repeating events, birthdays and outside calendars", "parameters": []any{day("from"), day("to")}, "responses": answer(map[string]any{"type": "array", "items": map[string]any{"type": "object"}})}}
	kinds := partNames()
	paths["/live"] = map[string]any{"get": map[string]any{"summary": "Server-sent events. Each message names a part that changed: " + strings.Join(kinds, ", "), "responses": map[string]any{"200": map[string]any{"description": "OK", "content": map[string]any{"text/event-stream": map[string]any{}}}}}}
	return map[string]any{
		"openapi":    "3.1.0",
		"info":       map[string]any{"title": "VA Family Tracker", "version": appVersion, "description": "A parent makes an access key in the settings. Dates are 2026-12-25, times are 18:30 on the family's clock (" + s.home().String() + "). Money is in cents."},
		"servers":    []any{map[string]any{"url": s.baseURL + "/api/v1"}},
		"security":   []any{map[string]any{"key": []any{}}},
		"paths":      paths,
		"components": map[string]any{"schemas": schemas, "securitySchemes": map[string]any{"key": map[string]any{"type": "http", "scheme": "bearer"}}},
	}
}

func (f field) describe() map[string]any {
	list := func(kind string) map[string]any {
		return map[string]any{"type": "array", "items": map[string]any{"type": kind}}
	}
	switch f.kind {
	case kInt:
		return map[string]any{"type": "integer"}
	case kMoney:
		return map[string]any{"type": "integer", "description": "Cents"}
	case kBool:
		return map[string]any{"type": "boolean"}
	case kDate:
		return map[string]any{"type": "string", "description": "2026-12-25, or empty"}
	case kClock:
		return map[string]any{"type": "string", "description": "18:30, or empty"}
	case kStamp:
		return map[string]any{"type": "string", "description": "2026-12-25T18:30, or 2026-12-25 for whole days"}
	case kPeople:
		v := list("string")
		v["description"] = "Ids from /family"
		return v
	case kStrs:
		return list("string")
	case kInts:
		return list("integer")
	case kParts:
		return map[string]any{"type": "array", "items": map[string]any{"type": "object", "properties": map[string]any{"amount": map[string]any{"type": "number"}, "unit": map[string]any{"type": "string"}, "name": map[string]any{"type": "string"}}}}
	case kPick:
		return map[string]any{"type": "string", "enum": strings.Fields(f.picks)}
	}
	return map[string]any{"type": "string"}
}

// ---- Telling other programs ----

var kindOf = map[string]string{
	"shopping_items": "shopping", "shopping_lists": "shopping", "pantry": "pantry", "tasks": "tasks", "events": "events", "meals": "meals", "notes": "notes", "recipes": "recipes",
	"people": "family", "week_plan": "planning", "transactions": "budget", "regular_payments": "budget", "accounts": "budget", "budget_categories": "budget", "posts": "posts", "contacts": "contacts",
}

func partNames() []string {
	seen, out := map[string]bool{}, []string{}
	for _, k := range kindOf {
		if !seen[k] {
			seen[k] = true
			out = append(out, k)
		}
	}
	sort.Strings(out)
	return out
}

type hookQueue struct {
	sync.Mutex
	waiting map[string]bool
	sending sync.Mutex
}

// tellPrograms gathers what changed within a second into one call per kind.
func (s *server) tellPrograms(names []string) {
	s.hooks.Lock()
	defer s.hooks.Unlock()
	for _, n := range names {
		if n == "events" {
			go s.eventsMoved()
		}
		k := kindOf[n]
		if k == "" || s.connect == nil {
			continue
		}
		if s.hooks.waiting == nil {
			s.hooks.waiting = map[string]bool{}
			time.AfterFunc(time.Second, s.sendHooks)
		}
		s.hooks.waiting[k] = true
	}
}

type hook struct {
	id, address, secret, kinds string
}

func (s *server) sendHooks() {
	s.hooks.Lock()
	var kinds []string
	for k := range s.hooks.waiting {
		kinds = append(kinds, k)
	}
	s.hooks.waiting = nil
	s.hooks.Unlock()
	sort.Strings(kinds)
	s.hooks.sending.Lock()
	defer s.hooks.sending.Unlock()
	rows, err := s.db.Query("SELECT id,address,secret,kinds FROM hooks WHERE live=1")
	if err != nil {
		return // while shutting down
	}
	var all []hook
	for rows.Next() {
		var h hook
		if rows.Scan(&h.id, &h.address, &h.secret, &h.kinds) == nil {
			all = append(all, h)
		}
	}
	rows.Close()
	var done sync.WaitGroup
	for _, h := range all {
		done.Add(1)
		go func() {
			defer done.Done()
			want := jsonList[string](h.kinds)
			for _, k := range kinds {
				if len(want) == 0 || has(want, k) {
					s.callHook(h, k)
				}
			}
		}()
	}
	done.Wait()
}

func has(list []string, x string) bool {
	for _, y := range list {
		if x == y {
			return true
		}
	}
	return false
}

// callHook says what kind of thing changed, never the content. The receiver
// can check the signature: HMAC-SHA256 of "<time>.<body>" with the secret.
func (s *server) callHook(h hook, kind string) (int, string) {
	address, err1 := s.reveal(h.address)
	key, err2 := s.reveal(h.secret)
	code, problem := 0, ""
	if err1 != nil || err2 != nil {
		problem = errSecret.Error()
	} else {
		at := itoa(s.now().Unix())
		body, _ := json.Marshal(map[string]any{"changed": kind, "at": s.now().UTC().Format(time.RFC3339), "id": newID()})
		m := hmac.New(sha256.New, []byte(key))
		fmt.Fprintf(m, "%s.%s", at, body)
		r, err := http.NewRequest("POST", address, bytes.NewReader(body))
		if err == nil {
			r.Header.Set("Content-Type", "application/json")
			r.Header.Set("User-Agent", "FamilyApp/1.0")
			r.Header.Set("X-Family-Time", at)
			r.Header.Set("X-Family-Signature", "sha256="+hex.EncodeToString(m.Sum(nil)))
			var resp *http.Response
			client := *s.push.client
			client.Timeout = 10 * time.Second
			client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
			if resp, err = client.Do(r); err == nil {
				resp.Body.Close()
				if code = resp.StatusCode; code >= 300 {
					problem = fmt.Sprintf("It answered with code %d.", code)
				}
			}
		}
		if err != nil {
			problem = unreachable(err).Error()
		}
	}
	if problem == "" {
		_, err1 = s.db.Exec("UPDATE hooks SET at=?, code=?, problem='', fails=0 WHERE id=?", s.now().UnixMilli(), code, h.id)
	} else {
		_, err1 = s.db.Exec("UPDATE hooks SET at=?1, code=?2, problem=?3, fails=fails+1, live=CASE WHEN fails>=19 THEN 0 ELSE live END WHERE id=?4", s.now().UnixMilli(), code, problem, h.id)
	}
	if err1 != nil {
		log.Printf("calls to other programs: %v", err1)
	}
	return code, problem
}

func (s *server) handleHooks(w http.ResponseWriter, _ *http.Request, _ *person) error {
	rows, err := s.db.Query("SELECT id,host,kinds,live,at,code,problem,fails FROM hooks ORDER BY created_at")
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, host, kinds, problem string
		var live bool
		var at, code, fails int64
		if err := rows.Scan(&id, &host, &kinds, &live, &at, &code, &problem, &fails); err != nil {
			return err
		}
		out = append(out, map[string]any{"id": id, "host": host, "kinds": json.RawMessage(kinds), "on": live, "at": at, "code": code, "problem": problem, "fails": fails})
	}
	return reply(w, map[string]any{"hooks": out, "kinds": partNames()})
}

func (s *server) handleNewHook(w http.ResponseWriter, r *http.Request, _ *person) error {
	var in struct {
		Address string
		Kinds   []string
	}
	if err := readJSON(r, &in); err != nil {
		return err
	}
	in.Address = strings.TrimSpace(in.Address)
	u, err := url.Parse(in.Address)
	if err != nil || u.Host == "" || u.User != nil || u.Scheme != "https" && !(u.Scheme == "http" && allowLocal) {
		return bad("Enter a complete web address, starting with https://")
	}
	kinds := []string{}
	for _, k := range in.Kinds {
		if has(partNames(), k) {
			kinds = append(kinds, k)
		}
	}
	if err := s.fewerThan("hooks", 10, "There can be 10 addresses. Delete one first."); err != nil {
		return err
	}
	key := secret()
	if _, err := s.db.Exec("INSERT INTO hooks(id,address,host,secret,kinds,created_at) VALUES(?,?,?,?,?,?)", newID(), s.hide(in.Address), u.Host, s.hide(key), listText(kinds), s.now().UnixMilli()); err != nil {
		return err
	}
	return reply(w, map[string]string{"secret": key})
}

func (s *server) handleHook(w http.ResponseWriter, r *http.Request, _ *person) error {
	var in struct {
		On   *bool
		Test bool
	}
	if err := readJSON(r, &in); err != nil {
		return err
	}
	h := hook{id: r.PathValue("id")}
	if err := s.db.QueryRow("SELECT address,secret FROM hooks WHERE id=?", h.id).Scan(&h.address, &h.secret); err != nil {
		return errGone
	}
	if in.On != nil {
		if _, err := s.db.Exec("UPDATE hooks SET live=?, fails=0 WHERE id=?", *in.On, h.id); err != nil {
			return err
		}
	}
	if in.Test {
		if _, problem := s.callHook(h, "test"); problem != "" {
			return bad(problem)
		}
	}
	return reply(w, map[string]any{"ok": true})
}
