package main

import (
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	_ "modernc.org/sqlite"
)

// ---- What the family keeps ----
//
// Each collection below becomes one table and one address, /api/c/<name>.
// Adding a field here is all it takes: the column is created on the next start.

type kind int

const (
	kText   kind = iota // one line
	kLong               // several lines
	kInt                // whole number
	kMoney              // cents, never a rounded decimal
	kBool               //
	kDate               // 2026-12-25
	kClock              // 18:30
	kStamp              // date, with or without a time
	kPeople             // list of person ids
	kInts               // list of whole numbers
	kStrs               // list of short texts
	kParts              // ingredients: [{amount, unit, name}]
	kRef                // id in another collection
	kPick               // one of a few words
	kColor              // #rrggbb
	kLink               // web address
	kEmail              //
)

type field struct {
	name  string
	kind  kind
	need  bool
	picks string // space separated for kPick (the first is the default), collection for kRef
	inner bool   // set by the server, never by a phone
}

type collection struct {
	name        string
	fields      []field
	parentsOnly bool // only parents may change it
	order       string
	check       func(s *server, tx *sql.Tx, old, row map[string]any, me *person) error
	after       func(s *server, old, row map[string]any, me *person)
	remove      func(s *server, tx *sql.Tx, row map[string]any, me *person) error
	touches     []string // other collections that a change can alter
}

var collections = map[string]*collection{}

func define(c *collection) { collections[c.name] = c }

