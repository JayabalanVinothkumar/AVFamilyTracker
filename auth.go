package main

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/mail"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/argon2"
)

type person struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Role    string `json:"role"`
	Email   string `json:"email"`
	token   string
	program bool // an access key, not a person
}

func (p *person) parent() bool { return p != nil && p.Role == "parent" }

// ---- Passwords ----

func (s *server) hash(password string, salt []byte) string {
	s.hashing <- struct{}{}
	defer func() { <-s.hashing }()
	if salt == nil {
		salt = make([]byte, 16)
		rand.Read(salt)
	}
	key := argon2.IDKey([]byte(password), salt, 2, 19*1024, 1, 32)
	return "argon2id$" + base64.RawStdEncoding.EncodeToString(salt) + "$" + base64.RawStdEncoding.EncodeToString(key)
}

func (s *server) passwordFits(password, stored string) bool {
	parts := strings.Split(stored, "$")
	if len(parts) != 3 {
		return false
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[1])
	if err != nil || len(salt) == 0 {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(s.hash(password, salt)), []byte(stored)) == 1
}

func checkPassword(p string) error {
	if len([]rune(p)) < 10 {
		return bad("Use at least 10 characters for the password.")
	}
	if len(p) > 200 {
		return bad("That password is too long.")
	}
	return nil
}

func checkEmail(e string) (string, error) {
	e = strings.ToLower(strings.TrimSpace(e))
	a, err := mail.ParseAddress(e)
	if err != nil || a.Address != e || len(e) > 200 {
		return "", bad("Check the e-mail address.")
	}
	return e, nil
}

// ---- Too many attempts ----

type limiter struct {
	sync.Mutex
	seen map[string][]time.Time
}

func (l *limiter) blocked(now time.Time, key string, most int) bool {
	l.Lock()
	defer l.Unlock()
	var recent []time.Time
	for _, t := range l.seen[key] {
		if now.Sub(t) < 15*time.Minute {
			recent = append(recent, t)
		}
	}
	if len(recent) == 0 {
		delete(l.seen, key)
	} else {
		l.seen[key] = recent
	}
	return len(recent) >= most
}

func (l *limiter) add(now time.Time, keys ...string) {
	l.Lock()
	defer l.Unlock()
	if l.seen == nil || len(l.seen) > 20000 {
		l.seen = map[string][]time.Time{}
	}
	for _, k := range keys {
		l.seen[k] = append(l.seen[k], now)
	}
}

var errTooMany = &userError{429, "Too many attempts. Wait 15 minutes and try again."}

// ---- Sessions ----

const sessionDays = 400 // the longest a phone keeps a cookie

func secret() string {
	b := make([]byte, 32)
	rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

// digest is what the database keeps of a token, so that a stolen backup does
// not let anyone in.
func digest(token string) string {
	h := sha256.Sum256([]byte(token))
	return hex.EncodeToString(h[:])
}

func (s *server) cookie(value string, days int) *http.Cookie {
	c := &http.Cookie{Name: "va_family", Value: value, Path: "/", HttpOnly: true, SameSite: http.SameSiteLaxMode, Secure: strings.HasPrefix(s.baseURL, "https:"), MaxAge: days * 86400}
	if days == 0 {
		c.MaxAge = -1
	}
	return c
}

func deviceName(agent string) string {
	for _, d := range [][2]string{{"iPhone", "iPhone"}, {"iPad", "iPad"}, {"Android", "Android"}, {"Macintosh", "Mac"}, {"Windows", "Windows PC"}, {"Linux", "Linux PC"}} {
		if strings.Contains(agent, d[0]) {
			return d[1]
		}
	}
	return "Other device"
}

func (s *server) startSession(w http.ResponseWriter, r *http.Request, person string) error {
	token := secret()
	now := s.now().UnixMilli()
	if _, err := s.db.Exec("INSERT INTO sessions(token,person,device,created_at,seen_at) VALUES(?,?,?,?,?)", digest(token), person, deviceName(r.UserAgent()), now, now); err != nil {
		return err
	}
	http.SetCookie(w, s.cookie(token, sessionDays))
	return nil
}

func (s *server) whoIs(w http.ResponseWriter, r *http.Request) (*person, error) {
	c, err := r.Cookie("va_family")
	if err != nil || c.Value == "" {
		return nil, nil
	}
	p := &person{token: digest(c.Value)}
	var seen int64
	err = s.db.QueryRow("SELECT p.id,p.name,p.role,l.email,x.seen_at FROM sessions x JOIN logins l ON l.person=x.person JOIN people p ON p.id=x.person WHERE x.token=?", p.token).Scan(&p.ID, &p.Name, &p.Role, &p.Email, &seen)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	} else if err != nil {
		return nil, err
	}
	now := s.now()
	age := now.Sub(time.UnixMilli(seen))
	if age > sessionDays*24*time.Hour {
		return nil, nil
	}
	if age > 24*time.Hour && w != nil {
		if _, err := s.db.Exec("UPDATE sessions SET seen_at=? WHERE token=?", now.UnixMilli(), p.token); err != nil {
			return nil, err
		}
		http.SetCookie(w, s.cookie(c.Value, sessionDays))
	}
	return p, nil
}

