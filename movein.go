package main

import (
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Moving in from the family's earlier app, from the file it exports.
//
// The preview does everything the import does and then takes it all back, so
// the numbers it shows are the real ones. Every record keeps its id in the
// table "taken". That way the same file, or a newer one, can be brought in
// again: what is known is left alone, what was changed there since is updated
// unless somebody changed it here, and what was deleted here stays deleted.

const movedFrom = "earlier app"

type record = map[string]any

type leftOut struct {
	Part string `json:"part"`
	Name string `json:"name"`
	Why  string `json:"why"`
}

type remark struct {
	Text string `json:"text"`
	N    int    `json:"n"`
}

type tally struct {
	Added   int `json:"added"`
	Changed int `json:"changed"`
	Known   int `json:"known"`
}

type mover struct {
	s        *server
	tx       *sql.Tx
	in       map[string]json.RawMessage
	lang     string
	choice   map[string]string // member of the file: person here, or "new"
	taken    map[string]map[string]taken
	people   map[string]string // member: person
	accounts map[string]string // sign-in of the file: person
	rows     map[string]map[string]string
	labels   map[string]string
	counts   map[string]*tally
	left     []leftOut
	remarks  []remark
	pictures map[string]string // recipe here: address of its picture
	first    bool
}

func (s *server) handleMoveIn(w http.ResponseWriter, r *http.Request, in map[string]json.RawMessage) error {
	save := r.URL.Query().Get("save") == "1"
	choice := map[string]string{}
	if c := r.URL.Query().Get("people"); c != "" {
		if err := json.Unmarshal([]byte(c), &choice); err != nil {
			return bad("The request could not be read.")
		}
	}
	if save {
		s.backups.Lock()
		_, err := s.backup("manual-" + s.now().In(s.home()).Format("2006-01-02-150405") + "-before-import.db.gz")
		s.backups.Unlock()
		if err != nil {
			return err
		}
	}
	m := &mover{s: s, in: in, choice: choice}
	errPreview := errors.New("only a preview")
	err := s.inTx(func(tx *sql.Tx) error {
		m.tx = tx
		if err := m.all(); err != nil {
			return err
		}
		if !save {
			return errPreview
		}
		return nil
	})
	if err != nil && !errors.Is(err, errPreview) {
		return err
	}
	out := map[string]any{"moving": true, "saved": save, "counts": m.counts, "left": m.left, "remarks": m.remarks, "zone": s.home().String()}
	if !save {
		out["people"] = m.whoIsWho()
		return reply(w, out)
	}
	n := tally{}
	for _, c := range m.counts {
		n.Added, n.Changed, n.Known = n.Added+c.Added, n.Changed+c.Changed, n.Known+c.Known
	}
	log.Printf("moving in: %d added, %d changed, %d known, %d left out", n.Added, n.Changed, n.Known, len(m.left))
	for name := range collections {
		s.changed(name)
	}
	s.changed("hello", "calendar", "money")
	regularChanged(s, nil, nil, nil)
	if len(m.pictures) > 0 {
		go s.fetchRecipePictures(m.pictures)
	}
	return reply(w, out)
}

// fetchRecipePictures gets pictures that the file only names by their address.
func (s *server) fetchRecipePictures(list map[string]string) {
	for id, address := range list {
		pic, err := s.fetchPicture(address)
		if err != nil {
			log.Printf("moving in: the picture of a recipe was not found: %v", err)
			continue
		}
		if _, err := s.db.Exec("UPDATE recipes SET picture=? WHERE id=? AND picture=''", pic, id); err != nil {
			log.Printf("moving in: %v", err)
		}
	}
	s.changed("recipes")
}

func (m *mover) list(name string) []record {
	var out []record
	if err := json.Unmarshal(m.in[name], &out); err != nil && m.in[name] != nil {
		log.Printf("moving in: the list %s can't be read", name)
	}
	return out
}

func (m *mover) all() error {
	m.lang = pickLanguage(m.s.setting("language"))
	m.taken, m.rows, m.counts = map[string]map[string]taken{}, map[string]map[string]string{}, map[string]*tally{}
	m.people, m.accounts, m.labels, m.pictures = map[string]string{}, map[string]string{}, map[string]string{}, map[string]string{}
	m.left, m.remarks = []leftOut{}, []remark{}
	var n int
	if err := m.tx.QueryRow("SELECT count(*) FROM taken WHERE kind=?", movedFrom).Scan(&n); err != nil {
		return err
	}
	m.first = n == 0
	for _, step := range []func() error{m.members, m.settings, m.recipes, m.tasks, m.money, m.events, m.weekPlan, m.meals, m.pocket, m.shopping, m.pantry, m.notes, m.posts} {
		if err := step(); err != nil {
			return err
		}
	}
	return nil
}

// ---- Reading single values ----

func text(v any) string { return strings.TrimSpace(str(v)) }

func day(v any) string {
	t := text(v)
	if len(t) < 10 {
		return ""
	}
	if _, err := time.Parse(dateForm, t[:10]); err != nil {
		return ""
	}
	return t[:10]
}

// clock gives date and time without seconds.
func clock(v any) string {
	t := text(v)
	if len(t) < 16 {
		return ""
	}
	if _, err := time.Parse(stampForm, t[:16]); err != nil {
		return ""
	}
	return t[:16]
}

func number(v any) float64 {
	switch n := v.(type) {
	case float64:
		return n
	case string:
		f, _ := strconv.ParseFloat(strings.TrimSpace(n), 64)
		return f
	}
	return 0
}

func centsOf(v any) int64 { return int64(math.Round(number(v) * 100)) }

func whole(v any) int64 { return int64(number(v)) }

func texts(v any) []string {
	var out []string
	l, _ := v.([]any)
	for _, x := range l {
		if t := text(x); t != "" {
			out = append(out, t)
		}
	}
	return out
}

// inside reads a list that is written as JSON inside a text. Old records have
// plain words with commas there.
func inside(v any) []string {
	t := text(v)
	if t == "" {
		return nil
	}
	var l []any
	if json.Unmarshal([]byte(t), &l) == nil {
		return texts(l)
	}
	var out []string
	for _, w := range strings.Split(t, ",") {
		if w = strings.TrimSpace(w); w != "" {
			out = append(out, w)
		}
	}
	return out
}

func colorOr(v any, other string) string {
	if c := text(v); colorForm.MatchString(c) {
		return c
	}
	return other
}

func oneOf(words map[string]string, v any, other string) string {
	if w, ok := words[text(v)]; ok {
		return w
	}
	return other
}

func amountText(quantity, unit any) string {
	q := ""
	if n := number(quantity); n > 0 {
		q = strconv.FormatFloat(math.Round(n*100)/100, 'f', -1, 64)
	}
	return strings.TrimSpace(q + " " + text(unit))
}

// either is the first text that is not empty.
func either(texts ...string) string {
	for _, t := range texts {
		if t != "" {
			return t
		}
	}
	return ""
}

func join(parts ...any) string {
	var out []string
	for _, p := range parts {
		if t := text(p); t != "" {
			out = append(out, t)
		}
	}
	return strings.Join(out, "\n\n")
}

// millis reads a moment: with a zone, or as shown by the clock at home.
func (m *mover) millis(v any) int64 {
	t := text(v)
	if t == "" {
		return 0
	}
	if at, err := time.Parse(time.RFC3339, t); err == nil {
		return at.UnixMilli()
	}
	if len(t) > 19 {
		t = t[:19]
	}
	if at, err := time.ParseInLocation("2006-01-02T15:04:05", t, m.s.home()); err == nil {
		return at.UnixMilli()
	}
	return 0
}

func (m *mover) who(v any) []any {
	out := []any{}
	seen := map[string]bool{}
	for _, id := range texts(v) {
		if p := m.people[id]; p != "" && !seen[p] {
			seen[p] = true
			out = append(out, p)
		}
	}
	return out
}

func (m *mover) remark(n int, text string) {
	if n > 0 {
		m.remarks = append(m.remarks, remark{text, n})
	}
}

// ---- Writing ----

type extra struct {
	created int64
	by      string
	set     map[string]any // written as it is, past the rules for new entries
	then    func(id string, fresh bool) error
}

func (m *mover) known(part, outside string) (taken, bool, error) {
	if m.taken[part] == nil {
		t, err := m.s.takenOf(m.tx, movedFrom, part)
		if err != nil {
			return taken{}, false, err
		}
		m.taken[part], m.rows[part] = t, map[string]string{}
	}
	t, ok := m.taken[part][outside]
	return t, ok, nil
}

// put writes one record of the file and returns the id of its row here, or
// nothing if it was left out or deleted here.
func (m *mover) put(part, outside string, v map[string]any, x extra) (string, error) {
	c := collections[part]
	n := m.counts[part]
	if n == nil {
		n = &tally{}
		m.counts[part] = n
	}
	had, known, err := m.known(part, outside)
	if err != nil {
		return "", err
	}
	for _, f := range c.fields {
		if t, ok := v[f.name].(string); ok {
			switch f.kind {
			case kText:
				v[f.name] = short(strings.Join(strings.Fields(t), " "), 500)
			case kLong:
				v[f.name] = short(t, 19000)
			}
		}
	}
	b, _ := json.Marshal([]any{v, x.set, x.created})
	sum := sha256.Sum256(b)
	sign := hex.EncodeToString(sum[:10])
	id := ""
	if known {
		row, err := getRow(m.tx, c, had.row)
		if errors.Is(err, errGone) {
			n.Known++ // deleted here, and it stays that way
			return "", nil
		} else if err != nil {
			return "", err
		}
		id = had.row
		m.rows[part][outside] = id
		if had.sign == sign || had.own || num(row["updated_at"]) > had.at {
			n.Known++
			return id, nil
		}
	} else if idForm.MatchString(outside) {
		if _, err := getRow(m.tx, c, outside); errors.Is(err, errGone) {
			v["id"] = outside
		}
	}
	row, err := m.s.save(m.tx, c, id, v, nil)
	var u *userError
	if errors.As(err, &u) {
		m.left = append(m.left, leftOut{part, either(text(v["title"]), text(v["name"]), text(v["body"]), text(v["date"])), u.text})
		return "", nil
	} else if err != nil {
		return "", err
	}
	id = str(row["id"])
	if x.created > 0 && !known {
		if _, err := m.tx.Exec("UPDATE "+part+" SET created_at=?, created_by=? WHERE id=?", x.created, x.by, id); err != nil {
			return "", err
		}
	}
	for k, val := range x.set {
		if _, err := m.tx.Exec(fmt.Sprintf("UPDATE %s SET %q=? WHERE id=?", part, k), val, id); err != nil {
			return "", err
		}
	}
	if x.then != nil {
		if err := x.then(id, !known); err != nil {
			return "", err
		}
	}
	if known {
		n.Changed++
	} else {
		n.Added++
	}
	m.rows[part][outside] = id
	return id, m.note(part, outside, id, sign, false, num(row["updated_at"]))
}

func (m *mover) note(part, outside, row, sign string, own bool, at int64) error {
	_, err := m.tx.Exec("INSERT INTO taken(kind,part,outside,row,sign,own,at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(kind,part,outside) DO UPDATE SET row=excluded.row, sign=excluded.sign, at=excluded.at", movedFrom, part, outside, row, sign, own, at)
	return err
}

func (m *mover) row(part string, outside any) string { return m.rows[part][text(outside)] }

// picture stores a picture that is written inside the file. A preview leaves
// no trace, because it is part of the same step.
func (m *mover) picture(v any, part, name string) (string, error) {
	t := text(v)
	if !strings.HasPrefix(t, "data:") {
		return "", nil
	}
	_, code, _ := strings.Cut(t, ",")
	b, err := base64.StdEncoding.DecodeString(code)
	kind := http.DetectContentType(b)
	if err != nil || len(b) > 3<<20 || kind != "image/jpeg" && kind != "image/png" && kind != "image/webp" {
		m.left = append(m.left, leftOut{"pictures", name, "Use a JPEG, PNG or WebP picture."})
		return "", nil
	}
	sum := sha256.Sum256(b)
	id := hex.EncodeToString(sum[:12]) // the same picture is stored once
	_, err = m.tx.Exec("INSERT OR IGNORE INTO pictures(id,type,data,created_at) VALUES(?,?,?,?)", id, kind, b, m.s.now().UnixMilli())
	return id, err
}

// ---- People ----

var roleWords = map[string]string{"Parent": "parent", "Enfant": "child", "Etudiant": "student", "Étudiant": "student", "Autre": "other"}

type candidate struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Role   string `json:"role"`
	Person string `json:"person"` // here, or empty for a new one
}