func init() {
	define(&collection{name: "people", parentsOnly: true, order: "created_at", check: checkPerson, remove: removePerson,
		touches: []string{"calendar"},
		fields: []field{{name: "name", kind: kText, need: true}, {name: "color", kind: kColor}, {name: "role", kind: kPick, picks: "child parent"},
			{name: "picture", kind: kRef, picks: "pictures"}, {name: "birthday", kind: kDate}, {name: "health", kind: kLong}, {name: "blood", kind: kText}, {name: "allergies", kind: kLong}, {name: "medicine", kind: kLong}}})
	define(&collection{name: "contacts", parentsOnly: true, order: "emergency DESC, name COLLATE NOCASE",
		fields: []field{{name: "name", kind: kText, need: true}, {name: "about", kind: kText}, {name: "phone", kind: kText}, {name: "email", kind: kText}, {name: "address", kind: kLong}, {name: "notes", kind: kLong}, {name: "emergency", kind: kBool}, {name: "people", kind: kPeople}}})
	define(&collection{name: "events", order: "starts", check: checkEvent, after: eventChanged, remove: removeEvent, touches: []string{"calendar"},
		fields: []field{{name: "title", kind: kText, need: true}, {name: "starts", kind: kStamp, need: true}, {name: "ends", kind: kStamp, need: true}, {name: "all_day", kind: kBool}, {name: "zone", kind: kText},
			{name: "place", kind: kText}, {name: "notes", kind: kLong}, {name: "people", kind: kPeople}, {name: "color", kind: kColor}, {name: "rule", kind: kText}, {name: "skip", kind: kStrs}, {name: "reminders", kind: kInts},
			{name: "series", kind: kText}, {name: "series_date", kind: kText}, {name: "file_uid", kind: kText, inner: true}}})
	define(&collection{name: "outside_calendars", parentsOnly: true, order: "name", remove: removeOutside, after: outsideChanged, touches: []string{"calendar"},
		fields: []field{{name: "name", kind: kText, need: true}, {name: "url", kind: kLink, need: true}, {name: "color", kind: kColor}, {name: "hidden", kind: kBool}, {name: "checked_at", kind: kInt, inner: true}, {name: "problem", kind: kText, inner: true}}})
	define(&collection{name: "tasks", order: "created_at", check: checkTask, after: taskChanged,
		fields: []field{{name: "title", kind: kText, need: true}, {name: "notes", kind: kLong}, {name: "due", kind: kDate}, {name: "due_time", kind: kClock}, {name: "priority", kind: kPick, picks: "normal high low"},
			{name: "people", kind: kPeople}, {name: "repeat", kind: kPick, picks: "none daily weekly monthly yearly"}, {name: "every", kind: kInt}, {name: "remind", kind: kBool},
			{name: "done", kind: kBool}, {name: "done_at", kind: kInt, inner: true}, {name: "done_by", kind: kText, inner: true}, {name: "next_id", kind: kText, inner: true}, {name: "anchor_day", kind: kInt, inner: true}}})
	define(&collection{name: "shopping_lists", order: "created_at", remove: removeList, touches: []string{"shopping_items"},
		fields: []field{{name: "name", kind: kText, need: true}, {name: "saved", kind: kBool}}})
	define(&collection{name: "shopping_items", order: "created_at",
		fields: []field{{name: "list", kind: kRef, picks: "shopping_lists", need: true}, {name: "name", kind: kText, need: true}, {name: "amount", kind: kText}, {name: "aisle", kind: kText}, {name: "price", kind: kMoney}, {name: "notes", kind: kText}, {name: "done", kind: kBool}}})
	define(&collection{name: "accounts", parentsOnly: true, order: "created_at", remove: removeAccount, touches: []string{"money"},
		fields: []field{{name: "name", kind: kText, need: true}, {name: "opening", kind: kMoney}, {name: "closed", kind: kBool}}})
	define(&collection{name: "budget_categories", parentsOnly: true, order: "name COLLATE NOCASE", remove: removeCategory, touches: []string{"money", "transactions", "regular_payments"},
		fields: []field{{name: "name", kind: kText, need: true}, {name: "type", kind: kPick, picks: "out in"}, {name: "month_limit", kind: kMoney}}})
	money := []field{{name: "type", kind: kPick, picks: "out in move"}, {name: "amount", kind: kMoney, need: true}, {name: "account", kind: kRef, picks: "accounts", need: true}, {name: "to_account", kind: kRef, picks: "accounts"},
		{name: "category", kind: kRef, picks: "budget_categories"}, {name: "title", kind: kText}, {name: "notes", kind: kLong}, {name: "person", kind: kRef, picks: "people"}}
	define(&collection{name: "transactions", parentsOnly: true, order: "date DESC, created_at DESC", check: checkMoney, after: moneyChanged, touches: []string{"money"},
		fields: append([]field{{name: "date", kind: kDate, need: true}, {name: "regular", kind: kText, inner: true}, {name: "regular_date", kind: kText, inner: true}}, money...)})
	define(&collection{name: "regular_payments", parentsOnly: true, order: "next_date", check: checkRegular, after: regularChanged, touches: []string{"money"},
		fields: append([]field{{name: "next_date", kind: kDate, need: true}, {name: "repeat", kind: kPick, picks: "monthly weekly yearly"}, {name: "every", kind: kInt}, {name: "until", kind: kDate}, {name: "paused", kind: kBool}, {name: "anchor_day", kind: kInt, inner: true}}, money...)})
	define(&collection{name: "recipes", order: "title COLLATE NOCASE", remove: removeRecipe, touches: []string{"meals"},
		fields: []field{{name: "title", kind: kText, need: true}, {name: "picture", kind: kRef, picks: "pictures"}, {name: "serves", kind: kInt}, {name: "prep", kind: kInt}, {name: "cook", kind: kInt}, {name: "ingredients", kind: kParts}, {name: "steps", kind: kLong}, {name: "notes", kind: kLong}, {name: "link", kind: kLink}, {name: "tags", kind: kStrs}, {name: "favourite", kind: kBool}}})
	define(&collection{name: "meals", order: "date, created_at",
		fields: []field{{name: "date", kind: kDate, need: true}, {name: "slot", kind: kPick, picks: "dinner breakfast lunch snack"}, {name: "title", kind: kText, need: true}, {name: "recipe", kind: kRef, picks: "recipes"}, {name: "serves", kind: kInt}, {name: "notes", kind: kText}}})
	define(&collection{name: "pantry", order: "name COLLATE NOCASE",
		fields: []field{{name: "name", kind: kText, need: true}, {name: "amount", kind: kText}, {name: "place", kind: kPick, picks: "cupboard fridge freezer other"}, {name: "use_by", kind: kDate}, {name: "notes", kind: kText}}})
	define(&collection{name: "week_plan", order: "weekday, starts", check: checkWeekPlan,
		fields: []field{{name: "person", kind: kRef, picks: "people", need: true}, {name: "type", kind: kPick, picks: "school work other"}, {name: "title", kind: kText, need: true}, {name: "weekday", kind: kInt}, {name: "starts", kind: kClock, need: true}, {name: "ends", kind: kClock, need: true}, {name: "place", kind: kText}}})
	define(&collection{name: "notes", order: "pinned DESC, updated_at DESC",
		fields: []field{{name: "title", kind: kText}, {name: "body", kind: kLong}, {name: "pinned", kind: kBool}}})
}

