package main

import (
	"crypto/tls"
	"database/sql"
	"encoding/base64"
	"errors"
	"html"
	"log"
	"mime"
	"net"
	"net/http"
	"net/mail"
	"net/smtp"
	"os"
	"strings"
	"time"
)

// E-mail is optional. Without VA_SMTP_HOST the app does everything else and
// says that links have to be passed on by hand.

func mailReady() bool { return os.Getenv("VA_SMTP_HOST") != "" && os.Getenv("VA_SMTP_FROM") != "" }

func (s *server) mailLater(to, lang, subject, text, link string) {
	if !mailReady() {
		return
	}
	go func() {
		if err := s.sendMail(to, lang, subject, text, link); err != nil {
			log.Printf("e-mail: %v", err)
		}
	}()
}

func (s *server) sendMail(to, lang, subject, text, link string) error {
	host, port, from := os.Getenv("VA_SMTP_HOST"), env("VA_SMTP_PORT", "587"), os.Getenv("VA_SMTP_FROM")
	sender, err := mail.ParseAddress(from)
	if err != nil {
		return err
	}
	if _, err := mail.ParseAddress(to); err != nil || strings.ContainsAny(to, "\r\n") {
		return errors.New("unusable address")
	}
	part := func(kind, body string) string {
		e := base64.StdEncoding.EncodeToString([]byte(body))
		var lines []string
		for len(e) > 76 {
			lines, e = append(lines, e[:76]), e[76:]
		}
		return "Content-Type: " + kind + "; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n" + strings.Join(append(lines, e), "\r\n") + "\r\n"
	}
	edge := newID()
	page := `<div style="font:16px/1.5 sans-serif;color:#2d1130;max-width:480px"><p>` + strings.ReplaceAll(html.EscapeString(text), "\n", "<br>") + `</p><p><a href="` + html.EscapeString(link) + `" style="display:inline-block;background:#cf2c57;color:#fff;padding:12px 24px;border-radius:24px;text-decoration:none;font-weight:bold">` + html.EscapeString(say(lang, "Open")) + `</a></p><p style="font-size:14px;color:#6f5872">` + html.EscapeString(link) + `</p></div>`
	msg := "From: " + sender.String() + "\r\nTo: " + to + "\r\nSubject: " + mime.QEncoding.Encode("utf-8", subject) + "\r\nDate: " + time.Now().Format(time.RFC1123Z) + "\r\nMessage-ID: <" + newID() + "@" + host + ">\r\nMIME-Version: 1.0\r\nContent-Type: multipart/alternative; boundary=\"" + edge + "\"\r\n\r\n" +
		"--" + edge + "\r\n" + part("text/plain", text+"\n\n"+link+"\n") + "--" + edge + "\r\n" + part("text/html", page) + "--" + edge + "--\r\n"
	dial := &net.Dialer{Timeout: 15 * time.Second}
	var conn net.Conn
	secure := &tls.Config{ServerName: host}
	if port == "465" {
		conn, err = tls.DialWithDialer(dial, "tcp", net.JoinHostPort(host, port), secure)
	} else {
		conn, err = dial.Dial("tcp", net.JoinHostPort(host, port))
	}
	if err != nil {
		return err
	}
	_ = conn.SetDeadline(time.Now().Add(40 * time.Second))
	c, err := smtp.NewClient(conn, host)
	if err != nil {
		return err
	}
	defer c.Close()
	if ok, _ := c.Extension("STARTTLS"); ok && port != "465" {
		if err := c.StartTLS(secure); err != nil {
			return err
		}
	}
	if user := os.Getenv("VA_SMTP_USER"); user != "" {
		if err := c.Auth(smtp.PlainAuth("", user, os.Getenv("VA_SMTP_PASSWORD"), host)); err != nil {
			return err
		}
	}
	if err := c.Mail(sender.Address); err != nil {
		return err
	}
	if err := c.Rcpt(to); err != nil {
		return err
	}
	w, err := c.Data()
	if err != nil {
		return err
	}
	if _, err := w.Write([]byte(msg)); err != nil {
		return err
	}
	if err := w.Close(); err != nil {
		return err
	}
	return c.Quit()
}

// handleForgot sends a link for a new password. The answer is the same for
// every address, so it never tells who has an account.
func (s *server) handleForgot(w http.ResponseWriter, r *http.Request, _ *person) error {
	if !mailReady() {
		return bad("This app can't send e-mails. Ask a parent for a new link, or make one on the server.")
	}
	var in struct{ Email string }
	if err := readJSON(r, &in); err != nil {
		return err
	}
	email := strings.ToLower(strings.TrimSpace(in.Email))
	ip, who := "forgot/"+clientIP(r), "forgot/"+digest(email)
	if s.tries.blocked(s.now(), ip, 10) || s.tries.blocked(s.now(), who, 3) {
		return errTooMany
	}
	s.tries.add(s.now(), ip, who)
	var id, name string
	err := s.db.QueryRow("SELECT l.person,p.name FROM logins l JOIN people p ON p.id=l.person WHERE l.email=?", email).Scan(&id, &name)
	if err == nil {
		var link string
		if link, err = s.inviteFor(id, time.Hour, ""); err == nil {
			lang := s.languageOf(id)
			s.mailLater(email, lang, say(lang, "New password"), say(lang, "Hello {name},", "name", name)+"\n\n"+say(lang, "you can choose a new password with this link. It works once, for 60 minutes. If you did not ask for it, you can ignore this e-mail."), link)
		}
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	return reply(w, map[string]any{"ok": true})
}
