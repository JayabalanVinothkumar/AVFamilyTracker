package main

import (
	"crypto/sha256"
	"encoding/json"
	"html"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
)

func TestPhone(t *testing.T) {
	f := start(t, "2027-03-10T12:00")
	mum := f.parent()
	child, kid := mum.join("Kid", "child")
	get := func(u *user, since string) (news, soon []any) {
		t.Helper()
		r := u.ok("GET", "/api/phone?since="+since, nil)
		return r["news"].([]any), r["soon"].([]any)
	}
	e := mum.ok("POST", "/api/c/events", map[string]any{"title": "Dentist", "starts": "2027-03-11T09:00", "ends": "2027-03-11T10:00", "people": []string{kid}, "reminders": []int{60}})
	mum.ok("POST", "/api/c/events", map[string]any{"title": "Far away", "starts": "2027-04-11T09:00", "ends": "2027-04-11T10:00", "reminders": []int{60}})
	mum.ok("POST", "/api/c/tasks", map[string]any{"title": "Bins", "people": []string{kid}, "due": "2027-03-10", "due_time": "18:30", "remind": true})
	news, soon := get(child, "0")
	if len(soon) != 2 {
		t.Fatalf("soon: %v", soon)
	}
	s := soon[0].(map[string]any)
	if s["title"] != "Dentist" || !strings.HasPrefix(s["body"].(string), "Today at 09:00") {
		t.Errorf("read at the moment of the reminder: %v", s)
	}
	before := len(news) // the task that was given to the child
	if n, l := get(mum, "0"); len(l) != 0 {
		t.Errorf("not for the parent: %v %v", n, l)
	}

	// The same reminder in both lists has the same mark, so it is shown once.
	f.set("2027-03-11T08:00")
	if err := f.s.remind(); err != nil {
		t.Fatal(err)
	}
	news, _ = get(child, "0")
	found := false
	for _, x := range news {
		found = found || x.(map[string]any)["mark"] == s["mark"]
	}
	if !found || len(news) != before+1 {
		t.Errorf("the mark %v is missing in %v", s["mark"], news)
	}

	child.ok("PATCH", "/api/notifications", map[string]any{"events": false})
	mum.ok("PATCH", "/api/c/events/"+e["id"].(string), map[string]any{"starts": "2027-03-12T09:00", "ends": "2027-03-12T10:00"})
	if _, soon = get(child, "0"); len(soon) != 0 {
		t.Errorf("not wanted: %v", soon)
	}
	child.ok("PATCH", "/api/notifications", map[string]any{"events": true})
	if _, soon = get(child, "0"); len(soon) != 1 {
		t.Errorf("wanted again: %v", soon)
	}
	if code, _ := f.guest().try("GET", "/api/phone", nil); code != 401 {
		t.Errorf("a stranger: %d", code)
	}
}

func TestPhoneOutsideSignIn(t *testing.T) {
	f := start(t, "2027-03-10T12:00")
	mum, o := f.parent(), newOther(t)
	t.Setenv("VA_OIDC_ISSUER", o.URL)
	t.Setenv("VA_OIDC_ID", "app")
	o.put("GET /.well-known/openid-configuration", js{"issuer": o.URL, "authorization_endpoint": o.URL + "/auth", "token_endpoint": o.URL + "/token"})
	sum := sha256.Sum256([]byte("kept by the app"))
	lock := b64.EncodeToString(sum[:])
	browser := f.guest()
	travel := func(start string) url.Values {
		t.Helper()
		browser.http.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
		resp, err := browser.http.Get(f.url + "/api/outside/start?phone=" + lock + "&" + start)
		if err != nil {
			t.Fatal(err)
		}
		if resp.StatusCode == 303 {
			to, _ := url.Parse(resp.Header.Get("Location"))
			c, _ := json.Marshal(js{"iss": o.URL, "sub": "1", "aud": "app", "exp": f.s.now().Unix() + 300, "nonce": to.Query().Get("nonce"), "email": "first@example.com"})
			o.put("POST /token", js{"id_token": "e30." + b64.EncodeToString(c) + ".x"})
			if resp, err = browser.http.Get(f.url + "/api/outside/back?code=c&state=" + to.Query().Get("state")); err != nil {
				t.Fatal(err)
			}
		}
		b, _ := io.ReadAll(resp.Body)
		_, link, _ := strings.Cut(html.UnescapeString(string(b)), `href="intent://back?`)
		link, _, _ = strings.Cut(link, "#Intent;scheme=vafamily;package=app.vafamily;")
		q, _ := url.ParseQuery(link)
		return q
	}
	if q := travel("for=link"); q.Get("result") != "off" {
		t.Errorf("linking without a pass: %v", q)
	}
	pass := mum.ok("GET", "/api/phone/pass", nil)["pass"].(string)
	if q := travel("for=link&pass=" + pass); q.Get("result") != "linked" {
		t.Errorf("linking: %v", q)
	}
	if q := travel("for=link&pass=" + pass); q.Get("result") != "off" {
		t.Errorf("a pass worked twice: %v", q)
	}
	q := travel("for=in")
	if browser.ok("GET", "/api/hello", nil)["me"] != nil {
		t.Error("the browser was signed in, not the app")
	}
	app := f.guest()
	if code, _ := app.try("POST", "/api/phone/sign-in", js{"pass": q.Get("pass"), "secret": "guessed"}); code != 400 {
		t.Error("the pass worked without the secret")
	}
	q = travel("for=in")
	in := js{"pass": q.Get("pass"), "secret": "kept by the app"}
	app.ok("POST", "/api/phone/sign-in", in)
	if app.ok("GET", "/api/hello", nil)["me"] == nil {
		t.Error("the app is not signed in")
	}
	if code, _ := f.guest().try("POST", "/api/phone/sign-in", in); code != 400 {
		t.Error("the pass worked twice")
	}
	q = travel("for=in")
	f.set("2027-03-10T12:06")
	if code, _ := f.guest().try("POST", "/api/phone/sign-in", js{"pass": q.Get("pass"), "secret": "kept by the app"}); code != 400 {
		t.Error("an old pass worked")
	}
}
