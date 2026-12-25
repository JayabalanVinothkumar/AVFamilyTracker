package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

func itoa(n int64) string { return strconv.FormatInt(n, 10) }

// ---- Settings of the family ----

type familySettings struct {
	Currency string   `json:"currency"`
	Zone     string   `json:"zone"`
	Hidden   []string `json:"hidden"` // parts nobody wants to see; their data stays
	Point    int64    `json:"point"`  // cents for one point
	Started  bool     `json:"started"`
}

var currencies = "EUR USD GBP CHF CAD AUD JPY CNY INR BRL RUB ARS"

func (s *server) familySettings() familySettings {
	f := familySettings{Currency: "EUR", Hidden: []string{}, Point: 10}
	_ = json.Unmarshal([]byte(s.setting("family")), &f)
	return f
}

func (s *server) handleFamily(w http.ResponseWriter, r *http.Request, _ *person) error {
	var in struct {
		Name     *string
		Currency *string
		Zone     *string
		Hidden   *[]string
		Point    *int64
		Started  *bool
	}
	if err := readJSON(r, &in); err != nil {
		return err
	}
	f := s.familySettings()
	if in.Name != nil {
		n := strings.TrimSpace(*in.Name)
		if n == "" || len(n) > 100 {
			return bad("Enter a name for the family.")
		}
		if err := setSetting(s.db, "family_name", n); err != nil {
			return err
		}
	}
	if in.Currency != nil {
		if len(*in.Currency) != 3 || !strings.Contains(currencies, *in.Currency) {
			return bad("Choose a currency from the list.")
		}
		f.Currency = *in.Currency
	}
	if in.Zone != nil {
		l, err := time.LoadLocation(*in.Zone)
		if err != nil || *in.Zone == "" || *in.Zone == "Local" {
			return bad("Unknown time zone.")
		}
		f.Zone = *in.Zone
		s.place.Store(l)
	}
	if in.Hidden != nil {
		if len(*in.Hidden) > 30 {
			return bad("The request could not be read.")
		}
		f.Hidden = *in.Hidden
	}
	if in.Point != nil {
		if *in.Point < 0 || *in.Point > 100000 {
			return bad("Check the amount, for example 0.10")
		}
		f.Point = *in.Point
	}
	if in.Started != nil {
		f.Started = *in.Started
	}
	b, _ := json.Marshal(f)
	if err := setSetting(s.db, "family", string(b)); err != nil {
		return err
	}
	s.changed("hello", "calendar", "money")
	return reply(w, f)
}

// handleMe keeps choices that belong to one person on all their devices.
func (s *server) handleMe(w http.ResponseWriter, r *http.Request, me *person) error {
	var in map[string]any
	if err := readJSON(r, &in); err != nil {
		return err
	}
	prefs := s.prefs(me.ID)
	for k, v := range in {
		switch k {
		case "picture":
			id := str(v)
			err := s.inTx(func(tx *sql.Tx) error {
				_, err := s.save(tx, collections["people"], me.ID, map[string]any{"picture": id}, nil)
				return err
			})
			if err != nil {
				return err
			}
			s.changed("people")
		case "home", "week_start", "language":
			prefs[k] = v
		default:
			return bad("The request could not be read.")
		}
	}
	b, _ := json.Marshal(prefs)
	if len(b) > 5000 {
		return bad("The request could not be read.")
	}
	if _, err := s.db.Exec("UPDATE logins SET prefs=? WHERE person=?", string(b), me.ID); err != nil {
		return err
	}
	return reply(w, prefs)
}

func (s *server) prefs(person string) map[string]any {
	var t string
	_ = s.db.QueryRow("SELECT prefs FROM logins WHERE person=?", person).Scan(&t)
	m := map[string]any{}
	_ = json.Unmarshal([]byte(t), &m)
	return m
}

// ---- Own categories ----

var firstLabels = map[string][]string{
	"shopping": {"Fruit and vegetables", "Bread", "Milk, eggs, cheese", "Meat and fish", "Frozen", "Rice, pasta, tins", "Spices and sauces", "Snacks and sweets", "Drinks", "Health and bathroom", "Household", "Baby and children", "Other"},
	"tasks":    {"Home", "School", "Errands", "Garden", "Paperwork", "Other"},
	"recipes":  {"Starter", "Main course", "Dessert", "Snack"},
}