// guess finds the person here who a member of the file is: the one chosen,
// known from last time, with the same e-mail address or with the same name.
func (m *mover) guess(r record, here []map[string]any, used map[string]bool) string {
	id := text(r["id"])
	exists := func(p string) bool {
		for _, h := range here {
			if h["id"] == p {
				return !used[p]
			}
		}
		return false
	}
	if c := m.choice[id]; c == "new" {
		return ""
	} else if exists(c) {
		return c
	}
	if t := m.taken["people"][id]; exists(t.row) {
		return t.row
	}
	for _, a := range m.list("account_refs") {
		if a["id"] == r["linked_user_id"] && text(a["email"]) != "" {
			var p string
			_ = m.tx.QueryRow("SELECT person FROM logins WHERE email=?", text(a["email"])).Scan(&p)
			if exists(p) {
				return p
			}
		}
	}
	for _, h := range here {
		if strings.EqualFold(str(h["name"]), text(r["name"])) && !used[str(h["id"])] {
			return str(h["id"])
		}
	}
	return ""
}

func (m *mover) members() error {
	here, err := readRows(m.tx, collections["people"], "")
	if err != nil {
		return err
	}
	if m.taken["people"], err = m.s.takenOf(m.tx, movedFrom, "people"); err != nil {
		return err
	}
	m.rows["people"] = map[string]string{}
	avatars := map[string]any{}
	for _, a := range m.list("account_refs") {
		avatars[text(a["id"])] = a["avatar_url"]
	}
	used := map[string]bool{}
	for _, r := range m.list("family_members") {
		id, name := text(r["id"]), text(r["name"])
		pic, err := m.picture(either(text(r["avatar_url"]), text(avatars[text(r["linked_user_id"])])), "people", name)
		if err != nil {
			return err
		}
		if r["medications"] == nil {
			r["medications"] = r["vaccines"]
		}
		if r["notes"] == nil {
			r["notes"] = r["medical_notes"]
		}
		if r["emergency_contact_name"] == nil && text(r["emergency_contact"]) != "" {
			var old record
			if json.Unmarshal([]byte(text(r["emergency_contact"])), &old) != nil {
				old = record{"name": r["emergency_contact"]}
			}
			r["emergency_contact_name"], r["emergency_contact_phone"] = old["name"], old["phone"]
		}
		v := map[string]any{"name": name, "role": oneOf(roleWords, r["role"], "other"), "color": colorOr(r["color"], ""), "birthday": day(r["birth_date"]), "blood": text(r["blood_type"]),
			"allergies": strings.Join(inside(r["allergies"]), "\n"), "medicine": strings.Join(inside(r["medications"]), "\n"), "notes": text(r["notes"]), "nicknames": toAny(texts(r["match_aliases"])), "picture": pic}
		person := m.guess(r, here, used)
		if person != "" {
			// Somebody who is here already: only fill in what is empty.
			had, err := getRow(m.tx, collections["people"], person)
			if err != nil {
				return err
			}
			add := map[string]any{}
			for k, x := range v {
				list, isList := x.([]any)
				mine, _ := had[k].([]any)
				if isList && len(list) > 0 && len(mine) == 0 || !isList && x != "" && had[k] == "" {
					add[k] = x
				}
			}
			n := m.counts["people"]
			if n == nil {
				n = &tally{}
				m.counts["people"] = n
			}
			if len(add) > 0 {
				if _, err := m.s.save(m.tx, collections["people"], person, add, nil); err != nil {
					return err
				}
				n.Changed++
			} else {
				n.Known++
			}
			if err := m.note("people", id, person, "", true, 0); err != nil {
				return err
			}
		} else {
			// Chosen as new, or never seen: a fresh person.
			delete(m.taken["people"], id)
			if person, err = m.put("people", id, v, extra{created: m.millis(r["created_at"])}); err != nil {
				return err
			}
		}
		if person == "" {
			continue
		}
		used[person] = true
		m.people[id], m.rows["people"][id] = person, person
		if a := text(r["linked_user_id"]); a != "" {
			m.accounts[a] = person
		}
		if c := text(r["emergency_contact_name"]); c != "" {
			if _, err := m.put("contacts", id+"/emergency", map[string]any{"name": c, "phone": text(r["emergency_contact_phone"]), "emergency": true, "people": []any{person}}, extra{}); err != nil {
				return err
			}
		}
	}
	return nil
}

