package main

import (
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

// Signing in with one's own identity provider (OpenID Connect), next to the
// password or instead of it. The server's owner sets it up with:
//
//	VA_OIDC_ISSUER, VA_OIDC_ID, VA_OIDC_SECRET   from the provider
//	VA_OIDC_NAME                                 the name on the button
//	VA_OIDC_JOIN=1                               strangers may ask to join this way
//	VA_PASSWORDS=0                               no signing in with a password
//	VA_JOIN=0                                    strangers may not ask to join with a password

func oidcReady() bool   { return os.Getenv("VA_OIDC_ISSUER") != "" && os.Getenv("VA_OIDC_ID") != "" }
func passwordsOn() bool { return !oidcReady() || os.Getenv("VA_PASSWORDS") != "0" }
func joinOn() bool      { return passwordsOn() && os.Getenv("VA_JOIN") != "0" }

func doorOptions() map[string]any {
	o := map[string]any{"passwords": passwordsOn(), "join": joinOn()}
	if oidcReady() {
		o["name"], o["outside_join"] = env("VA_OIDC_NAME", "Single sign-on"), os.Getenv("VA_OIDC_JOIN") == "1"
	}
	return o
}

type provider struct {
	Issuer   string `json:"issuer"`
	Auth     string `json:"authorization_endpoint"`
	Token    string `json:"token_endpoint"`
	UserInfo string `json:"userinfo_endpoint"`
}

func (s *server) provider(r *http.Request) (*provider, error) {
	issuer := strings.TrimRight(os.Getenv("VA_OIDC_ISSUER"), "/")
	var p provider
	l := &link{s: s, kind: "form"}
	if _, err := l.ask(r.Context(), "GET", issuer+"/.well-known/openid-configuration", nil, &p); err != nil {
		return nil, err
	}
	if strings.TrimRight(p.Issuer, "/") != issuer || p.Auth == "" || p.Token == "" {
		return nil, errors.New("the provider describes itself with another address")
	}
	return &p, nil
}

// journey is what has to survive the trip to the provider and back. It
// travels in an encrypted cookie, so the server keeps nothing.
type journey struct {
	State, Nonce, Verifier, For, Invite, App string
	Phone                                    string // the Android app waits for the answer, see phone.go
	Person                                   string // who started it there
	Until                                    int64
	pass                                     string
}

func (s *server) journeyCookie(value string, age int) *http.Cookie {
	return &http.Cookie{Name: "va_journey", Value: value, Path: "/api/outside", HttpOnly: true, SameSite: http.SameSiteLaxMode, Secure: strings.HasPrefix(s.baseURL, "https:"), MaxAge: age}
}

func (s *server) handleOutsideStart(w http.ResponseWriter, r *http.Request, me *person) error {
	q := r.URL.Query()
	j := journey{State: secret(), Nonce: secret(), Verifier: secret(), For: q.Get("for"), Invite: q.Get("invite"), App: q.Get("app"), Phone: q.Get("phone"), Until: s.now().Add(15 * time.Minute).UnixMilli()}
	if j.Phone != "" {
		me = nil // what this browser is signed in as doesn't count
		if t, err := s.openPass("start", q.Get("pass")); err == nil {
			me, j.Person = &person{ID: t.Person}, t.Person
		}
	}
	if !oidcReady() || j.For == "link" && me == nil {
		return s.outsideEnd(w, r, j, "off")
	}
	p, err := s.provider(r)
	if err != nil {
		log.Printf("outside sign-in: %v", err)
		return s.outsideEnd(w, r, j, "unreachable")
	}
	b, _ := json.Marshal(j)
	http.SetCookie(w, s.journeyCookie(s.hide(string(b)), 900))
	sum := sha256.Sum256([]byte(j.Verifier))
	sep := "?"
	if strings.Contains(p.Auth, "?") {
		sep = "&"
	}
	http.Redirect(w, r, p.Auth+sep+url.Values{"client_id": {os.Getenv("VA_OIDC_ID")}, "redirect_uri": {s.baseURL + "/api/outside/back"}, "response_type": {"code"}, "scope": {"openid email profile"}, "state": {j.State}, "nonce": {j.Nonce}, "code_challenge": {b64.EncodeToString(sum[:])}, "code_challenge_method": {"S256"}}.Encode(), http.StatusSeeOther)
	return nil
}

func (s *server) outsideEnd(w http.ResponseWriter, r *http.Request, j journey, result string) error {
	http.SetCookie(w, s.journeyCookie("", -1))
	if j.Phone != "" {
		return s.backToApp(w, r, result, j.pass)
	}
	to := "/"
	if j.App == "calendar" {
		to = "/calendar"
	}
	if result != "" {
		to += "#/outside/" + result
	}
	http.Redirect(w, r, to, http.StatusSeeOther)
	return nil
}

type claims struct {
	Issuer   string `json:"iss"`
	Subject  string `json:"sub"`
	Audience any    `json:"aud"`
	Expires  int64  `json:"exp"`
	Nonce    string `json:"nonce"`
	Email    string `json:"email"`
	Name     string `json:"name"`
	Given    string `json:"given_name"`
}

// readToken takes the claims out of an ID token. Its signature need not be
// checked, because it came straight from the provider over HTTPS (OpenID
// Connect Core 3.1.3.7, number 6); everything else is checked.
func (s *server) readToken(token, nonce string, p *provider) (*claims, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return nil, errors.New("no usable ID token")
	}
	b, err := b64.DecodeString(strings.TrimRight(parts[1], "="))
	if err != nil {
		return nil, err
	}
	var c claims
	if err := json.Unmarshal(b, &c); err != nil {
		return nil, err
	}
	mine := false
	for _, a := range many(c.Audience) {
		mine = mine || a == os.Getenv("VA_OIDC_ID")
	}
	if c.Issuer != p.Issuer || !mine || c.Subject == "" || c.Nonce != nonce || c.Expires < s.now().Unix()-60 {
		return nil, errors.New("the ID token is not for this sign-in")
	}
	return &c, nil
}