// innerTables hold what is not edited through a form.
const innerTables = `
CREATE TABLE IF NOT EXISTS settings(name TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS logins(person TEXT PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE, email TEXT NOT NULL UNIQUE COLLATE NOCASE, hash TEXT NOT NULL, wants TEXT NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, person TEXT NOT NULL REFERENCES logins(person) ON DELETE CASCADE, device TEXT NOT NULL, created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS invites(token TEXT PRIMARY KEY, person TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS phones(endpoint TEXT PRIMARY KEY, person TEXT NOT NULL REFERENCES logins(person) ON DELETE CASCADE, session TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, app TEXT NOT NULL DEFAULT 'family');
CREATE TABLE IF NOT EXISTS sent(what TEXT PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pictures(id TEXT PRIMARY KEY, type TEXT NOT NULL, data BLOB NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS outside_events(id TEXT PRIMARY KEY, calendar TEXT NOT NULL, title TEXT NOT NULL, place TEXT NOT NULL, notes TEXT NOT NULL, starts TEXT NOT NULL, ends TEXT NOT NULL, all_day INTEGER NOT NULL, zone TEXT NOT NULL, rule TEXT NOT NULL, skip TEXT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS one_booking ON transactions(regular, regular_date) WHERE regular<>'';
CREATE UNIQUE INDEX IF NOT EXISTS one_import ON events(file_uid) WHERE file_uid<>'';
CREATE INDEX IF NOT EXISTS by_date ON transactions(date);
CREATE INDEX IF NOT EXISTS by_calendar ON outside_events(calendar);
`

func (f field) column() string {
	switch f.kind {
	case kInt, kMoney, kBool:
		return fmt.Sprintf("%q INTEGER NOT NULL DEFAULT 0", f.name)
	}
	def := ""
	if f.kind == kPick {
		def, _, _ = strings.Cut(f.picks, " ")
	}
	return fmt.Sprintf("%q TEXT NOT NULL DEFAULT '%s'", f.name, def)
}

func openStore(path string) (*sql.DB, error) {
	q := url.Values{}
	for _, p := range []string{"busy_timeout(8000)", "journal_mode(WAL)", "synchronous(NORMAL)", "foreign_keys(1)", "cache_size(-2000)"} {
		q.Add("_pragma", p)
	}
	q.Set("_txlock", "immediate")
	db, err := sql.Open("sqlite", "file:"+path+"?"+q.Encode())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(4)
	for name, c := range collections {
		cols := []string{"id TEXT PRIMARY KEY", "created_at INTEGER NOT NULL", "updated_at INTEGER NOT NULL", "created_by TEXT NOT NULL DEFAULT ''"}
		for _, f := range c.fields {
			cols = append(cols, f.column())
		}
		if _, err := db.Exec(fmt.Sprintf("CREATE TABLE IF NOT EXISTS %s(%s)", name, strings.Join(cols, ", "))); err != nil {
			return nil, err
		}
		have := map[string]bool{}
		rows, err := db.Query("SELECT name FROM pragma_table_info(?)", name)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var n string
			if err := rows.Scan(&n); err != nil {
				return nil, err
			}
			have[n] = true
		}
		rows.Close()
		for _, f := range c.fields {
			if !have[f.name] {
				if _, err := db.Exec(fmt.Sprintf("ALTER TABLE %s ADD COLUMN %s", name, f.column())); err != nil {
					return nil, err
				}
			}
		}
	}
	_, err = db.Exec(innerTables)
	return db, err
}

func (s *server) inTx(fn func(*sql.Tx) error) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit()
}

type querier interface {
	Query(string, ...any) (*sql.Rows, error)
	QueryRow(string, ...any) *sql.Row
}