// whoIsWho tells the preview whom each member of the file was taken for.
func (m *mover) whoIsWho() []candidate {
	out := []candidate{}
	for _, r := range m.list("family_members") {
		c := candidate{ID: text(r["id"]), Name: text(r["name"]), Role: oneOf(roleWords, r["role"], "other")}
		var n int
		_ = m.s.db.QueryRow("SELECT count(*) FROM people WHERE id=?", m.people[c.ID]).Scan(&n)
		if n > 0 {
			c.Person = m.people[c.ID]
		}
		out = append(out, c)
	}
	return out
}

// ---- Settings and categories ----

var (
	partWords = map[string]string{"budget": "budget", "rewards": "pocket", "meals": "meals", "recipes": "recipes", "planning": "week", "integrations": "connections", "kiosk": "wall", "notes": "notes", "ai": "helper", "pantry": "pantry"}
	areaWords = map[string]string{"survival": "needs", "wants": "wants", "culture": "culture", "extra": "unexpected"}

	// The file has its fixed categories in French. These are the same ones here.
	labelWords = map[string]map[string]string{
		"shopping": {"Bebe": "shopping-12", "Menage": "shopping-11", "Sante": "shopping-10", "Alimentation": "", "Autre": ""},
		"tasks":    {"École": "tasks-02", "Administratif": "tasks-05", "Autre": "tasks-06", "Cuisine": "Kitchen", "Chambre": "Bedroom", "Salle de bain": "Bathroom", "Salon": "Living room", "Extérieur": "Outdoors"},
		"recipes":  {"Entrée": "recipes-01", "Plat": "recipes-02", "Dessert": "recipes-03", "Snack": "recipes-04"},
	}
	budgetWords = map[string]string{"Logement": "Housing", "Alimentation": "Groceries", "Transport": "Transport", "Santé": "Health", "Loisirs": "Fun", "Abonnements": "Subscriptions", "Assurance": "Insurance", "Enfants": "Children", "Maison": "Home", "Autre": "Other", "Prélèvements": "Direct debits"}
	budgetAreas = map[string]string{"Logement": "needs", "Alimentation": "needs", "Transport": "needs", "Santé": "needs", "Assurance": "needs", "Enfants": "needs", "Prélèvements": "needs", "Loisirs": "culture", "Autre": "unexpected"}
)