func (s *server) seedLabels(tx *sql.Tx, lang string) error {
	for part, names := range firstLabels {
		for i, n := range names {
			// Fixed ids, so that the app knows in which aisle milk belongs.
			if _, err := s.save(tx, collections["labels"], "", map[string]any{"id": fmt.Sprintf("%s-%02d", part, i+1), "part": part, "name": say(lang, n), "sort": i + 1}, nil); err != nil {
				return err
			}
		}
	}
	return nil
}

func checkLabel(_ *server, tx *sql.Tx, old, row map[string]any, _ *person) error {
	if old != nil {
		row["part"] = old["part"]
	}
	var n int
	if err := tx.QueryRow("SELECT count(*) FROM labels WHERE part=? AND lower(name)=lower(?) AND id<>?", row["part"], row["name"], row["id"]).Scan(&n); err != nil {
		return err
	}
	if n > 0 {
		return bad("There is a category with that name already.")
	}
	return nil
}

func removeLabel(_ *server, tx *sql.Tx, row map[string]any, _ *person) error {
	// What was in it moves to the last remaining category, normally "Other".
	var other string
	err := tx.QueryRow("SELECT id FROM labels WHERE part=? AND id<>? ORDER BY sort DESC, created_at DESC LIMIT 1", row["part"], row["id"]).Scan(&other)
	if errors.Is(err, sql.ErrNoRows) {
		return bad("At least one category has to stay.")
	} else if err != nil {
		return err
	}
	q := map[string]string{"shopping": "UPDATE shopping_items SET aisle=? WHERE aisle=?", "tasks": "UPDATE tasks SET category=? WHERE category=?", "recipes": "UPDATE recipes SET category=? WHERE category=?"}[str(row["part"])]
	_, err = tx.Exec(q, other, row["id"])
	return err
}

// ---- Points and pocket money ----

func (s *server) pointsOf(q querier, person string) (int64, error) {
	var n int64
	err := q.QueryRow("SELECT coalesce(sum(amount),0) FROM points WHERE person=?", person).Scan(&n)
	return n, err
}

// handleReview accepts a child's task or sends it back.
func (s *server) handleReview(w http.ResponseWriter, r *http.Request, me *person) error {
	var in struct{ OK bool }
	if err := readJSON(r, &in); err != nil {
		return err
	}
	var row map[string]any
	var child string
	err := s.inTx(func(tx *sql.Tx) error {
		var err error
		if row, err = getRow(tx, collections["tasks"], r.PathValue("id")); err != nil {
			return err
		}
		if row["review"] != true {
			return bad("This task is not waiting any more.")
		}
		child = str(row["done_by"])
		if in.OK {
			err = s.finishTask(tx, row, me)
		} else {
			err = s.reopenTask(tx, row)
		}
		if err != nil {
			return err
		}
		_, err = tx.Exec("UPDATE tasks SET done=?,done_at=?,done_by=?,review=0,next_id=?,updated_at=? WHERE id=?", row["done"], row["done_at"], row["done_by"], row["next_id"], s.now().UnixMilli(), row["id"])
		return err
	})
	if err != nil {
		return err
	}
	s.changed("tasks", "points")
	n := note{Title: asIs(str(row["title"])), Open: "/#/pocket", Tag: "task/" + str(row["id"])}
	if in.OK {
		n.Body = said("Well done! {n} points for you.", "n", itoa(num(row["points"])))
	} else {
		n.Body = said("{name} asks you to do it again.", "name", me.Name)
		n.Open = "/#/tasks"
	}
	s.notify(n, "tasks", []string{child})
	return reply(w, row)
}