func newID() string {
	b := make([]byte, 12)
	rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func str(v any) string { t, _ := v.(string); return t }
func num(v any) int64  { n, _ := v.(int64); return n }

func readRows(q querier, c *collection, where string, args ...any) ([]map[string]any, error) {
	names := make([]string, len(c.fields))
	for i, f := range c.fields {
		names[i] = fmt.Sprintf("%q", f.name)
	}
	rows, err := q.Query(fmt.Sprintf("SELECT id,created_at,updated_at,created_by,%s FROM %s %s ORDER BY %s", strings.Join(names, ","), c.name, where, c.order), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		cells := make([]any, len(c.fields)+4)
		into := make([]any, len(cells))
		for i := range cells {
			into[i] = &cells[i]
		}
		if err := rows.Scan(into...); err != nil {
			return nil, err
		}
		row := map[string]any{"id": cells[0], "created_at": cells[1], "updated_at": cells[2], "created_by": cells[3]}
		for i, f := range c.fields {
			v := cells[i+4]
			switch f.kind {
			case kBool:
				v = v == int64(1)
			case kPeople, kInts, kStrs, kParts:
				list := []any{}
				_ = json.Unmarshal([]byte(str(v)), &list)
				v = list
			}
			row[f.name] = v
		}
		out = append(out, row)
	}
	return out, rows.Err()
}

func getRow(q querier, c *collection, id string) (map[string]any, error) {
	rows, err := readRows(q, c, "WHERE id=?", id)
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, errGone
	}
	return rows[0], nil
}

var (
	idForm    = regexp.MustCompile(`^[A-Za-z0-9_-]{8,40}$`)
	colorForm = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)
	clockForm = regexp.MustCompile(`^([01][0-9]|2[0-3]):[0-5][0-9]$`)
)

const maxMoney = 100_000_000_000 // one thousand million euros, in cents

func wholeNumber(v any) (int64, bool) {
	switch n := v.(type) {
	case float64:
		if n != math.Trunc(n) || math.Abs(n) > 1e15 {
			return 0, false
		}
		return int64(n), true
	case int64:
		return n, true
	case int:
		return int64(n), true
	}
	return 0, false
}

// clean turns a value from outside into one that may be stored.
func (f field) clean(tx *sql.Tx, v any) (any, error) {
	wrong := bad("Check the field “" + strings.ReplaceAll(f.name, "_", " ") + "”.")
	switch f.kind {
	case kInt, kMoney:
		if v == nil {
			return int64(0), nil
		}
		n, ok := wholeNumber(v)
		if !ok || n > maxMoney || n < -maxMoney {
			return nil, wrong
		}
		return n, nil
	case kBool:
		if v == nil {
			return false, nil
		}
		b, ok := v.(bool)
		if !ok {
			return nil, wrong
		}
		return b, nil
	case kPeople, kStrs, kInts, kParts:
		if v == nil {
			return []any{}, nil
		}
		list, ok := v.([]any)
		if !ok || len(list) > 1000 {
			return nil, wrong
		}
		out := make([]any, 0, len(list))
		for _, x := range list {
			switch f.kind {
			case kInts:
				n, ok := wholeNumber(x)
				if !ok || n > 100000 || n < -100000 {
					return nil, wrong
				}
				x = n
			case kParts:
				m, ok := x.(map[string]any)
				if !ok {
					return nil, wrong
				}
				name, unit := strings.TrimSpace(str(m["name"])), strings.TrimSpace(str(m["unit"]))
				if name == "" || len(name) > 300 || len(unit) > 60 {
					return nil, wrong
				}
				p := map[string]any{"name": name, "unit": unit}
				if a, ok := m["amount"].(float64); ok && a > 0 && a < 1e7 {
					p["amount"] = a
				}
				x = p
			default:
				t, ok := x.(string)
				if !ok || len(t) > 200 {
					return nil, wrong
				}
				if f.kind == kPeople && !idForm.MatchString(t) {
					return nil, wrong
				}
			}
			out = append(out, x)
		}
		return out, nil
	}
	t, ok := v.(string)
	if v != nil && !ok {
		return nil, wrong
	}
	if f.kind != kLong {
		t = strings.TrimSpace(t)
	}
	limit := 500
	if f.kind == kLong {
		limit = 20000
	} else if f.kind == kLink {
		limit = 2000
	}
	if utf8.RuneCountInString(t) > limit {
		return nil, bad("That text is too long.")
	}
	if t == "" && f.kind != kPick {
		return "", nil
	}
	valid := true
	switch f.kind {
	case kDate:
		_, err := time.Parse(dateForm, t)
		valid = err == nil
	case kStamp:
		_, err := time.Parse(stampForm, t)
		_, err2 := time.Parse(dateForm, t)
		valid = err == nil || err2 == nil
	case kClock:
		valid = clockForm.MatchString(t)
	case kColor:
		valid = colorForm.MatchString(t)
	case kLink:
		if strings.HasPrefix(t, "webcal://") {
			t = "https://" + t[9:]
		}
		u, err := url.Parse(t)
		if err != nil || u.Host == "" || u.Scheme != "https" && u.Scheme != "http" {
			return nil, bad("A web address starts with https://")
		}
	case kPick:
		list := strings.Fields(f.picks)
		if t == "" {
			t = list[0]
		}
		valid = false
		for _, p := range list {
			valid = valid || p == t
		}
	case kRef:
		var n int
		if err := tx.QueryRow("SELECT count(*) FROM "+f.picks+" WHERE id=?", t).Scan(&n); err != nil {
			return nil, err
		}
		if n == 0 {
			return nil, bad("Something this belongs to was deleted in the meantime.")
		}
	}
	if !valid {
		return nil, wrong
	}
	return t, nil
}