func (m *mover) settings() error {
	var f record
	_ = json.Unmarshal(m.in["family_settings"], &f)
	var custom map[string][]any
	_ = json.Unmarshal([]byte(text(f["custom_categories"])), &custom)
	for theirs, part := range map[string]string{"shopping": "shopping", "recipe": "recipes", "task": "tasks"} {
		for _, w := range texts(custom[theirs]) {
			if _, standard := labelWords[part][w]; !standard {
				if _, err := m.label(part, w); err != nil {
					return err
				}
			}
		}
	}
	areas := map[string]string{}
	_ = json.Unmarshal([]byte(text(f["kakeibo_pillars"])), &areas)
	for w, a := range areas {
		if ours := areaWords[a]; ours != "" {
			budgetArea := ours
			id, err := m.category(w, "out")
			if err != nil {
				return err
			}
			if m.first && id != "" {
				if _, err := m.tx.Exec("UPDATE budget_categories SET area=? WHERE id=?", budgetArea, id); err != nil {
					return err
				}
			}
		}
	}
	for _, w := range texts(custom["budget"]) {
		if _, standard := budgetWords[w]; !standard {
			if _, err := m.category(w, "out"); err != nil {
				return err
			}
		}
	}
	if !m.first {
		return nil // later on, the settings here count
	}
	mine := m.s.familySettings()
	if c := text(f["currency"]); len(c) == 3 && strings.Contains(currencies, c) {
		mine.Currency = c
	}
	var off []any
	_ = json.Unmarshal([]byte(text(f["disabled_modules"])), &off)
	for _, w := range texts(off) {
		p, has := partWords[w], false
		for _, h := range mine.Hidden {
			has = has || h == p
		}
		if p != "" && !has {
			mine.Hidden = append(mine.Hidden, p)
		}
	}
	for _, r := range m.list("reward_settings") {
		exact := number(r["points_value"]) * 100
		mine.Point = min(max(int64(math.Round(exact)), 0), 100000)
		if math.Abs(exact-float64(mine.Point)) > 0.001 {
			m.remark(1, "One point is worth whole cents here, so its value was rounded.")
		}
	}
	b, _ := json.Marshal(mine)
	return setSetting(m.tx, "family", string(b))
}

// label finds or makes the category of a task, a recipe or a thing to buy.
func (m *mover) label(part string, v any) (string, error) {
	word := text(v)
	if word == "" {
		return "", nil
	}
	if id, ok := m.labels[part+"/"+word]; ok {
		return id, nil
	}
	name, standard := labelWords[part][word]
	id := ""
	if standard && name == "" {
		m.labels[part+"/"+word] = ""
		return "", nil // too wide: the app sorts these by the name of the thing
	}
	if !standard {
		name = word
	} else if strings.HasPrefix(name, part+"-") {
		_ = m.tx.QueryRow("SELECT id FROM labels WHERE id=?", name).Scan(&id)
		i, _ := strconv.Atoi(strings.TrimPrefix(name, part+"-"))
		name = firstLabels[part][i-1]
	}
	if standard {
		name = say(m.lang, name)
	}
	if id == "" {
		all, err := readRows(m.tx, collections["labels"], "WHERE part=?", part)
		if err != nil {
			return "", err
		}
		for _, l := range all {
			if strings.EqualFold(str(l["name"]), name) {
				id = str(l["id"])
			}
		}
		if id == "" {
			// New ones go before the last, which collects everything else.
			sort := int64(1)
			if len(all) > 0 {
				last := all[len(all)-1]
				sort = num(last["sort"])
				if _, err := m.tx.Exec("UPDATE labels SET sort=? WHERE id=?", sort+1, last["id"]); err != nil {
					return "", err
				}
			}
			row, err := m.s.save(m.tx, collections["labels"], "", map[string]any{"part": part, "name": short(name, 100), "sort": sort}, nil)
			if err != nil {
				return "", err
			}
			id = str(row["id"])
		}
	}
	m.labels[part+"/"+word] = id
	return id, nil
}

// category finds or makes a category of the budget. Income and spending have
// their own here.
func (m *mover) category(v any, kind string) (string, error) {
	word := text(v)
	if word == "" {
		return "", nil
	}
	key := "budget/" + kind + "/" + word
	if id, ok := m.labels[key]; ok {
		return id, nil
	}
	name := word
	if w := budgetWords[word]; w != "" {
		if kind == "in" && word == "Autre" {
			w = "Other income"
		}
		name = say(m.lang, w)
	}
	all, err := readRows(m.tx, collections["budget_categories"], "WHERE type=?", kind)
	if err != nil {
		return "", err
	}
	id := ""
	for _, c := range all {
		if strings.EqualFold(str(c["name"]), name) {
			id = str(c["id"])
		}
	}
	if id == "" {
		area := budgetAreas[word]
		if area == "" {
			area = "wants"
		}
		row, err := m.s.save(m.tx, collections["budget_categories"], "", map[string]any{"name": short(name, 100), "type": kind, "area": area}, nil)
		if err != nil {
			return "", err
		}
		id = str(row["id"])
	}
	m.labels[key] = id
	return id, nil
}

// ---- Recipes and meals ----

var partForm = regexp.MustCompile(`^(\d+(?:[.,]\d+)?)(?:\s*/\s*(\d+))?\s*(?:(kg|g|mg|l|dl|cl|ml|EL|TL|tbsp|tsp|cups?|Prisen?|Dosen?|Bund|Stück|cs|cc|c\. à s\.|c\. à c\.|pinch|cans?|tins?|cloves?)\.?\s+)?(.+)$`)