func (s *server) handleHello(w http.ResponseWriter, r *http.Request, me *person) error {
	out := map[string]any{"version": s.version, "release": appVersion, "today": s.today()}
	if me == nil {
		var n int
		if err := s.db.QueryRow("SELECT count(*) FROM logins").Scan(&n); err != nil {
			return err
		}
		out["empty"], out["mail"], out["door"] = n == 0, mailReady(), doorOptions()
		return reply(w, out)
	}
	out["me"], out["family_name"], out["zone"], out["family"], out["prefs"], out["mail"] = me, s.setting("family_name"), s.home().String(), s.familySettings(), s.prefs(me.ID), mailReady()
	var unread int
	_ = s.db.QueryRow("SELECT count(*) FROM news WHERE person=? AND read=0", me.ID).Scan(&unread)
	out["news"] = unread
	connected := []string{}
	if rows, err := s.db.Query("SELECT kind FROM connections"); err == nil {
		for kind := ""; rows.Next(); {
			if rows.Scan(&kind) == nil {
				connected = append(connected, kind)
			}
		}
		rows.Close()
	}
	out["connected"] = connected
	out["helper"], out["door"] = s.helperOn(), doorOptions()
	var hash, outside string
	_ = s.db.QueryRow("SELECT hash,outside FROM logins WHERE person=?", me.ID).Scan(&hash, &outside)
	out["has_password"], out["linked"] = hash != "", outside != ""
	if me.parent() {
		out["backup"] = s.backupState()
	}
	return reply(w, out)
}

// ---- First person, sign-in, sign-out ----

// setupCode is shown on the server only, so nobody who finds the address
// first can take the app over.
func (s *server) setupCode() (string, error) {
	if c := s.setting("setup_code"); c != "" {
		return c, nil
	}
	const letters = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
	b := make([]byte, 10)
	rand.Read(b)
	for i := range b {
		b[i] = letters[int(b[i])%len(letters)]
	}
	c := string(b[:5]) + "-" + string(b[5:])
	return c, setSetting(s.db, "setup_code", c)
}