func (s *server) save(tx *sql.Tx, c *collection, id string, changes map[string]any, me *person) (map[string]any, error) {
	_, row, err := s.saveBoth(tx, c, id, changes, me)
	return row, err
}

// saveBoth creates (id empty) or changes a row and returns it before and after.
func (s *server) saveBoth(tx *sql.Tx, c *collection, id string, changes map[string]any, me *person) (old, row map[string]any, err error) {
	now := s.now().UnixMilli()
	if id != "" {
		if old, err = getRow(tx, c, id); err != nil {
			return nil, nil, err
		}
		row = map[string]any{}
		for k, v := range old {
			row[k] = v
		}
	} else {
		id = str(changes["id"])
		if id == "" {
			id = newID()
		} else if !idForm.MatchString(id) {
			return nil, nil, bad("Unusable id.")
		}
		row = map[string]any{"id": id, "created_at": now, "created_by": ""}
		if me != nil {
			row["created_by"] = me.ID
		}
	}
	row["updated_at"] = now
	for _, f := range c.fields {
		v, given := changes[f.name]
		if given && f.inner && me != nil {
			given = false // only the server itself, which passes no person, sets these
		}
		if given || old == nil {
			if row[f.name], err = f.clean(tx, v); err != nil {
				return nil, nil, err
			}
		}
		if f.need && row[f.name] == "" {
			return nil, nil, bad("Fill in “" + strings.ReplaceAll(f.name, "_", " ") + "”.")
		}
	}
	if c.check != nil {
		if err = c.check(s, tx, old, row, me); err != nil {
			return nil, nil, err
		}
	}
	names := []string{"id", "created_at", "updated_at", "created_by"}
	args := []any{row["id"], row["created_at"], row["updated_at"], row["created_by"]}
	for _, f := range c.fields {
		names = append(names, fmt.Sprintf("%q", f.name))
		v := row[f.name]
		if list, ok := v.([]any); ok {
			b, _ := json.Marshal(list)
			v = string(b)
		}
		args = append(args, v)
	}
	sets := make([]string, 0, len(names))
	for _, n := range names[1:] {
		sets = append(sets, n+"=excluded."+n)
	}
	_, err = tx.Exec(fmt.Sprintf("INSERT INTO %s(%s) VALUES(?%s) ON CONFLICT(id) DO UPDATE SET %s", c.name, strings.Join(names, ","), strings.Repeat(",?", len(names)-1), strings.Join(sets, ",")), args...)
	return old, row, err
}

// ---- Addresses for all collections ----