func (s *server) handlePoints(w http.ResponseWriter, r *http.Request, me *person) error {
	var in struct {
		Person, Type, Note string
		Amount             int64
	}
	if err := readJSON(r, &in); err != nil {
		return err
	}
	var row map[string]any
	err := s.inTx(func(tx *sql.Tx) error {
		have, err := s.pointsOf(tx, in.Person)
		if err != nil {
			return err
		}
		money := int64(0)
		switch in.Type {
		case "bonus":
			if in.Amount == 0 || in.Amount > 100000 || in.Amount < -100000 {
				return bad("Enter how many points.")
			}
			if have+in.Amount < 0 {
				return bad("There are not that many points.")
			}
		case "payout":
			if in.Amount <= 0 || in.Amount > have {
				return bad("There are not that many points.")
			}
			money = in.Amount * s.familySettings().Point
			in.Amount = -in.Amount
		default:
			return bad("The request could not be read.")
		}
		row, err = s.save(tx, collections["points"], "", map[string]any{"person": in.Person, "type": in.Type, "amount": in.Amount, "money": money, "note": in.Note}, me)
		return err
	})
	if err != nil {
		return err
	}
	s.changed("points")
	return reply(w, row)
}

func ownOrParent(row map[string]any, me *person) error {
	if me != nil && !me.parent() && row["person"] != me.ID {
		return errParents
	}
	return nil
}

func checkGoal(_ *server, tx *sql.Tx, old, row map[string]any, me *person) error {
	if err := ownOrParent(row, me); err != nil {
		return err
	}
	if old != nil {
		if err := ownOrParent(old, me); err != nil {
			return err
		}
	}
	if num(row["amount"]) <= 0 {
		return bad("Enter an amount above zero.")
	}
	var n int
	if err := tx.QueryRow("SELECT count(*) FROM goals WHERE person=? AND id<>?", row["person"], row["id"]).Scan(&n); err != nil {
		return err
	}
	if n > 0 {
		return bad("There is a goal already. Reach it or delete it first.")
	}
	return nil
}

func (s *server) handleGoalReached(w http.ResponseWriter, r *http.Request, me *person) error {
	var goal map[string]any
	err := s.inTx(func(tx *sql.Tx) error {
		var err error
		if goal, err = getRow(tx, collections["goals"], r.PathValue("id")); err != nil {
			return err
		}
		point := s.familySettings().Point
		if point <= 0 {
			return bad("Set first what one point is worth.")
		}
		cost := (num(goal["amount"]) + point - 1) / point
		have, err := s.pointsOf(tx, str(goal["person"]))
		if err != nil {
			return err
		}
		if have < cost {
			return bad("There are not enough points for this goal yet.")
		}
		if _, err := s.save(tx, collections["points"], "", map[string]any{"person": goal["person"], "type": "goal", "amount": -cost, "money": goal["amount"], "note": goal["name"]}, me); err != nil {
			return err
		}
		_, err = tx.Exec("DELETE FROM goals WHERE id=?", goal["id"])
		return err
	})
	if err != nil {
		return err
	}
	s.changed("goals", "points")
	s.notify(note{Title: said("You reached your goal"), Body: asIs(str(goal["name"])), Open: "/#/pocket"}, "tasks", []string{str(goal["person"])})
	return reply(w, map[string]any{"ok": true})
}

// ---- Notes and posts ----

func checkNote(s *server, _ *sql.Tx, old, row map[string]any, _ *person) error {
	if str(row["title"]) == "" && str(row["body"]) == "" {
		return bad("Write something first.")
	}
	if old != nil && old["keep"] == row["keep"] {
		return nil
	}
	now := s.now().In(s.home())
	switch row["keep"] {
	case "tonight":
		row["until"] = time.Date(now.Year(), now.Month(), now.Day()+1, 0, 0, 0, 0, s.home()).UnixMilli()
	case "day":
		row["until"] = now.Add(24 * time.Hour).UnixMilli()
	case "week":
		row["until"] = now.AddDate(0, 0, 7).UnixMilli()
	default:
		row["until"] = int64(0)
	}
	return nil
}

func checkPost(_ *server, _ *sql.Tx, old, row map[string]any, me *person) error {
	if str(row["body"]) == "" && str(row["picture"]) == "" && str(row["link"]) == "" {
		return bad("Write something, or add a photo or a link.")
	}
	if utf8.RuneCountInString(str(row["body"])) > 5000 {
		return bad("That text is too long.")
	}
	if old != nil {
		if me != nil && old["created_by"] != me.ID {
			return &userError{403, "Only the author can change a post."}
		}
		row["edited"] = true
	} else if me != nil {
		row["seen"] = []any{me.ID}
	}
	return nil
}

func removePost(_ *server, _ *sql.Tx, row map[string]any, me *person) error {
	if me != nil && row["created_by"] != me.ID && !me.parent() {
		return &userError{403, "Only the author or a parent can delete a post."}
	}
	return nil
}