// ingredient reads "2 kg potatoes".
func ingredient(v any) record {
	if o, ok := v.(map[string]any); ok {
		p := record{"name": short(text(o["name"]), 200), "unit": short(text(o["unit"]), 40)}
		if n := number(o["quantity"]); n > 0 {
			p["amount"] = n
		}
		return p
	}
	t := text(v)
	f := partForm.FindStringSubmatch(t)
	if f == nil {
		return record{"name": short(t, 200), "unit": ""}
	}
	n := number(strings.Replace(f[1], ",", ".", 1))
	if d := number(f[2]); d > 0 {
		n /= d
	}
	p := record{"name": short(strings.TrimSpace(f[4]), 200), "unit": f[3]}
	if n > 0 {
		p["amount"] = n
	}
	return p
}

func (m *mover) recipes() error {
	for _, r := range m.list("recipes") {
		name := text(r["name"])
		cat, err := m.label("recipes", r["category"])
		if err != nil {
			return err
		}
		pic, err := m.picture(r["image_url"], "recipes", name)
		if err != nil {
			return err
		}
		parts := []any{}
		l, _ := r["ingredients"].([]any)
		for _, x := range l {
			if p := ingredient(x); p["name"] != "" {
				parts = append(parts, p)
			}
		}
		var steps []string
		l, _ = r["instructions"].([]any)
		for _, x := range l {
			if o, ok := x.(map[string]any); ok {
				x = o["text"]
			}
			if t := text(x); t != "" {
				steps = append(steps, t)
			}
		}
		tags := []any{}
		for _, t := range texts(r["tags"]) {
			tags = append(tags, short(t, 60))
		}
		id, err := m.put("recipes", text(r["id"]), map[string]any{"title": name, "about": text(r["description"]), "ingredients": parts, "steps": strings.Join(steps, "\n"), "tags": tags, "prep": whole(r["prep_time"]), "cook": whole(r["cook_time"]), "serves": whole(r["servings"]),
			"category": cat, "picture": pic, "difficulty": oneOf(map[string]string{"Facile": "easy", "Moyen": "medium", "Difficile": "hard"}, r["difficulty"], "easy")}, extra{created: m.millis(r["created_at"])})
		if err != nil {
			return err
		}
		if a := text(r["image_url"]); id != "" && strings.HasPrefix(a, "http") && len(m.pictures) < 300 {
			var had string
			_ = m.tx.QueryRow("SELECT picture FROM recipes WHERE id=?", id).Scan(&had)
			if had == "" {
				m.pictures[id] = a
			}
		}
	}
	return nil
}

func (m *mover) meals() error {
	titles := map[string]string{}
	for _, r := range m.list("recipes") {
		titles[text(r["id"])] = text(r["name"])
	}
	for _, r := range m.list("meal_plans") {
		slot := oneOf(map[string]string{"Petit-déjeuner": "breakfast", "Déjeuner": "lunch", "Dîner": "dinner", "Snack": "snack"}, r["meal_type"], "dinner")
		if _, err := m.put("meals", text(r["id"]), map[string]any{"date": day(r["date"]), "slot": slot, "title": either(text(r["custom_meal"]), titles[text(r["recipe_id"])]), "recipe": m.row("recipes", r["recipe_id"]), "notes": text(r["notes"])}, extra{created: m.millis(r["created_at"])}); err != nil {
			return err
		}
	}
	return nil
}

// ---- Tasks ----

func (m *mover) tasks() error {
	type often struct {
		repeat string
		every  int
	}
	words := map[string]often{"Quotidien": {"daily", 1}, "Hebdomadaire": {"weekly", 1}, "Mensuel": {"monthly", 1}, "Trimestriel": {"monthly", 3}, "Quadrimestriel": {"monthly", 4}, "Annuel": {"yearly", 1}}
	for _, r := range m.list("tasks") {
		how, ok := words[text(r["frequency"])]
		if !ok {
			how = often{"none", 1}
		}
		cat, err := m.label("tasks", r["category"])
		if err != nil {
			return err
		}
		due, at := day(r["due_date"]), ""
		if c := clock(r["due_date"]); c != "" && c[11:] != "00:00" {
			at = c[11:]
		}
		people := m.who(r["assigned_to"])
		done, waits := r["is_completed"] == true, r["pending_approval"] == true
		by := ""
		if len(people) == 1 {
			by = str(people[0])
		}
		doneAt := m.millis(r["completed_at"])
		if !done && !waits {
			doneAt, by = 0, ""
		} else if doneAt == 0 {
			doneAt = m.millis(r["updated_at"])
		}
		set := map[string]any{"done": done || waits, "review": waits, "done_at": doneAt, "done_by": by}
		_, err = m.put("tasks", text(r["id"]), map[string]any{"title": text(r["title"]), "notes": text(r["description"]), "due": due, "due_time": at, "priority": oneOf(map[string]string{"Haute": "high", "Basse": "low"}, r["priority"], "normal"),
			"people": people, "repeat": how.repeat, "every": how.every, "remind": due != "", "category": cat, "points": min(max(whole(r["points"]), 0), 10000)}, extra{created: m.millis(r["created_at"]), set: set, then: func(id string, _ bool) error {
			if !done || waits || how.repeat == "none" {
				return nil
			}
			// The next round is a task of its own here. The points of this one
			// come with the list of points.
			row, err := getRow(m.tx, collections["tasks"], id)
			if err != nil || str(row["next_id"]) != "" {
				return err
			}
			if err := m.s.nextTask(m.tx, row); err != nil {
				return err
			}
			_, err = m.tx.Exec("UPDATE tasks SET next_id=? WHERE id=?", row["next_id"], id)
			return err
		}})
		if err != nil {
			return err
		}
	}
	return nil
}

// ---- Budget ----

