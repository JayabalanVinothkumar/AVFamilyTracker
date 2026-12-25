package main

import (
	"database/sql"
	"fmt"
	"log"
	"net/http"
	"sort"
	"time"
)

// All amounts are whole cents and always positive. The type of a booking says
// where the money goes: out, in, or moved between two of the family's accounts.

func checkMoney(_ *server, tx *sql.Tx, _, row map[string]any, _ *person) error {
	if num(row["amount"]) <= 0 {
		return bad("Enter an amount above zero.")
	}
	if row["type"] == "move" {
		row["category"] = ""
		if row["account"] == "" || row["to_account"] == "" || row["to_account"] == row["account"] {
			return bad("Choose two different accounts.")
		}
		return nil
	}
	row["to_account"] = ""
	if row["category"] != "" {
		var t string
		if err := tx.QueryRow("SELECT type FROM budget_categories WHERE id=?", row["category"]).Scan(&t); err != nil {
			return err
		}
		if t != row["type"] {
			return bad("That category is for the other direction.")
		}
	}
	return nil
}

func checkRegular(s *server, tx *sql.Tx, old, row map[string]any, me *person) error {
	if num(row["every"]) < 1 {
		row["every"] = int64(1)
	}
	if me != nil && (old == nil || old["next_date"] != row["next_date"]) {
		d, _ := time.Parse(dateForm, str(row["next_date"]))
		row["anchor_day"] = int64(d.Day())
		oldest, _ := time.Parse(dateForm, s.today())
		if d.Before(oldest.AddDate(-2, 0, 0)) {
			return bad("The next date is too far back.")
		}
	}
	return checkMoney(s, tx, old, row, me)
}

// removeAccount deletes the account with its transfers. Income and expenses
// stay in the budget, without an account.
func removeAccount(_ *server, tx *sql.Tx, row map[string]any, _ *person) error {
	for _, q := range []string{
		"DELETE FROM transactions WHERE type='move' AND (account=?1 OR to_account=?1)",
		"DELETE FROM regular_payments WHERE type='move' AND (account=?1 OR to_account=?1)",
		"UPDATE transactions SET account='' WHERE account=?1",
		"UPDATE regular_payments SET account='' WHERE account=?1",
	} {
		if _, err := tx.Exec(q, row["id"]); err != nil {
			return err
		}
	}
	return nil
}

func checkAccount(s *server, tx *sql.Tx, old, row map[string]any, _ *person) error {
	if row["opened"] == "" {
		row["opened"] = s.today()
	}
	if old != nil {
		return nil
	}
	var n int
	if err := tx.QueryRow("SELECT count(*) FROM accounts").Scan(&n); err != nil {
		return err
	}
	if n >= 20 {
		return bad("Twenty accounts are the most.")
	}
	return nil
}

func removeCategory(_ *server, tx *sql.Tx, row map[string]any, _ *person) error {
	for _, t := range []string{"transactions", "regular_payments"} {
		if _, err := tx.Exec("UPDATE "+t+" SET category='' WHERE category=?", row["id"]); err != nil {
			return err
		}
	}
	return nil
}