func (s *server) pick(r *http.Request, me *person, change bool) (*collection, error) {
	c := collections[r.PathValue("name")]
	if c == nil {
		return nil, errGone
	}
	if change && c.parentsOnly && !me.parent() {
		return nil, errParents
	}
	return c, nil
}

func (s *server) handleList(w http.ResponseWriter, r *http.Request, me *person) error {
	c, err := s.pick(r, me, false)
	if err != nil {
		return err
	}
	where, args := "", []any{}
	if c.name == "transactions" {
		from, to := r.URL.Query().Get("from"), r.URL.Query().Get("to")
		if from != "" || to != "" {
			where, args = "WHERE date>=? AND date<=?", []any{from, to}
		}
	}
	rows, err := readRows(s.db, c, where, args...)
	if err != nil {
		return err
	}
	if c.name == "people" {
		if err := s.addLogins(rows); err != nil {
			return err
		}
	}
	return reply(w, rows)
}

func (s *server) handleCreate(w http.ResponseWriter, r *http.Request, me *person) error {
	c, err := s.pick(r, me, true)
	if err != nil {
		return err
	}
	var in map[string]any
	if err := readJSON(r, &in); err != nil {
		return err
	}
	var row map[string]any
	again := false
	err = s.inTx(func(tx *sql.Tx) error {
		// A phone with a bad connection may send the same new item twice.
		if id := str(in["id"]); id != "" {
			if had, err := getRow(tx, c, id); err == nil {
				row, again = had, true
				return nil
			} else if !errors.Is(err, errGone) {
				return err
			}
		}
		row, err = s.save(tx, c, "", in, me)
		return err
	})
	if err != nil {
		return err
	}
	if !again {
		s.finish(c, nil, row, me)
	}
	return reply(w, row)
}

func (s *server) handleChange(w http.ResponseWriter, r *http.Request, me *person) error {
	c, err := s.pick(r, me, true)
	if err != nil {
		return err
	}
	var in, old, row map[string]any
	if err := readJSON(r, &in); err != nil {
		return err
	}
	err = s.inTx(func(tx *sql.Tx) error {
		old, row, err = s.saveBoth(tx, c, r.PathValue("id"), in, me)
		return err
	})
	if err != nil {
		return err
	}
	s.finish(c, old, row, me)
	return reply(w, row)
}

func (s *server) finish(c *collection, old, row map[string]any, me *person) {
	s.changed(append([]string{c.name}, c.touches...)...)
	if c.after != nil {
		c.after(s, old, row, me)
	}
}

func (s *server) handleRemove(w http.ResponseWriter, r *http.Request, me *person) error {
	c, err := s.pick(r, me, true)
	if err != nil {
		return err
	}
	id := r.PathValue("id")
	err = s.inTx(func(tx *sql.Tx) error {
		row, err := getRow(tx, c, id)
		if errors.Is(err, errGone) {
			return nil // already gone is what was asked for
		} else if err != nil {
			return err
		}
		if c.remove != nil {
			if err := c.remove(s, tx, row, me); err != nil {
				return err
			}
		}
		_, err = tx.Exec("DELETE FROM "+c.name+" WHERE id=?", id)
		return err
	})
	if err != nil {
		return err
	}
	s.changed(append([]string{c.name}, c.touches...)...)
	return reply(w, map[string]any{"ok": true})
}

// ---- Rules of single collections ----

func removeEvent(_ *server, tx *sql.Tx, row map[string]any, _ *person) error {
	if row["rule"] == "" {
		return nil
	}
	_, err := tx.Exec("DELETE FROM events WHERE series=?", row["id"]) // dates changed on their own
	return err
}

func removeList(_ *server, tx *sql.Tx, row map[string]any, _ *person) error {
	_, err := tx.Exec("DELETE FROM shopping_items WHERE list=?", row["id"])
	return err
}

func removeRecipe(_ *server, tx *sql.Tx, row map[string]any, _ *person) error {
	_, err := tx.Exec("UPDATE meals SET recipe='' WHERE recipe=?", row["id"]) // the meal keeps its name
	return err
}

func removeOutside(_ *server, tx *sql.Tx, row map[string]any, _ *person) error {
	_, err := tx.Exec("DELETE FROM outside_events WHERE calendar=?", row["id"])
	return err
}