func (s *server) handleSetup(w http.ResponseWriter, r *http.Request, _ *person) error {
	var in struct{ Code, Family, Name, Email, Password, Language string }
	if err := readJSON(r, &in); err != nil {
		return err
	}
	ip := "setup/" + clientIP(r)
	if s.tries.blocked(s.now(), ip, 10) {
		return errTooMany
	}
	want, err := s.setupCode()
	if err != nil {
		return err
	}
	got := strings.ToUpper(strings.TrimSpace(in.Code))
	if subtle.ConstantTimeCompare([]byte(got), []byte(want)) != 1 {
		s.tries.add(s.now(), ip)
		return bad("That setup code is not right. It is shown on the server.")
	}
	email, err := checkEmail(in.Email)
	if err != nil {
		return err
	}
	if err := checkPassword(in.Password); err != nil {
		return err
	}
	hash := s.hash(in.Password, nil)
	lang := pickLanguage(in.Language) // the first categories are in it
	var id string
	err = s.inTx(func(tx *sql.Tx) error {
		var n int
		if err := tx.QueryRow("SELECT count(*) FROM logins").Scan(&n); err != nil {
			return err
		}
		if n > 0 {
			return &userError{403, "The family already exists. Ask a parent for an invite link."}
		}
		row, err := s.save(tx, collections["people"], "", map[string]any{"name": in.Name, "role": "parent", "color": "#E8476A"}, nil)
		if err != nil {
			return err
		}
		id = str(row["id"])
		if strings.TrimSpace(in.Family) == "" {
			in.Family = say(lang, "Our family")
		}
		if err := setSetting(tx, "family_name", strings.TrimSpace(in.Family)); err != nil {
			return err
		}
		if _, err := s.save(tx, collections["shopping_lists"], "", map[string]any{"name": say(lang, "Groceries")}, nil); err != nil {
			return err
		}
		if _, err := s.save(tx, collections["accounts"], "", map[string]any{"name": say(lang, "Bank account"), "opened": s.today()[:8] + "01"}, nil); err != nil {
			return err
		}
		for _, c := range []string{"Groceries/needs", "Housing/needs", "Home/needs", "Children/needs", "Transport/needs", "Health/needs", "Insurance/needs", "Subscriptions/wants", "Eating out/wants", "Fun/wants", "Clothes/wants", "Books and culture/culture", "Travel/wants", "Other/unexpected"} {
			name, area, _ := strings.Cut(c, "/")
			if _, err := s.save(tx, collections["budget_categories"], "", map[string]any{"name": say(lang, name), "area": area}, nil); err != nil {
				return err
			}
		}
		for _, c := range []string{"Salary", "Other income"} {
			if _, err := s.save(tx, collections["budget_categories"], "", map[string]any{"name": say(lang, c), "type": "in"}, nil); err != nil {
				return err
			}
		}
		if err := s.seedLabels(tx, lang); err != nil {
			return err
		}
		if err := setSetting(tx, "language", lang); err != nil {
			return err
		}
		_, err = tx.Exec("INSERT INTO logins(person,email,hash) VALUES(?,?,?)", id, email, hash)
		return err
	})
	if err != nil {
		return err
	}
	if err := s.startSession(w, r, id); err != nil {
		return err
	}
	return reply(w, map[string]any{"ok": true})
}

func (s *server) handleSignIn(w http.ResponseWriter, r *http.Request, _ *person) error {
	var in struct{ Email, Password string }
	if err := readJSON(r, &in); err != nil {
		return err
	}
	if !passwordsOn() {
		return bad("Passwords are turned off here. Use the other button.")
	}
	email := strings.ToLower(strings.TrimSpace(in.Email))
	ip := clientIP(r)
	pair, all := "in/"+ip+"/"+digest(email), "in/"+ip
	if s.tries.blocked(s.now(), pair, 8) || s.tries.blocked(s.now(), all, 40) {
		return errTooMany
	}
	// Counted before the slow check, so parallel attempts don't slip through.
	s.tries.add(s.now(), pair, all)
	var id, hash string
	err := s.db.QueryRow("SELECT person,hash FROM logins WHERE email=?", email).Scan(&id, &hash)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if len(in.Password) > 200 {
		in.Password = ""
	}
	if id == "" {
		s.hash(in.Password, nil) // take the same time as for a known address
	}
	if id == "" {
		var asked string
		var refused bool
		if s.db.QueryRow("SELECT hash,refused FROM requests WHERE email=?", email).Scan(&asked, &refused) == nil && s.passwordFits(in.Password, asked) {
			if refused {
				return bad("Your request to join was refused.")
			}
			return bad("A parent has not answered your request yet.")
		}
	}
	if id == "" || !s.passwordFits(in.Password, hash) {
		return &userError{400, "E-mail or password is not right."}
	}
	s.tries.Lock()
	delete(s.tries.seen, pair)
	s.tries.Unlock()
	if err := s.startSession(w, r, id); err != nil {
		return err
	}
	return reply(w, map[string]any{"ok": true})
}

