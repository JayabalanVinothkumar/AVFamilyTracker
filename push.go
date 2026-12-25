package main

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"io"
	"log"
	"math/big"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Notifications follow the open Web Push standards (RFC 8030, 8188, 8291 and
// 8292), which iPhones, Android phones and computers all understand. The text
// is encrypted for one phone; Apple or Google only pass it on.

type note struct {
	Title, Body line
	Open        string // where a tap leads
	Tag         string // a newer note with the same tag replaces the old one
	mark        string // of a reminder, see remindersBetween
}

type phone struct{ endpoint, p256dh, auth, app string }

type pusher struct {
	key    *ecdsa.PrivateKey
	public string
	client *http.Client
	queue  chan pushJob
}

type pushJob struct {
	to   phone
	body []byte
}

var b64 = base64.RawURLEncoding

func (s *server) startPush(allowLocal bool) error {
	stored := s.setting("push_key")
	if stored == "" {
		k, err := ecdh.P256().GenerateKey(rand.Reader)
		if err != nil {
			return err
		}
		stored = b64.EncodeToString(k.Bytes())
		if err := setSetting(s.db, "push_key", stored); err != nil {
			return err
		}
	}
	raw, err := b64.DecodeString(stored)
	if err != nil {
		return err
	}
	k, err := ecdh.P256().NewPrivateKey(raw)
	if err != nil {
		return err
	}
	pub := k.PublicKey().Bytes()
	s.push.public = b64.EncodeToString(pub)
	s.push.key = &ecdsa.PrivateKey{D: new(big.Int).SetBytes(raw), PublicKey: ecdsa.PublicKey{Curve: elliptic.P256(), X: new(big.Int).SetBytes(pub[1:33]), Y: new(big.Int).SetBytes(pub[33:])}}
	s.push.client = outsideClient(allowLocal)
	s.connect = outsideClient(allowLocal || privateNetwork)
	s.connect.Timeout = 3 * time.Minute // a model at home thinks slowly; most calls end earlier by their context
	s.push.queue = make(chan pushJob, 500)
	for range 3 {
		go func() {
			for j := range s.push.queue {
				s.deliver(j)
			}
		}()
	}
	return nil
}

// seal encrypts a message for one phone.
func seal(to phone, text []byte) ([]byte, error) {
	theirs, err := b64.DecodeString(to.p256dh)
	if err != nil {
		return nil, err
	}
	auth, err := b64.DecodeString(to.auth)
	if err != nil {
		return nil, err
	}
	them, err := ecdh.P256().NewPublicKey(theirs)
	if err != nil {
		return nil, err
	}
	mine, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	salt := make([]byte, 16)
	rand.Read(salt)
	return sealWith(mine, them, auth, salt, text)
}

func sealWith(mine *ecdh.PrivateKey, them *ecdh.PublicKey, auth, salt, text []byte) ([]byte, error) {
	shared, err := mine.ECDH(them)
	if err != nil {
		return nil, err
	}
	me := mine.PublicKey().Bytes()
	info := "WebPush: info\x00" + string(them.Bytes()) + string(me)
	ikm, err := hkdf.Key(sha256.New, shared, auth, info, 32)
	if err != nil {
		return nil, err
	}
	key, err := hkdf.Key(sha256.New, ikm, salt, "Content-Encoding: aes128gcm\x00", 16)
	if err != nil {
		return nil, err
	}
	nonce, err := hkdf.Key(sha256.New, ikm, salt, "Content-Encoding: nonce\x00", 12)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	out := append([]byte{}, salt...)
	out = binary.BigEndian.AppendUint32(out, 4096)
	out = append(out, byte(len(me)))
	out = append(out, me...)
	return gcm.Seal(out, nonce, append(append([]byte{}, text...), 2), nil), nil
}

// passFor proves to the phone maker's server that the message is from us.
func (s *server) passFor(endpoint string) (string, error) {
	u, err := url.Parse(endpoint)
	if err != nil {
		return "", err
	}
	claims, _ := json.Marshal(map[string]any{"aud": u.Scheme + "://" + u.Host, "exp": time.Now().Add(12 * time.Hour).Unix(), "sub": s.baseURL})
	msg := b64.EncodeToString([]byte(`{"typ":"JWT","alg":"ES256"}`)) + "." + b64.EncodeToString(claims)
	sum := sha256.Sum256([]byte(msg))
	r, v, err := ecdsa.Sign(rand.Reader, s.push.key, sum[:])
	if err != nil {
		return "", err
	}
	sig := make([]byte, 64)
	r.FillBytes(sig[:32])
	v.FillBytes(sig[32:])
	return "vapid t=" + msg + "." + b64.EncodeToString(sig) + ", k=" + s.push.public, nil
}

func (s *server) deliver(j pushJob) {
	for try, wait := range []time.Duration{0, 5 * time.Second, 30 * time.Second} {
		time.Sleep(wait)
		code, err := s.deliverOnce(j)
		switch {
		case err == nil && code < 300:
			return
		case code == 404 || code == 410:
			// The app was removed from that phone, or notifications were turned off.
			_, _ = s.db.Exec("DELETE FROM phones WHERE endpoint=?", j.to.endpoint)
			return
		case err == nil && code < 500 && code != 429:
			log.Printf("notification refused with code %d", code)
			return
		}
		if try == 2 {
			log.Printf("notification not delivered: code %d, %v", code, err)
		}
	}
}

func (s *server) deliverOnce(j pushJob) (int, error) {
	body, err := seal(j.to, j.body)
	if err != nil {
		return 400, nil
	}
	req, err := http.NewRequest("POST", j.to.endpoint, bytes.NewReader(body))
	if err != nil {
		return 400, nil
	}
	pass, err := s.passFor(j.to.endpoint)
	if err != nil {
		return 0, err
	}
	req.Header.Set("Authorization", pass)
	req.Header.Set("Content-Encoding", "aes128gcm")
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("TTL", "7200")
	req.Header.Set("Urgency", "high")
	resp, err := s.push.client.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	return resp.StatusCode, nil
}

// notify sends a note to the phones of these people, if they want that topic.
// Phones that only have the calendar app get only what is about events.
func (s *server) notify(n note, topic string, people []string) {
	for _, p := range people {
		lang := s.languageOf(p)
		title, text := n.Title(lang), n.Body(lang)
		if topic != "test" {
			// Fails for people without a sign-in, who have no list either.
			_, _ = s.db.Exec("INSERT INTO news(id,person,title,body,open,at,topic,mark) VALUES(?,?,?,?,?,?,?,?)", newID(), p, title, text, n.Open, s.now().UnixMilli(), topic, n.mark)
			s.changed("news")
		}
		rows, err := s.db.Query("SELECT f.endpoint,f.p256dh,f.auth,f.app,l.wants FROM phones f JOIN logins l ON l.person=f.person WHERE f.person=?", p)
		if err != nil {
			log.Printf("notify: %v", err)
			return
		}
		for rows.Next() {
			var f phone
			var wants string
			if err := rows.Scan(&f.endpoint, &f.p256dh, &f.auth, &f.app, &wants); err != nil {
				log.Printf("notify: %v", err)
				break
			}
			if topic != "test" && (!wantsTopic(wants, topic) || f.app == "calendar" && topic != "events") {
				continue
			}
			open := n.Open
			if f.app == "calendar" {
				open = "/calendar" + strings.TrimPrefix(n.Open, "/") // stay in that app
			}
			body, _ := json.Marshal(map[string]string{"title": title, "body": text, "open": open, "tag": n.Tag})
			select {
			case s.push.queue <- pushJob{f, body}:
			default:
				log.Print("too many notifications waiting, one was dropped")
			}
		}
		rows.Close()
	}
}

func wantsTopic(wants, topic string) bool {
	m := map[string]bool{}
	_ = json.Unmarshal([]byte(wants), &m)
	v, set := m[topic]
	return v || !set
}

// notifyOnce sends a note a single time, also across restarts.
func (s *server) notifyOnce(key string, n note, topic string, people []string) {
	res, err := s.db.Exec("INSERT OR IGNORE INTO sent(what,at) VALUES(?,?)", key, s.now().UnixMilli())
	if err != nil {
		log.Printf("notify: %v", err)
		return
	}
	if k, _ := res.RowsAffected(); k == 1 {
		n.mark = key
		s.notify(n, topic, people)
	}
}

func (s *server) signedUp(where string) []string {
	var out []string
	rows, err := s.db.Query("SELECT p.id FROM people p JOIN logins l ON l.person=p.id " + where)
	if err != nil {
		return nil
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		if rows.Scan(&id) == nil {
			out = append(out, id)
		}
	}
	return out
}

func (s *server) parents() []string  { return s.signedUp("WHERE p.role='parent'") }
func (s *server) everyone() []string { return s.signedUp("") }

// ---- Addresses ----

func (s *server) handleNotifications(w http.ResponseWriter, r *http.Request, me *person) error {
	var wants string
	if err := s.db.QueryRow("SELECT wants FROM logins WHERE person=?", me.ID).Scan(&wants); err != nil {
		return err
	}
	out := map[string]bool{}
	for _, t := range []string{"events", "tasks", "birthdays", "money", "posts", "family"} {
		out[t] = wantsTopic(wants, t)
	}
	var n int
	if err := s.db.QueryRow("SELECT count(*) FROM phones WHERE person=?", me.ID).Scan(&n); err != nil {
		return err
	}
	return reply(w, map[string]any{"key": s.push.public, "wants": out, "phones": n})
}

func (s *server) handleNotificationsWants(w http.ResponseWriter, r *http.Request, me *person) error {
	var in map[string]bool
	if err := readJSON(r, &in); err != nil {
		return err
	}
	if len(in) > 20 {
		return bad("Too many topics.")
	}
	b, _ := json.Marshal(in)
	if _, err := s.db.Exec("UPDATE logins SET wants=? WHERE person=?", string(b), me.ID); err != nil {
		return err
	}
	return reply(w, map[string]any{"ok": true})
}

func (s *server) handleNotificationsOn(w http.ResponseWriter, r *http.Request, me *person) error {
	var in struct {
		Endpoint string
		Keys     struct{ P256dh, Auth string }
		App      string
	}
	if err := readJSON(r, &in); err != nil {
		return err
	}
	u, err := url.Parse(in.Endpoint)
	if err != nil || u.Host == "" || u.Scheme != "https" && !allowLocal || len(in.Endpoint) > 2000 {
		return bad("This phone gave no usable address for notifications.")
	}
	f := phone{in.Endpoint, in.Keys.P256dh, in.Keys.Auth, "family"}
	if in.App == "calendar" {
		f.app = "calendar"
	}
	if _, err := seal(f, []byte("x")); err != nil {
		return bad("This phone gave no usable key for notifications.")
	}
	_, err = s.db.Exec("INSERT INTO phones(endpoint,person,session,p256dh,auth,app) VALUES(?,?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET person=excluded.person, session=excluded.session, p256dh=excluded.p256dh, auth=excluded.auth, app=excluded.app", f.endpoint, me.ID, me.token, f.p256dh, f.auth, f.app)
	if err != nil {
		return err
	}
	return reply(w, map[string]any{"ok": true})
}

func (s *server) handleNotificationsOff(w http.ResponseWriter, r *http.Request, me *person) error {
	var in struct{ Endpoint string }
	if err := readJSON(r, &in); err != nil {
		return err
	}
	if _, err := s.db.Exec("DELETE FROM phones WHERE endpoint=? AND person=?", in.Endpoint, me.ID); err != nil {
		return err
	}
	return reply(w, map[string]any{"ok": true})
}

func (s *server) handleNotificationsTest(w http.ResponseWriter, _ *http.Request, me *person) error {
	key := "test/" + me.ID
	if s.tries.blocked(s.now(), key, 10) {
		return errTooMany
	}
	s.tries.add(s.now(), key)
	var n int
	if err := s.db.QueryRow("SELECT count(*) FROM phones WHERE person=?", me.ID).Scan(&n); err != nil {
		return err
	}
	if n == 0 {
		return bad("Turn on notifications on a phone first.")
	}
	s.notify(note{Title: said("Notifications work"), Body: said("Sent to you, {name}, from VA Family.", "name", me.Name), Open: "/", Tag: "test"}, "test", []string{me.ID})
	return reply(w, map[string]any{"ok": true})
}
