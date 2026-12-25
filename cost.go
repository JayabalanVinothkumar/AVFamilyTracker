package main

import (
	"database/sql"
	"errors"
	"log"
	"net/http"
	"regexp"
	"strings"
	"time"
)

// An event can cost something. The event and its booking stay linked: a new
// date, title or repeat in the calendar reaches the budget too. An event that
// happens once has a booking, one that repeats has a regular payment.

var repeats = map[string]string{"DAILY": "daily", "WEEKLY": "weekly", "MONTHLY": "monthly", "YEARLY": "yearly"}

// moneyRule turns an event's rule into the simpler one of regular payments.
func moneyRule(text, start string) (repeat string, every int, until string, err error) {
	r, err := parseRule(text)
	if err != nil || r == nil {
		return "", 0, "", err
	}
	day, _ := time.Parse(dateForm, start[:10])
	special := r.count > 0 || len(r.byMDay) > 0 || len(r.byMonth) > 0 || len(r.bySetPos) > 0
	if len(r.byDay) > 0 {
		special = special || r.freq != "WEEKLY" || len(r.byDay) > 1 || r.byDay[0].day != day.Weekday()
	}
	if special {
		return "", 0, "", bad("This repeat is too special for the budget. Add a regular payment there instead.")
	}
	if !r.until.IsZero() {
		until = r.until.Format(dateForm)
	}
	return repeats[r.freq], r.interval, until, nil
}

func (s *server) handleCost(w http.ResponseWriter, r *http.Request, me *person) error {
	var in struct {
		Amount            int64
		Account, Category string
		Off               bool // forget the link, keep the booking
	}
	if err := readJSON(r, &in); err != nil {
		return err
	}
	out := map[string]any{}
	err := s.inTx(func(tx *sql.Tx) error {
		event, err := getRow(tx, collections["events"], r.PathValue("id"))
		if err != nil {
			return err
		}
		if in.Off {
			return unlinkEvent(tx, str(event["id"]))
		}
		out, err = s.linkCost(tx, event, map[string]any{"type": "out", "amount": in.Amount, "account": in.Account, "category": in.Category}, me)
		return err
	})
	if err != nil {
		return err
	}
	s.changed("transactions", "regular_payments", "money")
	regularChanged(s, nil, nil, me)
	return reply(w, out)
}

func unlinkEvent(tx *sql.Tx, id string) error {
	for _, t := range []string{"transactions", "regular_payments"} {
		if _, err := tx.Exec("UPDATE "+t+" SET event='' WHERE event=?", id); err != nil {
			return err
		}
	}
	return nil
}

// linkCost writes the booking or regular payment that belongs to an event.
// money holds what is new, or nil when only the event changed.
func (s *server) linkCost(tx *sql.Tx, event, money map[string]any, me *person) (map[string]any, error) {
	id := str(event["id"])
	single, regular := collections["transactions"], collections["regular_payments"]
	one := func(c *collection, where string) (map[string]any, error) {
		l, err := readRows(tx, c, where, id)
		if err != nil || len(l) == 0 {
			return nil, err
		}
		return l[0], nil
	}
	hadOne, err := one(single, "WHERE event=? AND regular=''")
	if err != nil {
		return nil, err
	}
	hadMany, err := one(regular, "WHERE event=?")
	if err != nil {
		return nil, err
	}
	if money == nil && hadOne == nil && hadMany == nil {
		return nil, nil
	}
	put := map[string]any{"title": event["title"], "event": id}
	from := hadOne
	if from == nil {
		from = hadMany
	}
	for _, k := range []string{"type", "amount", "account", "category", "notes", "person"} {
		if from != nil {
			put[k] = from[k]
		}
	}
	for k, v := range money {
		put[k] = v
	}
	day := str(event["starts"])[:10]
	if str(event["rule"]) == "" {
		if hadMany != nil {
			if _, err := tx.Exec("DELETE FROM regular_payments WHERE id=?", hadMany["id"]); err != nil {
				return nil, err
			}
		}
		put["date"] = day
		return s.save(tx, single, idOf(hadOne), put, nil)
	}
	repeat, every, until, err := moneyRule(str(event["rule"]), day)
	if err != nil {
		if money == nil { // the event became too special: both go on by themselves
			return nil, unlinkEvent(tx, id)
		}
		return nil, err
	}
	if hadOne != nil {
		if _, err := tx.Exec("DELETE FROM transactions WHERE id=?", hadOne["id"]); err != nil {
			return nil, err
		}
	}
	d, _ := time.Parse(dateForm, day)
	put["repeat"], put["every"], put["until"], put["anchor_day"] = repeat, int64(every), until, int64(d.Day())
	// Dates that were booked already stay. The next one is the first from today
	// on, or for a new link the event's very first date.
	next := d
	if hadMany != nil {
		if hadMany["anchor_day"] == put["anchor_day"] && hadMany["repeat"] == repeat && hadMany["every"] == put["every"] && d.Before(mustDay(str(hadMany["next_date"]))) {
			next = mustDay(str(hadMany["next_date"]))
		} else {
			for next.Format(dateForm) < s.today() {
				if next, err = advance(next, repeat, every, d.Day()); err != nil {
					return nil, err
				}
			}
		}
	}
	put["next_date"] = next.Format(dateForm)
	return s.save(tx, regular, idOf(hadMany), put, nil)
}