func checkWeekPlan(_ *server, _ *sql.Tx, _, row map[string]any, _ *person) error {
	if d := num(row["weekday"]); d < 1 || d > 7 {
		return bad("Choose a day of the week.")
	}
	if str(row["ends"]) <= str(row["starts"]) {
		return bad("The end is before the start.")
	}
	return nil
}

// checkTask also moves a repeating task on: ticking it off creates the next
// one, and taking the tick back removes that again if nobody touched it.
func checkTask(s *server, tx *sql.Tx, old, row map[string]any, me *person) error {
	if num(row["every"]) < 1 {
		row["every"] = int64(1)
	}
	if row["repeat"] != "none" && row["due"] == "" {
		return bad("A repeating task needs a due date.")
	}
	if row["due"] == "" {
		row["due_time"] = ""
	} else if old == nil && num(row["anchor_day"]) == 0 || old != nil && old["due"] != row["due"] {
		d, _ := time.Parse(dateForm, str(row["due"]))
		row["anchor_day"] = int64(d.Day())
	}
	was := old != nil && old["done"] == true
	is := row["done"] == true
	if was == is {
		return nil
	}
	if !is {
		row["done_at"], row["done_by"] = int64(0), ""
		if next := str(row["next_id"]); next != "" {
			if _, err := tx.Exec("DELETE FROM tasks WHERE id=? AND done=0 AND updated_at=created_at", next); err != nil {
				return err
			}
			row["next_id"] = ""
		}
		return nil
	}
	row["done_at"] = s.now().UnixMilli()
	if me != nil {
		row["done_by"] = me.ID
	}
	if row["repeat"] == "none" {
		return nil
	}
	today, _ := time.Parse(dateForm, s.today())
	due, _ := time.Parse(dateForm, str(row["due"]))
	for {
		var err error
		if due, err = advance(due, str(row["repeat"]), int(num(row["every"])), int(num(row["anchor_day"]))); err != nil {
			return err
		}
		if !due.Before(today) {
			break // skip dates that were missed long ago
		}
	}
	next := map[string]any{"due": due.Format(dateForm)}
	for _, k := range []string{"title", "notes", "due_time", "priority", "people", "repeat", "every", "remind", "anchor_day"} {
		next[k] = row[k]
	}
	made, err := s.save(tx, collections["tasks"], "", next, nil)
	if err != nil {
		return err
	}
	row["next_id"] = made["id"]
	return nil
}

func checkPerson(s *server, tx *sql.Tx, old, row map[string]any, _ *person) error {
	if old != nil && old["role"] == "parent" && row["role"] != "parent" {
		return s.keepOneParent(tx, str(row["id"]))
	}
	return nil
}

func (s *server) keepOneParent(tx *sql.Tx, except string) error {
	var n int
	if err := tx.QueryRow("SELECT count(*) FROM people p JOIN logins l ON l.person=p.id WHERE p.role='parent' AND p.id<>?", except).Scan(&n); err != nil {
		return err
	}
	if n == 0 {
		return bad("At least one parent who can sign in has to stay.")
	}
	return nil
}

func removePerson(s *server, tx *sql.Tx, row map[string]any, me *person) error {
	if me != nil && row["id"] == me.ID {
		return bad("You can't remove yourself. Ask the other parent.")
	}
	if err := s.keepOneParent(tx, str(row["id"])); err != nil {
		return err
	}
	for _, q := range []string{"DELETE FROM logins WHERE person=?", "DELETE FROM week_plan WHERE person=?", "UPDATE transactions SET person='' WHERE person=?", "UPDATE regular_payments SET person='' WHERE person=?"} {
		if _, err := tx.Exec(q, row["id"]); err != nil {
			return err
		}
	}
	// Take the person out of every list of people as well.
	for _, t := range []string{"events", "tasks", "contacts"} {
		if _, err := tx.Exec("UPDATE "+t+" SET people=(SELECT json_group_array(value) FROM json_each("+t+".people) WHERE value<>?1) WHERE people LIKE '%'||?1||'%'", row["id"]); err != nil {
			return err
		}
	}
	return nil
}