func (m *mover) money() error {
	list := m.list("budget_accounts")
	sort.SliceStable(list, func(i, j int) bool { return number(list[i]["position"]) < number(list[j]["position"]) })
	for i, r := range list {
		kind := oneOf(map[string]string{"checking": "current", "savings": "savings", "cash": "cash"}, r["kind"], "other")
		if _, err := m.put("accounts", text(r["id"]), map[string]any{"name": text(r["name"]), "type": kind, "opening": centsOf(r["initial_balance"]), "opened": day(r["opening_date"])}, extra{created: m.millis(r["created_at"]) + int64(i)}); err != nil {
			return err
		}
	}
	way := func(r record) string {
		if r["is_expense"] == false {
			return "in"
		}
		return "out"
	}
	for _, r := range m.list("budget_entries") {
		cat, err := m.category(r["category"], way(r))
		if err != nil {
			return err
		}
		if _, err := m.put("transactions", text(r["id"]), map[string]any{"type": way(r), "amount": centsOf(r["amount"]), "category": cat, "title": text(r["description"]), "date": day(r["date"]), "person": m.people[text(r["assigned_to"])], "account": m.row("accounts", r["account_id"])}, extra{created: m.millis(r["created_at"])}); err != nil {
			return err
		}
	}
	for _, r := range m.list("budget_transfers") {
		if _, err := m.put("transactions", text(r["id"]), map[string]any{"type": "move", "amount": centsOf(r["amount"]), "title": text(r["note"]), "date": day(r["date"]), "account": m.row("accounts", r["from_account_id"]), "to_account": m.row("accounts", r["to_account_id"])}, extra{created: m.millis(r["created_at"])}); err != nil {
			return err
		}
	}
	if err := m.limits(); err != nil {
		return err
	}
	if err := m.regular(way); err != nil {
		return err
	}
	return m.kakeibo()
}

// limits: the file has one for each month, here a category has just one.
func (m *mover) limits() error {
	list := m.list("budget_limits")
	sort.SliceStable(list, func(i, j int) bool {
		return whole(list[i]["year"])*12+whole(list[i]["month"]) > whole(list[j]["year"])*12+whole(list[j]["month"])
	})
	seen, older := map[string]bool{}, 0
	for _, r := range list {
		id, err := m.category(r["category"], "out")
		if err != nil {
			return err
		}
		if id == "" || seen[id] {
			older++
			continue
		}
		seen[id] = true
		if _, err := m.tx.Exec("UPDATE budget_categories SET month_limit=? WHERE id=? AND month_limit=0", centsOf(r["monthly_limit"]), id); err != nil {
			return err
		}
	}
	m.remark(older, "Limits of earlier months: {n}. A category has one limit here, the latest was taken.")
	return nil
}

func (m *mover) regular(way func(record) string) error {
	today := m.s.today()
	marks := map[string]map[string]bool{}
	for _, l := range m.list("recurring_expense_logs") {
		id, d := text(l["recurring_expense_id"]), day(l["occurrence_date"])
		if d == "" {
			d = fmt.Sprintf("%04d-%02d", whole(l["year"]), whole(l["month"]))
		}
		if marks[id] == nil {
			marks[id] = map[string]bool{}
		}
		marks[id][d] = l["is_pointed"] != false
	}
	for _, r := range m.list("recurring_expenses") {
		id := text(r["id"])
		cat, err := m.category(r["category"], way(r))
		if err != nil {
			return err
		}
		repeat := oneOf(map[string]string{"daily": "daily", "weekly": "weekly", "yearly": "yearly"}, r["recurrence_frequency"], "monthly")
		every, until := max(int(whole(r["recurrence_interval"])), 1), day(r["recurrence_until"])
		start := mustDay(either(day(r["start_date"]), day(r["created_at"]), today))
		anchor := start.Day()
		if d := int(whole(r["debit_day"])); repeat == "monthly" && d >= 1 && d <= 31 {
			anchor = d
			at := civil(start.Year(), start.Month(), min(d, daysIn(start.Year(), start.Month())))
			if at.Before(start) {
				if at, err = advance(at, "monthly", 1, d); err != nil {
					return err
				}
			}
			start = at
		}
		active := r["is_active"] != false
		var past []string
		next := start
		for next.Format(dateForm) <= today && len(past) < 5000 && (until == "" || next.Format(dateForm) <= until) {
			past = append(past, next.Format(dateForm))
			if next, err = advance(next, repeat, every, anchor); err != nil {
				return err
			}
		}
		over := until != "" && next.Format(dateForm) > until
		v := map[string]any{"type": way(r), "amount": centsOf(r["amount"]), "title": text(r["label"]), "category": cat, "account": m.row("accounts", r["account_id"]), "repeat": repeat, "every": every, "until": until, "paused": !active || over, "next_date": next.Format(dateForm), "anchor_day": anchor}
		mine, err := m.put("regular_payments", id, v, extra{created: m.millis(r["created_at"])})
		if err != nil {
			return err
		}
		if mine == "" {
			continue
		}
		// The dates that have passed are bookings of their own here.
		for _, d := range past {
			mark, marked := marks[id][d]
			if !marked {
				mark, marked = marks[id][d[:7]]
			}
			if !active && !mark {
				continue // nobody knows when it was paused
			}
			var had string
			_ = m.tx.QueryRow("SELECT id FROM transactions WHERE regular=? AND regular_date=?", mine, d).Scan(&had)
			if _, known, err := m.known("transactions", id+"/"+d); err != nil {
				return err
			} else if had != "" && !known {
				continue
			}
			b := map[string]any{"date": d, "regular": mine, "regular_date": d, "checked": marked && mark}
			for _, k := range []string{"type", "amount", "title", "category", "account"} {
				b[k] = v[k]
			}
			if _, err := m.put("transactions", id+"/"+d, b, extra{}); err != nil {
				return err
			}
		}
	}
	return nil
}

func (m *mover) kakeibo() error {
	incomes := map[string]any{}
	for _, r := range m.list("family_members") {
		if c, p := centsOf(r["monthly_income"]), m.people[text(r["id"])]; c > 0 && p != "" {
			incomes[p] = c
		}
	}
	for _, r := range m.list("kakeibo_months") {
		month := fmt.Sprintf("%04d-%02d", whole(r["year"]), whole(r["month"]))
		var had string
		_ = m.tx.QueryRow("SELECT id FROM kakeibo WHERE month=?", month).Scan(&had)
		if _, known, err := m.known("kakeibo", text(r["id"])); err != nil {
			return err
		} else if had != "" && !known {
			continue // filled in here already
		}
		if _, err := m.put("kakeibo", text(r["id"]), map[string]any{"month": month, "goal": centsOf(r["savings_goal"]), "notes": text(r["notes"]), "incomes": incomes}, extra{created: m.millis(r["created_at"])}); err != nil {
			return err
		}
	}
	return nil
}