func (s *server) handleSignOut(w http.ResponseWriter, _ *http.Request, me *person) error {
	if _, err := s.db.Exec("DELETE FROM phones WHERE session=?", me.token); err != nil {
		return err
	}
	if _, err := s.db.Exec("DELETE FROM sessions WHERE token=?", me.token); err != nil {
		return err
	}
	http.SetCookie(w, s.cookie("", 0))
	return reply(w, map[string]any{"ok": true})
}

func (s *server) signOutAll(person, except string) error {
	if _, err := s.db.Exec("DELETE FROM phones WHERE person=? AND session<>?", person, except); err != nil {
		return err
	}
	_, err := s.db.Exec("DELETE FROM sessions WHERE person=? AND token<>?", person, except)
	return err
}

func (s *server) handleSignOutEverywhere(w http.ResponseWriter, _ *http.Request, me *person) error {
	if err := s.signOutAll(me.ID, ""); err != nil {
		return err
	}
	http.SetCookie(w, s.cookie("", 0))
	return reply(w, map[string]any{"ok": true})
}

func (s *server) handlePassword(w http.ResponseWriter, r *http.Request, me *person) error {
	var in struct{ Old, New string }
	if err := readJSON(r, &in); err != nil {
		return err
	}
	key := "password/" + me.ID
	if s.tries.blocked(s.now(), key, 8) {
		return errTooMany
	}
	s.tries.add(s.now(), key)
	var hash string
	if err := s.db.QueryRow("SELECT hash FROM logins WHERE person=?", me.ID).Scan(&hash); err != nil {
		return err
	}
	if hash != "" && (len(in.Old) > 200 || !s.passwordFits(in.Old, hash)) {
		return bad("The current password is not right.")
	}
	if err := checkPassword(in.New); err != nil {
		return err
	}
	if _, err := s.db.Exec("UPDATE logins SET hash=? WHERE person=?", s.hash(in.New, nil), me.ID); err != nil {
		return err
	}
	if err := s.signOutAll(me.ID, me.token); err != nil {
		return err
	}
	return reply(w, map[string]any{"ok": true})
}

// ---- Invites ----

// addLogins tells the family page who can sign in.
func (s *server) addLogins(people []map[string]any) error {
	rows, err := s.db.Query("SELECT person,email FROM logins")
	if err != nil {
		return err
	}
	defer rows.Close()
	emails := map[string]string{}
	for rows.Next() {
		var p, e string
		if err := rows.Scan(&p, &e); err != nil {
			return err
		}
		emails[p] = e
	}
	for _, p := range people {
		p["email"] = emails[str(p["id"])]
	}
	return rows.Err()
}

// handleInvite makes a link for a person without a sign-in. For someone who
// already has one, the same link sets a new password.
func (s *server) handleInvite(w http.ResponseWriter, r *http.Request, me *person) error {
	var in struct{ Email string }
	if err := readJSON(r, &in); err != nil {
		return err
	}
	id := r.PathValue("id")
	if _, err := getRow(s.db, collections["people"], id); err != nil {
		return err
	}
	link, err := s.inviteFor(id, 7*24*time.Hour, me.ID)
	if err != nil {
		return err
	}
	sent := false
	if in.Email != "" && mailReady() {
		email, err := checkEmail(in.Email)
		if err != nil {
			return err
		}
		lang := s.languageOf(me.ID)
		err = s.sendMail(email, lang, say(lang, "{name} invites you to the family app", "name", me.Name), say(lang, "{name} invites you to {family}. There you share calendar, tasks, shopping and more. The link works once, for seven days.", "name", me.Name, "family", s.setting("family_name")), link)
		if sent = err == nil; err != nil {
			log.Printf("e-mail: %v", err) // the link is shown, so nothing is lost
		}
	}
	return reply(w, map[string]any{"link": link, "sent": sent})
}

func (s *server) invite(person string) (string, error) {
	return s.inviteFor(person, 7*24*time.Hour, "")
}