func (s *server) handleOutsideBack(w http.ResponseWriter, r *http.Request, me *person) error {
	var j journey
	if c, err := r.Cookie("va_journey"); err == nil {
		if t, err := s.reveal(c.Value); err == nil {
			_ = json.Unmarshal([]byte(t), &j)
		}
	}
	q := r.URL.Query()
	if j.State == "" || j.State != q.Get("state") || j.Until < s.now().UnixMilli() {
		return s.outsideEnd(w, r, j, "expired")
	}
	if q.Get("code") == "" {
		return s.outsideEnd(w, r, j, "cancelled")
	}
	p, err := s.provider(r)
	if err != nil {
		return s.outsideEnd(w, r, j, "unreachable")
	}
	if p.Token != "" && !strings.HasPrefix(p.Token, "https://") && !allowLocal {
		return s.outsideEnd(w, r, j, "failed")
	}
	var t struct {
		ID     string `json:"id_token"`
		Access string `json:"access_token"`
	}
	l := &link{s: s, kind: "form"}
	if _, err := l.ask(r.Context(), "POST", p.Token, url.Values{"grant_type": {"authorization_code"}, "code": {q.Get("code")}, "redirect_uri": {s.baseURL + "/api/outside/back"}, "client_id": {os.Getenv("VA_OIDC_ID")}, "client_secret": {os.Getenv("VA_OIDC_SECRET")}, "code_verifier": {j.Verifier}}, &t); err != nil {
		log.Printf("outside sign-in: %v", err)
		if codeOf(err) != 0 {
			return s.outsideEnd(w, r, j, "failed")
		}
		return s.outsideEnd(w, r, j, "unreachable")
	}
	c, err := s.readToken(t.ID, j.Nonce, p)
	if err != nil {
		log.Printf("outside sign-in: %v", err)
		return s.outsideEnd(w, r, j, "failed")
	}
	if c.Email == "" && p.UserInfo != "" {
		var more claims
		l.token = t.Access
		if _, err := l.ask(r.Context(), "GET", p.UserInfo, nil, &more); err == nil && more.Subject == c.Subject {
			c.Email, c.Name, c.Given = more.Email, more.Name, more.Given
		}
	}
	result, err := s.outsideArrived(w, r, me, &j, c)
	if err != nil {
		return err
	}
	return s.outsideEnd(w, r, j, result)
}