func postChanged(s *server, old, row map[string]any, me *person) {
	if old != nil || me == nil {
		return
	}
	var who []string
	for _, p := range s.everyone() {
		if p != me.ID {
			who = append(who, p)
		}
	}
	text := []rune(str(row["body"]))
	if len(text) > 120 {
		text = append(text[:120], '…')
	}
	s.notify(note{Title: said("New post from {name}", "name", me.Name), Body: asIs(string(text)), Open: "/#/posts", Tag: "post/" + str(row["id"])}, "posts", who)
}

func (s *server) handleSeen(w http.ResponseWriter, r *http.Request, me *person) error {
	err := s.inTx(func(tx *sql.Tx) error {
		row, err := getRow(tx, collections["posts"], r.PathValue("id"))
		if err != nil {
			return err
		}
		seen := strs(row["seen"])
		for _, p := range seen {
			if p == me.ID {
				return nil
			}
		}
		_, err = tx.Exec("UPDATE posts SET seen=? WHERE id=?", listText(append(seen, me.ID)), row["id"])
		return err
	})
	if err != nil {
		return err
	}
	s.changed("posts")
	return reply(w, map[string]any{"ok": true})
}

// ---- The list of notifications inside the app ----

func (s *server) handleNews(w http.ResponseWriter, _ *http.Request, me *person) error {
	rows, err := s.db.Query("SELECT id,title,body,open,at,read FROM news WHERE person=? ORDER BY at DESC LIMIT 100", me.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, title, body, open string
		var at int64
		var read bool
		if err := rows.Scan(&id, &title, &body, &open, &at, &read); err != nil {
			return err
		}
		out = append(out, map[string]any{"id": id, "title": title, "body": body, "open": open, "at": at, "read": read})
	}
	return reply(w, out)
}

func (s *server) handleNewsRead(w http.ResponseWriter, r *http.Request, me *person) error {
	var in struct{ ID string } // empty = all
	if err := readJSON(r, &in); err != nil {
		return err
	}
	if _, err := s.db.Exec("UPDATE news SET read=1 WHERE person=? AND (?='' OR id=?)", me.ID, in.ID, in.ID); err != nil {
		return err
	}
	s.changed("news")
	return reply(w, map[string]any{"ok": true})
}

// ---- Asking to join ----

func (s *server) handleAskToJoin(w http.ResponseWriter, r *http.Request, _ *person) error {
	var in struct{ Name, Email, Password string }
	if err := readJSON(r, &in); err != nil {
		return err
	}
	if !joinOn() {
		return &userError{403, "Ask a parent for an invite link."}
	}
	ip := "ask/" + clientIP(r)
	if s.tries.blocked(s.now(), ip, 5) {
		return errTooMany
	}
	s.tries.add(s.now(), ip)
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || len(in.Name) > 100 {
		return bad("Fill in “name”.")
	}
	email, err := checkEmail(in.Email)
	if err != nil {
		return err
	}
	if err := checkPassword(in.Password); err != nil {
		return err
	}
	var waiting, known int
	if err := s.db.QueryRow("SELECT (SELECT count(*) FROM requests WHERE refused=0), (SELECT count(*) FROM logins WHERE email=?1)+(SELECT count(*) FROM requests WHERE email=?1)", email).Scan(&waiting, &known); err != nil {
		return err
	}
	if waiting >= 10 {
		return &userError{429, "Too many people are waiting already. Ask a parent for an invite link."}
	}
	hash := s.hash(in.Password, nil)
	if known == 0 { // a known address gets the same answer, so nobody can probe for them
		if _, err := s.db.Exec("INSERT INTO requests(id,name,email,hash,at) VALUES(?,?,?,?,?)", newID(), in.Name, email, hash, s.now().UnixMilli()); err != nil {
			return err
		}
		s.changed("requests")
		s.notify(note{Title: said("{name} would like to join", "name", in.Name), Body: said("Accept or refuse on the Family page."), Open: "/#/family", Tag: "request"}, "family", s.parents())
	}
	return reply(w, map[string]any{"ok": true})
}