func mustDay(v string) time.Time { d, _ := time.Parse(dateForm, v); return d }

func idOf(row map[string]any) string {
	if row == nil {
		return ""
	}
	return str(row["id"])
}

// syncCost runs after an event was changed.
func (s *server) syncCost(event map[string]any) {
	var made map[string]any
	err := s.inTx(func(tx *sql.Tx) error {
		var err error
		made, err = s.linkCost(tx, event, nil, nil)
		return err
	})
	if err != nil {
		log.Printf("cost of an event: %v", err)
	}
	if made != nil {
		s.changed("transactions", "regular_payments", "money")
	}
}

// handleMoneyEvent puts a booking or a regular payment into the calendar as a
// whole-day event, linked in the same way.
func (s *server) handleMoneyEvent(w http.ResponseWriter, r *http.Request, me *person) error {
	kind := r.PathValue("kind")
	if kind != "transactions" && kind != "regular_payments" {
		return errGone
	}
	var event map[string]any
	err := s.inTx(func(tx *sql.Tx) error {
		row, err := getRow(tx, collections[kind], r.PathValue("id"))
		if err != nil {
			return err
		}
		if e := str(row["event"]); e != "" {
			if event, err = getRow(tx, collections["events"], e); err == nil {
				return nil // is there already
			}
		}
		day, rule := str(row["date"]), ""
		if kind == "regular_payments" {
			day = str(row["next_date"])
			rule = "FREQ=" + strings.ToUpper(str(row["repeat"]))
			if n := num(row["every"]); n > 1 {
				rule += ";INTERVAL=" + itoa(n)
			}
			if u := str(row["until"]); u != "" {
				rule += ";UNTIL=" + strings.ReplaceAll(u, "-", "")
			}
		}
		title := str(row["title"])
		if title == "" {
			title = s.money(num(row["amount"]))
		}
		if event, err = s.save(tx, collections["events"], "", map[string]any{"title": title, "starts": day, "ends": day, "all_day": true, "rule": rule}, me); err != nil {
			return err
		}
		_, err = tx.Exec("UPDATE "+kind+" SET event=? WHERE id=?", event["id"], row["id"])
		return err
	})
	if err != nil {
		return err
	}
	s.changed("events", "calendar", kind)
	return reply(w, event)
}

// ---- Kakeibo ----

var monthForm = regexp.MustCompile(`^\d{4}-(0[1-9]|1[0-2])$`)

func checkKakeibo(_ *server, tx *sql.Tx, _, row map[string]any, _ *person) error {
	if !monthForm.MatchString(str(row["month"])) {
		return bad("Choose a month.")
	}
	var id string
	err := tx.QueryRow("SELECT id FROM kakeibo WHERE month=? AND id<>?", row["month"], row["id"]).Scan(&id)
	if err == nil {
		return bad("This month was filled in on another device. Open it again.")
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	return nil
}