func (s *server) inviteFor(person string, valid time.Duration, by string) (string, error) {
	token := secret()
	err := s.inTx(func(tx *sql.Tx) error {
		if _, err := tx.Exec("DELETE FROM invites WHERE person=? OR expires_at<?", person, s.now().UnixMilli()); err != nil {
			return err
		}
		_, err := tx.Exec("INSERT INTO invites(token,person,inviter,expires_at) VALUES(?,?,?,?)", digest(token), person, by, s.now().Add(valid).UnixMilli())
		return err
	})
	return s.baseURL + "/invite/#" + token, err
}

type guest struct {
	id, name, email, by string
	until               int64
}

func (s *server) invited(q querier, r *http.Request) (*guest, error) {
	ip := "invite/" + clientIP(r)
	if s.tries.blocked(s.now(), ip, 20) {
		return nil, errTooMany
	}
	g := &guest{}
	err := q.QueryRow("SELECT p.id,p.name,coalesce(l.email,''),i.expires_at,coalesce((SELECT name FROM people WHERE id=i.inviter),'') FROM invites i JOIN people p ON p.id=i.person LEFT JOIN logins l ON l.person=p.id WHERE i.token=? AND i.expires_at>?", digest(r.PathValue("token")), s.now().UnixMilli()).Scan(&g.id, &g.name, &g.email, &g.until, &g.by)
	if errors.Is(err, sql.ErrNoRows) {
		s.tries.add(s.now(), ip)
		return nil, &userError{404, "This link was already used or is too old. Ask a parent for a new one."}
	}
	return g, err
}

func (s *server) handleInviteInfo(w http.ResponseWriter, r *http.Request, _ *person) error {
	g, err := s.invited(s.db, r)
	if err != nil {
		return err
	}
	return reply(w, map[string]any{"name": g.name, "email": g.email, "family_name": s.setting("family_name"), "until": g.until, "by": g.by})
}

func (s *server) handleInviteAccept(w http.ResponseWriter, r *http.Request, _ *person) error {
	var in struct{ Email, Password string }
	if err := readJSON(r, &in); err != nil {
		return err
	}
	if !passwordsOn() {
		return bad("Passwords are turned off here. Use the other button.")
	}
	if err := checkPassword(in.Password); err != nil {
		return err
	}
	if _, err := s.invited(s.db, r); err != nil {
		return err // before the slow part
	}
	hash := s.hash(in.Password, nil)
	var g *guest
	err := s.inTx(func(tx *sql.Tx) error {
		var err error
		if g, err = s.invited(tx, r); err != nil {
			return err
		}
		if g.email != "" {
			_, err = tx.Exec("UPDATE logins SET hash=? WHERE person=?", hash, g.id)
		} else {
			var email string
			if email, err = checkEmail(in.Email); err != nil {
				return err
			}
			var n int
			if err = tx.QueryRow("SELECT count(*) FROM logins WHERE email=?", email).Scan(&n); err == nil && n > 0 {
				return bad("Someone in the family already uses that e-mail address.")
			}
			if err == nil {
				_, err = tx.Exec("INSERT INTO logins(person,email,hash) VALUES(?,?,?)", g.id, email, hash)
			}
		}
		if err != nil {
			return err
		}
		_, err = tx.Exec("DELETE FROM invites WHERE person=?", g.id)
		return err
	})
	if err != nil {
		return err
	}
	if err := s.signOutAll(g.id, ""); err != nil {
		return err
	}
	if err := s.startSession(w, r, g.id); err != nil {
		return err
	}
	s.changed("people")
	return reply(w, map[string]any{"ok": true})
}

// resetLink is the way back in when both parents forgot their password. It
// can only be made on the server itself.
func (s *server) resetLink(email string) (string, error) {
	var id string
	err := s.db.QueryRow("SELECT person FROM logins WHERE email=?", strings.TrimSpace(email)).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", fmt.Errorf("nobody signs in with %s", email)
	} else if err != nil {
		return "", err
	}
	return s.invite(id)
}