// handleWithdraw takes a request back. Whoever sent it proves it with the
// password chosen then.
func (s *server) handleWithdraw(w http.ResponseWriter, r *http.Request, _ *person) error {
	var in struct{ Email, Password string }
	if err := readJSON(r, &in); err != nil {
		return err
	}
	ip := "ask/" + clientIP(r)
	if s.tries.blocked(s.now(), ip, 5) {
		return errTooMany
	}
	var id, hash string
	if len(in.Password) > 200 || s.db.QueryRow("SELECT id,hash FROM requests WHERE email=? AND refused=0", strings.TrimSpace(in.Email)).Scan(&id, &hash) != nil || !s.passwordFits(in.Password, hash) {
		s.tries.add(s.now(), ip)
		return bad("E-mail or password is not right.")
	}
	if _, err := s.db.Exec("DELETE FROM requests WHERE id=?", id); err != nil {
		return err
	}
	s.changed("requests")
	return reply(w, map[string]any{"ok": true})
}

func (s *server) handleRequests(w http.ResponseWriter, _ *http.Request, _ *person) error {
	rows, err := s.db.Query("SELECT id,name,email,at FROM requests WHERE refused=0 ORDER BY at")
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, name, email string
		var at int64
		if err := rows.Scan(&id, &name, &email, &at); err != nil {
			return err
		}
		out = append(out, map[string]any{"id": id, "name": name, "email": email, "at": at})
	}
	return reply(w, out)
}

func (s *server) handleAnswerRequest(w http.ResponseWriter, r *http.Request, me *person) error {
	var in struct {
		OK     bool
		Role   string
		Person string // an existing profile without a sign-in, or empty for a new one
	}
	if err := readJSON(r, &in); err != nil {
		return err
	}
	var name, email string
	err := s.inTx(func(tx *sql.Tx) error {
		var hash, outside string
		err := tx.QueryRow("SELECT name,email,hash,outside FROM requests WHERE id=?", r.PathValue("id")).Scan(&name, &email, &hash, &outside)
		if errors.Is(err, sql.ErrNoRows) {
			return errGone
		} else if err != nil {
			return err
		}
		if !in.OK {
			_, err := tx.Exec("UPDATE requests SET refused=1 WHERE id=?", r.PathValue("id"))
			return err
		}
		if in.Person == "" {
			row, err := s.save(tx, collections["people"], "", map[string]any{"name": name, "role": in.Role, "color": "#1F7FD1"}, nil)
			if err != nil {
				return err
			}
			in.Person = str(row["id"])
		} else {
			var n int
			if err := tx.QueryRow("SELECT count(*) FROM logins WHERE person=?", in.Person).Scan(&n); err != nil {
				return err
			}
			if n > 0 {
				return bad("This person signs in already.")
			}
			if _, err := getRow(tx, collections["people"], in.Person); err != nil {
				return err
			}
		}
		if _, err := tx.Exec("INSERT INTO logins(person,email,hash,outside) VALUES(?,?,?,?)", in.Person, email, hash, outside); err != nil {
			return err
		}
		_, err = tx.Exec("DELETE FROM requests WHERE id=?", r.PathValue("id"))
		return err
	})
	if err != nil {
		return err
	}
	if in.OK {
		lang := s.languageOf(me.ID)
		s.mailLater(email, lang, say(lang, "Welcome to the family app"), say(lang, "Hello {name},", "name", name)+"\n\n"+say(lang, "{name} accepted your request. You can sign in now:", "name", me.Name), s.baseURL)
	}
	s.changed("requests", "people")
	return reply(w, map[string]any{"ok": true})
}

// handleRemoveLogin takes an account away and keeps the person. Parents can do
// it for anyone, everyone else only for themselves, to leave the family.
func (s *server) handleRemoveLogin(w http.ResponseWriter, r *http.Request, me *person) error {
	id := r.PathValue("id")
	if !me.parent() && id != me.ID {
		return errParents
	}
	err := s.inTx(func(tx *sql.Tx) error {
		if err := s.keepOneParent(tx, id); err != nil {
			return err
		}
		if _, err := tx.Exec("DELETE FROM invites WHERE person=?", id); err != nil {
			return err
		}
		_, err := tx.Exec("DELETE FROM logins WHERE person=?", id) // sessions and phones go with it
		return err
	})
	if err != nil {
		return err
	}
	s.changed("people", "hello")
	return reply(w, map[string]any{"ok": true})
}