// bookRegular writes every regular payment that has become due.
func (s *server) bookRegular() error {
	today := s.today()
	booked := []map[string]any{}
	err := s.inTx(func(tx *sql.Tx) error {
		due, err := readRows(tx, collections["regular_payments"], "WHERE paused=0 AND next_date<=?", today)
		if err != nil {
			return err
		}
		for _, p := range due {
			next := str(p["next_date"])
			until := str(p["until"])
			for next <= today && (until == "" || next <= until) {
				b := map[string]any{"date": next, "regular": p["id"], "regular_date": next}
				for _, k := range []string{"type", "amount", "account", "to_account", "category", "title", "notes", "person"} {
					b[k] = p[k]
				}
				var had int
				if err := tx.QueryRow("SELECT count(*) FROM transactions WHERE regular=? AND regular_date=?", p["id"], next).Scan(&had); err != nil {
					return err
				}
				if had == 0 && !skipped(tx, p, next) {
					row, err := s.save(tx, collections["transactions"], "", b, nil)
					if err != nil {
						return err
					}
					booked = append(booked, row)
				}
				d, _ := time.Parse(dateForm, next)
				d, err := advance(d, str(p["repeat"]), int(num(p["every"])), int(num(p["anchor_day"])))
				if err != nil {
					return err
				}
				next = d.Format(dateForm)
			}
			change := map[string]any{"next_date": next}
			if until != "" && next > until {
				change["paused"] = true
			}
			if _, err := s.save(tx, collections["regular_payments"], str(p["id"]), change, nil); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	if len(booked) > 0 {
		s.changed("transactions", "regular_payments", "money")
		for _, b := range booked {
			moneyChanged(s, nil, b, nil)
		}
	}
	return nil
}

// skipped tells whether a date was taken out of the event behind a payment.
func skipped(tx querier, p map[string]any, day string) bool {
	if p["event"] == "" {
		return false
	}
	e, err := getRow(tx, collections["events"], str(p["event"]))
	if err != nil {
		return false
	}
	for _, k := range strs(e["skip"]) {
		if k == day {
			return true
		}
	}
	return false
}

func regularChanged(s *server, _, _ map[string]any, _ *person) {
	if err := s.bookRegular(); err != nil {
		log.Printf("regular payments: %v", err)
	}
}

var signs = map[string]string{"EUR": "€", "USD": "$", "GBP": "£", "CHF": "CHF ", "CAD": "CA$", "AUD": "A$", "JPY": "¥", "CNY": "CN¥", "INR": "₹", "BRL": "R$", "RUB": "₽", "ARS": "ARS "}

// money writes an amount in the family's currency. Yen are kept like all
// others in hundredths, but shown whole.
func (s *server) money(cents int64) string {
	currency := s.familySettings().Currency
	sign := ""
	if cents < 0 {
		sign, cents = "-", -cents
	}
	whole := fmt.Sprint(cents / 100)
	for i := len(whole) - 3; i > 0; i -= 3 {
		whole = whole[:i] + "," + whole[i:]
	}
	if currency == "JPY" {
		return sign + signs[currency] + whole
	}
	return fmt.Sprintf("%s%s%s.%02d", sign, signs[currency], whole, cents%100)
}

// moneyChanged warns the parents once a month per category and step, at 80 %
// of a limit and when it is passed.
func moneyChanged(s *server, _, row map[string]any, _ *person) {
	cat := str(row["category"])
	if row["type"] != "out" || cat == "" {
		return
	}
	month := str(row["date"])[:7]
	if month != s.today()[:7] {
		return
	}
	var name string
	var limit, spent int64
	err := s.db.QueryRow("SELECT name, month_limit, (SELECT coalesce(sum(amount),0) FROM transactions WHERE category=c.id AND type='out' AND date LIKE ?||'%') FROM budget_categories c WHERE id=?", month, cat).Scan(&name, &limit, &spent)
	if err != nil || limit <= 0 {
		return
	}
	switch {
	case spent > limit:
		s.notifyOnce("limit/over/"+cat+"/"+month, note{Title: said("{name}: over the limit", "name", name), Body: said("{a} spent of {b} this month.", "a", s.money(spent), "b", s.money(limit)), Open: "/#/budget"}, "money", s.parents())
	case spent*100 >= limit*80:
		s.notifyOnce("limit/near/"+cat+"/"+month, note{Title: said("{name}: close to the limit", "name", name), Body: said("{a} spent of {b} this month.", "a", s.money(spent), "b", s.money(limit)), Open: "/#/budget"}, "money", s.parents())
	}
}

type monthSum struct {
	Month string `json:"month"`
	In    int64  `json:"in"`
	Out   int64  `json:"out"`
}

func (s *server) handleMoney(w http.ResponseWriter, r *http.Request, _ *person) error {
	first, err := time.Parse("2006-01", r.URL.Query().Get("month"))
	if err != nil {
		return bad("Choose a month.")
	}
	months := make([]monthSum, 12)
	index := map[string]int{}
	for i := range months {
		months[i].Month = first.AddDate(0, i-11, 0).Format("2006-01")
		index[months[i].Month] = i
	}
	rows, err := s.db.Query("SELECT substr(date,1,7),type,sum(amount) FROM transactions WHERE type<>'move' AND date>=? AND date<=? GROUP BY 1,2", months[0].Month+"-01", months[11].Month+"-31")
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var m, t string
		var sum int64
		if err := rows.Scan(&m, &t, &sum); err != nil {
			return err
		}
		if t == "in" {
			months[index[m]].In = sum
		} else {
			months[index[m]].Out = sum
		}
	}
	byCategory := map[string]int64{}
	rows2, err := s.db.Query("SELECT type,category,sum(amount) FROM transactions WHERE type<>'move' AND date LIKE ?||'%' GROUP BY 1,2", months[11].Month)
	if err != nil {
		return err
	}
	defer rows2.Close()
	for rows2.Next() {
		var t, c string
		var sum int64
		if err := rows2.Scan(&t, &c, &sum); err != nil {
			return err
		}
		if c == "" {
			c = "none/" + t
		}
		byCategory[c] = sum
	}
	today, last := s.today(), first.AddDate(0, 1, -1).Format(dateForm)
	from := months[11].Month + "-01"
	at := last // a past or future month shows its last day, this one shows today
	if from <= today && today <= last {
		at = today
	}
	day := at
	if day > today {
		day = today // the rest is a forecast
	}
	balances, err := s.balances(day)
	if err != nil {
		return err
	}
	opening, err := s.balances(first.AddDate(0, 0, -1).Format(dateForm))
	if err != nil {
		return err
	}
	planned, toCome, err := s.planned(day, last)
	if err != nil {
		return err
	}
	total := sumOf(balances)
	inMonth := planned[:0:0]
	for _, p := range planned {
		if str(p["date"]) >= from {
			inMonth = append(inMonth, p)
		}
	}
	start := sumOf(opening)
	if from > today { // a month that has not begun starts with its own forecast
		_, before, err := s.planned(today, first.AddDate(0, 0, -1).Format(dateForm))
		if err != nil {
			return err
		}
		start = total + before
	}
	return reply(w, map[string]any{"months": months, "categories": byCategory, "balances": balances, "day": day, "total": total, "opening": start, "forecast": total + toCome, "planned": inMonth})
}

func sumOf(m map[string]int64) (n int64) {
	for _, v := range m {
		n += v
	}
	return n
}

// balances gives what each account holds at the end of a day. An account
// starts with the amount it had on its first day here; only later bookings
// change it. The empty name collects what was booked without an account.
func (s *server) balances(day string) (map[string]int64, error) {
	out := map[string]int64{}
	rows, err := s.db.Query(`SELECT a.id, a.opening
		+ coalesce((SELECT sum(CASE type WHEN 'in' THEN amount ELSE -amount END) FROM transactions WHERE account=a.id AND date<=?1 AND date>=a.opened),0)
		+ coalesce((SELECT sum(amount) FROM transactions WHERE to_account=a.id AND type='move' AND date<=?1 AND date>=a.opened),0) FROM accounts a
		UNION ALL SELECT '', coalesce(sum(CASE type WHEN 'in' THEN amount ELSE -amount END),0) FROM transactions WHERE account='' AND date<=?1`, day)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var sum int64
		if err := rows.Scan(&id, &sum); err != nil {
			return nil, err
		}
		if id != "" || sum != 0 {
			out[id] = sum
		}
	}
	return out, rows.Err()
}

// planned lists what is still to come after a day: bookings with a later date
// and the dates of regular payments. The number is what they change in all.
func (s *server) planned(after, until string) ([]map[string]any, int64, error) {
	list, err := readRows(s.db, collections["transactions"], "WHERE date>? AND date<=?", after, until)
	if err != nil {
		return nil, 0, err
	}
	regular, err := readRows(s.db, collections["regular_payments"], "WHERE paused=0 AND next_date<=?", until)
	if err != nil {
		return nil, 0, err
	}
	for _, p := range regular {
		next := str(p["next_date"])
		for i := 0; next <= until && (p["until"] == "" || next <= str(p["until"])) && i < 1000; i++ {
			if next > after && !skipped(s.db, p, next) {
				x := map[string]any{"date": next, "regular": p["id"]}
				for _, k := range []string{"type", "amount", "account", "to_account", "category", "title", "person"} {
					x[k] = p[k]
				}
				list = append(list, x)
			}
			d, err := advance(mustDay(next), str(p["repeat"]), int(num(p["every"])), int(num(p["anchor_day"])))
			if err != nil {
				return nil, 0, err
			}
			next = d.Format(dateForm)
		}
	}
	sort.SliceStable(list, func(i, j int) bool { return str(list[i]["date"]) < str(list[j]["date"]) })
	var sum int64
	for _, x := range list {
		switch x["type"] {
		case "in":
			sum += num(x["amount"])
		case "out":
			sum -= num(x["amount"])
		}
	}
	return list, sum, nil
}