// outsideArrived returns "" when the person is signed in, or a word for what
// the app should say.
func (s *server) outsideArrived(w http.ResponseWriter, r *http.Request, me *person, j *journey, c *claims) (string, error) {
	who := c.Issuer + " " + c.Subject
	var known string
	if err := s.db.QueryRow("SELECT person FROM logins WHERE outside=?", who).Scan(&known); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	enter := func(id string) error {
		if j.Phone == "" {
			return s.startSession(w, r, id)
		}
		// The session is for the app and not for this browser.
		t, err := s.newPass("enter", id, j.Phone)
		if err != nil {
			return err
		}
		j.pass = t
		return nil
	}
	if j.For == "link" {
		if j.Phone != "" {
			me = nil
			if j.Person != "" {
				me = &person{ID: j.Person}
			}
		}
		if me == nil {
			return "expired", nil
		}
		if known != "" && known != me.ID {
			return "taken", nil
		}
		_, err := s.db.Exec("UPDATE logins SET outside=? WHERE person=?", who, me.ID)
		return "linked", err
	}
	if known != "" {
		return "", enter(known)
	}
	email, err := checkEmail(c.Email)
	if err != nil {
		return "no-email", nil
	}
	var used int
	if err := s.db.QueryRow("SELECT count(*) FROM logins WHERE email=?", email).Scan(&used); err != nil {
		return "", err
	}
	if used > 0 {
		// Never join the two by the address alone: whoever controls the
		// address at the provider would get into the family.
		return "used", nil
	}
	if j.Invite != "" {
		r.SetPathValue("token", j.Invite)
		var g *guest
		err := s.inTx(func(tx *sql.Tx) error {
			var err error
			if g, err = s.invited(tx, r); err != nil {
				return err
			}
			if g.email != "" {
				return bad("used")
			}
			if _, err = tx.Exec("INSERT INTO logins(person,email,hash,outside) VALUES(?,?,'',?)", g.id, email, who); err != nil {
				return err
			}
			_, err = tx.Exec("DELETE FROM invites WHERE person=?", g.id)
			return err
		})
		var u *userError
		if errors.As(err, &u) {
			return "invite-over", nil
		} else if err != nil {
			return "", err
		}
		s.changed("people")
		return "", enter(g.id)
	}
	if os.Getenv("VA_OIDC_JOIN") != "1" {
		return "closed", nil
	}
	name := c.Given
	if name == "" {
		name = c.Name
	}
	if name = short(name, 100); name == "" {
		name, _, _ = strings.Cut(email, "@")
	}
	var had, waiting int
	if err := s.db.QueryRow("SELECT (SELECT count(*) FROM requests WHERE email=?), (SELECT count(*) FROM requests WHERE refused=0)", email).Scan(&had, &waiting); err != nil {
		return "", err
	}
	if had == 0 && waiting < 10 {
		if _, err := s.db.Exec("INSERT INTO requests(id,name,email,hash,outside,at) VALUES(?,?,?,'',?,?)", newID(), name, email, who, s.now().UnixMilli()); err != nil {
			return "", err
		}
		s.changed("requests")
		s.notify(note{Title: said("{name} would like to join", "name", name), Body: said("Accept or refuse on the Family page."), Open: "/#/family", Tag: "request"}, "family", s.parents())
	}
	return "asked", nil
}

func (s *server) handleUnlink(w http.ResponseWriter, _ *http.Request, me *person) error {
	var hash string
	if err := s.db.QueryRow("SELECT hash FROM logins WHERE person=?", me.ID).Scan(&hash); err != nil {
		return err
	}
	if hash == "" || !passwordsOn() {
		return bad("Set a password first. Otherwise you could not sign in any more.")
	}
	if _, err := s.db.Exec("UPDATE logins SET outside='' WHERE person=?", me.ID); err != nil {
		return err
	}
	return reply(w, map[string]any{"ok": true})
}

// detach is for the owner of the server: the person signs in with a new
// password afterwards.
func (s *server) detach(email string) error {
	var id string
	if err := s.db.QueryRow("SELECT person FROM logins WHERE email=?", strings.TrimSpace(email)).Scan(&id); err != nil {
		return errors.New("nobody signs in with " + email)
	}
	if _, err := s.db.Exec("UPDATE logins SET outside='' WHERE person=?", id); err != nil {
		return err
	}
	if err := s.signOutAll(id, ""); err != nil {
		return err
	}
	link, err := s.invite(id)
	if err == nil {
		fmt.Println("Done. If there is no password yet, this link sets one (7 days, once):")
		fmt.Println(link)
	}
	return err
}