// ---- Bringing an export back in ----

// handleImport adds what is missing from an export of this app. What exists
// already, by its id, stays as it is.
func (s *server) handleImport(w http.ResponseWriter, r *http.Request, _ *person) error {
	r.Body = http.MaxBytesReader(w, r.Body, 200<<20)
	var in map[string]json.RawMessage
	err := json.NewDecoder(r.Body).Decode(&in)
	if err == nil && in["family_members"] != nil {
		return s.handleMoveIn(w, r, in)
	}
	if err != nil || in["people"] == nil || in["events"] == nil {
		return bad("This is not an export of this app.")
	}
	added, skipped, failed := map[string]int{}, 0, 0
	err = s.inTx(func(tx *sql.Tx) error {
		var pictures []struct {
			ID, Type string
			Data     []byte
		}
		_ = json.Unmarshal(in["pictures"], &pictures)
		for _, p := range pictures {
			if !idForm.MatchString(p.ID) || !strings.HasPrefix(p.Type, "image/") || p.Type != http.DetectContentType(p.Data) {
				continue
			}
			if _, err := tx.Exec("INSERT OR IGNORE INTO pictures(id,type,data,created_at) VALUES(?,?,?,?)", p.ID, p.Type, p.Data, s.now().UnixMilli()); err != nil {
				return err
			}
		}
		// First what others point to.
		first := map[string]int{"people": 0, "labels": 1, "accounts": 2, "budget_categories": 3, "shopping_lists": 4, "recipes": 5}
		var names []string
		for n := range collections {
			names = append(names, n)
		}
		sort.Slice(names, func(i, j int) bool {
			a, ok1 := first[names[i]]
			b, ok2 := first[names[j]]
			if ok1 != ok2 {
				return ok1
			}
			if ok1 {
				return a < b
			}
			return names[i] < names[j]
		})
		// What a new family starts with has other ids in every family. The same
		// name counts as the same thing, so everything else has to point there.
		var same []string
		for _, n := range []string{"people", "labels", "accounts", "budget_categories", "shopping_lists"} {
			var rows []map[string]any
			_ = json.Unmarshal(in[n], &rows)
			mine, err := readRows(tx, collections[n], "")
			if err != nil {
				return err
			}
			for _, row := range rows {
				for _, m := range mine {
					id := str(row["id"])
					if id != m["id"] && idForm.MatchString(id) && strings.EqualFold(str(row["name"]), str(m["name"])) && row["part"] == m["part"] && row["type"] == m["type"] {
						same = append(same, `"`+id+`"`, `"`+str(m["id"])+`"`)
					}
				}
			}
		}
		swap := strings.NewReplacer(same...)
		for _, n := range names {
			in[n] = json.RawMessage(swap.Replace(string(in[n])))
			var rows []map[string]any
			if in[n] == nil || json.Unmarshal(in[n], &rows) != nil {
				continue
			}
			c := collections[n]
			for _, row := range rows {
				if _, err := getRow(tx, c, str(row["id"])); err == nil {
					skipped++
					continue
				}
				for _, f := range c.fields {
					if f.kind == kSecret {
						row[f.name] = "" // never part of an export
					}
				}
				want := row["done"]
				if n == "tasks" {
					delete(row, "done") // a finished task must not start its next one
				}
				made, err := s.save(tx, c, "", row, nil)
				var u *userError
				if errors.As(err, &u) {
					log.Printf("import: %s: %v", n, err)
					failed++
					continue
				} else if err != nil {
					return err
				}
				if at, ok := wholeNumber(row["created_at"]); ok {
					if _, err := tx.Exec("UPDATE "+n+" SET created_at=?, created_by=? WHERE id=?", at, str(row["created_by"]), made["id"]); err != nil {
						return err
					}
				}
				if want == true && n == "tasks" {
					if _, err := tx.Exec("UPDATE tasks SET done=1 WHERE id=?", made["id"]); err != nil {
						return err
					}
				}
				added[n]++
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	log.Printf("import: %d kinds added, %d there already, %d failed", len(added), skipped, failed)
	for n := range collections {
		s.changed(n)
	}
	s.changed("calendar", "money")
	return reply(w, map[string]any{"added": added, "known": skipped, "failed": failed})
}