// ---- Calendar ----

var weekdayCodes = []string{"MO", "TU", "WE", "TH", "FR", "SA", "SU"}

// eventValues turns an event, or the changed date of one, into ours.
func (m *mover) eventValues(r record) map[string]any {
	allDay := r["is_all_day"] == true
	from, to := clock(r["start_time"]), clock(r["end_time"])
	if to == "" || to < from {
		to = from
	}
	if allDay {
		from, to = day(from), day(to)
	}
	minutes, ok := r["reminder_minutes"].([]any)
	if !ok {
		if r["reminder_30min"] == true {
			minutes = append(minutes, 30.0)
		}
		if r["reminder_1hour"] == true {
			minutes = append(minutes, 60.0)
		}
	}
	remind := []any{}
	for _, x := range minutes {
		n := whole(x)
		if allDay {
			n -= 540 // the file counts back from nine in the morning, we from midnight
		}
		remind = append(remind, n)
	}
	return map[string]any{"title": text(r["title"]), "starts": from, "ends": to, "all_day": allDay, "place": text(r["location"]), "notes": join(r["description"], r["notes"]), "people": m.who(r["family_member_ids"]), "color": colorOr(r["color"], ""), "reminders": remind, "file_uid": either(text(r["external_uid"]), text(r["caldav_uid"]))}
}

func (m *mover) events() error {
	exceptions := map[string][]record{}
	for _, x := range m.list("appointment_recurrence_exceptions") {
		id := text(x["appointment_id"])
		exceptions[id] = append(exceptions[id], x)
	}
	for _, r := range m.list("appointments") {
		id := text(r["id"])
		v := m.eventValues(r)
		skip := []any{}
		if f := strings.ToUpper(text(r["recurrence_frequency"])); f != "" && f != "NONE" {
			rule := "FREQ=" + f
			if n := whole(r["recurrence_interval"]); n > 1 {
				rule += ";INTERVAL=" + itoa(n)
			}
			if days, _ := r["recurrence_weekdays"].([]any); f == "WEEKLY" && len(days) > 0 {
				var codes []string
				for _, d := range days {
					if n := whole(d); n >= 1 && n <= 7 {
						codes = append(codes, weekdayCodes[n-1])
					}
				}
				rule += ";BYDAY=" + strings.Join(codes, ",")
			}
			if u := day(r["recurrence_until"]); u != "" {
				rule += ";UNTIL=" + strings.ReplaceAll(u, "-", "")
			}
			v["rule"] = rule
			for _, x := range exceptions[id] {
				if d := day(x["occurrence_date"]); d != "" {
					skip = append(skip, d)
				}
			}
		}
		v["skip"] = skip
		mine, err := m.put("events", id, v, extra{created: m.millis(r["created_at"])})
		if err != nil {
			return err
		}
		if mine == "" {
			continue
		}
		for _, x := range exceptions[id] {
			change, _ := x["override_data"].(map[string]any)
			d := day(x["occurrence_date"])
			if x["exception_type"] != "override" || change == nil || d == "" || v["rule"] == nil {
				continue
			}
			one := record{}
			for k, val := range r {
				one[k] = val
			}
			// The usual times, on that date.
			shift := mustDay(d).Sub(mustDay(day(r["start_time"])))
			for _, k := range []string{"start_time", "end_time"} {
				if t, err := time.Parse(stampForm, clock(r[k])); err == nil {
					one[k] = t.Add(shift).Format(stampForm)
				}
			}
			for k, val := range change {
				one[k] = val
			}
			w := m.eventValues(one)
			w["series"], w["series_date"], w["file_uid"] = mine, d, ""
			if _, err := m.put("events", id+"/"+d, w, extra{created: m.millis(x["created_at"])}); err != nil {
				return err
			}
		}
		// What an event costs stays linked to it, where our kinds of repeat match.
		if p := m.row("transactions", r["linked_budget_entry_id"]); p != "" && v["rule"] == nil {
			if _, err := m.tx.Exec("UPDATE transactions SET event=? WHERE id=? AND event=''", mine, p); err != nil {
				return err
			}
		}
		if p := m.row("regular_payments", r["linked_recurring_expense_id"]); p != "" && v["rule"] != nil {
			if _, _, _, err := moneyRule(str(v["rule"]), str(v["starts"])); err == nil {
				if _, err := m.tx.Exec("UPDATE regular_payments SET event=? WHERE id=? AND event=''", mine, p); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

func (m *mover) weekPlan() error {
	people, skip := map[string][]any{}, map[string][]any{}
	for _, x := range m.list("schedule_entry_members") {
		people[text(x["entry_id"])] = append(people[text(x["entry_id"])], x["family_member_id"])
	}
	for _, x := range m.list("schedule_entry_exceptions") {
		if d := day(x["excluded_date"]); d != "" {
			skip[text(x["entry_id"])] = append(skip[text(x["entry_id"])], d)
		}
	}
	for _, r := range m.list("schedule_entries") {
		id := text(r["id"])
		if people[id] == nil {
			people[id] = []any{r["family_member_id"]}
		}
		every, week := max(whole(r["repeat_weeks"]), 1), either(day(r["repeat_from"]), day(r["created_at"]))
		if every == 1 {
			// It has no start in the file, so it also counts for the weeks before.
			week = either(day(r["repeat_from"]), "2020-01-06")
		}
		weekday := whole(r["day_of_week"])
		if d := day(r["specific_date"]); d != "" {
			every, week = 0, d
			weekday = int64(mustDay(d).Weekday()+6)%7 + 1
		}
		from, to := text(r["start_time"]), text(r["end_time"])
		if len(from) > 5 {
			from = from[:5]
		}
		if len(to) > 5 {
			to = to[:5]
		}
		kind := oneOf(map[string]string{"work": "work", "school": "school", "study": "studies", "activity": "activity"}, r["schedule_type"], "other")
		if _, err := m.put("week_plan", id, map[string]any{"title": text(r["title"]), "type": kind, "people": m.who(people[id]), "days": []any{weekday}, "starts": from, "ends": to, "place": text(r["location"]), "notes": text(r["notes"]), "every": every, "week": week, "skip": skip[id]}, extra{created: m.millis(r["created_at"])}); err != nil {
			return err
		}
	}
	return nil
}

// ---- Points and pocket money ----

func (m *mover) pocket() error {
	worth := 0.0
	for _, r := range m.list("reward_settings") {
		worth = number(r["points_value"]) * 100
	}
	for _, r := range m.list("reward_transactions") {
		person := m.people[text(r["member_id"])]
		if person == "" {
			continue
		}
		n := whole(r["points"])
		kind := oneOf(map[string]string{"earn": "earned", "redeem": "payout"}, r["type"], "bonus")
		v := map[string]any{"person": person, "type": kind, "amount": n, "note": text(r["note"]), "task": m.row("tasks", r["task_id"])}
		if kind == "payout" {
			v["money"] = int64(math.Round(math.Abs(float64(n)) * worth))
		}
		if _, err := m.put("points", text(r["id"]), v, extra{created: m.millis(r["created_at"])}); err != nil {
			return err
		}
	}
	reached := 0
	for _, r := range m.list("reward_goals") {
		person := m.people[text(r["member_id"])]
		if text(r["status"]) != "active" {
			reached++
			continue
		}
		if _, err := m.put("goals", text(r["id"]), map[string]any{"person": person, "name": text(r["title"]), "emoji": text(r["emoji"]), "amount": centsOf(r["target_amount"])}, extra{created: m.millis(r["created_at"])}); err != nil {
			return err
		}
	}
	m.remark(reached, "Goals that are reached already: {n}. Only open ones are kept here.")
	return nil
}

// ---- Shopping and pantry ----

func (m *mover) shopping() error {
	things := func(list, outside string, r record, done bool, created int64) error {
		aisle, err := m.label("shopping", r["category"])
		if err != nil {
			return err
		}
		// The file has the price of one piece, here it is the price of the line.
		price := centsOf(r["price"])
		if n := number(r["quantity"]); n > 0 {
			price = int64(math.Round(number(r["price"]) * n * 100))
		}
		_, err = m.put("shopping_items", outside, map[string]any{"list": list, "name": text(r["name"]), "amount": amountText(r["quantity"], r["unit"]), "aisle": aisle, "price": price, "notes": text(r["notes"]), "done": done}, extra{created: created})
		return err
	}
	if items := m.list("shopping_items"); len(items) > 0 {
		var list string
		_ = m.tx.QueryRow("SELECT id FROM shopping_lists WHERE saved=0 ORDER BY created_at LIMIT 1").Scan(&list)
		if list == "" {
			row, err := m.s.save(m.tx, collections["shopping_lists"], "", map[string]any{"name": say(m.lang, "Groceries")}, nil)
			if err != nil {
				return err
			}
			list = str(row["id"])
		}
		for _, r := range items {
			if err := things(list, text(r["id"]), r, r["is_checked"] == true, m.millis(r["created_at"])); err != nil {
				return err
			}
		}
	}
	for _, r := range m.list("shopping_list_templates") {
		id := text(r["id"])
		list, err := m.put("shopping_lists", id, map[string]any{"name": text(r["name"]), "saved": true}, extra{created: m.millis(r["created_at"])})
		if err != nil {
			return err
		}
		items, _ := r["items"].([]any)
		for i, x := range items {
			if item, _ := x.(map[string]any); list != "" && item != nil {
				if err := things(list, id+"/"+strconv.Itoa(i), item, false, 0); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

func (m *mover) pantry() error {
	places := map[string]string{"fridge": "fridge", "freezer": "freezer", "cupboard": "cupboard"}
	for _, r := range m.list("pantry_items") {
		code := text(r["barcode"])
		if !barcodeForm.MatchString(code) {
			code = ""
		}
		if _, err := m.put("pantry", text(r["id"]), map[string]any{"name": text(r["name"]), "amount": amountText(r["quantity"], r["unit"]), "place": oneOf(places, r["location"], "other"), "use_by": day(r["expires_on"]), "barcode": code, "notes": text(r["notes"])}, extra{created: m.millis(r["created_at"])}); err != nil {
			return err
		}
	}
	return nil
}

// ---- Notes and posts ----

func (m *mover) notes() error {
	names := map[string]string{}
	for _, r := range m.list("family_members") {
		names[strings.ToLower(text(r["name"]))] = m.people[text(r["id"])]
	}
	old := 0
	for _, r := range m.list("family_notes") {
		until := m.millis(r["expires_at"])
		if until > 0 && until <= m.s.now().UnixMilli() {
			old++
			continue
		}
		body, author := text(r["content"]), names[strings.ToLower(text(r["author_name"]))]
		if author == "" && text(r["author_name"]) != "" {
			body += "\n(" + text(r["author_name"]) + ")"
		}
		x := extra{created: m.millis(r["created_at"]), by: author}
		if until > 0 {
			x.set = map[string]any{"until": until, "keep": "day"}
		}
		if _, err := m.put("notes", text(r["id"]), map[string]any{"body": body, "color": oneOf(map[string]string{"yellow": "yellow", "pink": "rose", "blue": "blue", "green": "green", "orange": "yellow"}, r["color"], "white")}, x); err != nil {
			return err
		}
	}
	m.remark(old, "Notes whose time is over: {n}.")
	return nil
}

func (m *mover) posts() error {
	seen := map[string][]any{}
	for _, x := range m.list("family_post_seen") {
		if p := m.accounts[text(x["user_id"])]; p != "" {
			seen[text(x["post_id"])] = append(seen[text(x["post_id"])], p)
		}
	}
	for _, r := range m.list("family_posts") {
		id := text(r["id"])
		pic, err := m.picture(r["image_url"], "posts", text(r["content"]))
		if err != nil {
			return err
		}
		if _, err := m.put("posts", id, map[string]any{"body": text(r["content"]), "picture": pic, "link": text(r["link_url"]), "seen": seen[id]}, extra{created: m.millis(r["created_at"]), by: m.accounts[text(r["author_user_id"])]}); err != nil {
			return err
		}
	}
	return nil
}
