package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func find(list []map[string]any, key string, value any) map[string]any {
	for _, x := range list {
		if x[key] == value {
			return x
		}
	}
	return map[string]any{}
}

func TestPointsAndGoals(t *testing.T) {
	f := start(t, "2027-03-10T12:00")
	mum := f.parent()
	child, kid := mum.join("Kid", "child")
	id := mum.ok("POST", "/api/c/tasks", map[string]any{"title": "Dishes", "people": []string{kid}, "points": 30, "due": "2027-03-10", "repeat": "daily"})["id"].(string)
	if code, _ := child.try("PATCH", "/api/c/tasks/"+id, map[string]any{"points": 500}); code != 403 {
		t.Error("a child changed its points")
	}
	sum := func() (n float64) {
		for _, p := range mum.list("/api/c/points") {
			n += p["amount"].(float64)
		}
		return n
	}
	x := child.ok("PATCH", "/api/c/tasks/"+id, map[string]any{"done": true})
	if x["review"] != true || sum() != 0 || x["next_id"] != "" {
		t.Fatalf("must wait for a parent: %v", x)
	}
	if code, _ := child.try("POST", "/api/tasks/"+id+"/review", map[string]any{"ok": true}); code != 403 {
		t.Error("a child gave itself points")
	}
	if find(mum.list("/api/news"), "title", "Dishes")["read"] != false {
		t.Error("the parent heard nothing")
	}
	mum.ok("POST", "/api/tasks/"+id+"/review", map[string]any{"ok": false})
	if x = find(mum.list("/api/c/tasks"), "id", id); x["done"] != false {
		t.Error("not sent back")
	}
	child.ok("PATCH", "/api/c/tasks/"+id, map[string]any{"done": true})
	mum.ok("POST", "/api/tasks/"+id+"/review", map[string]any{"ok": true})
	if code, _ := mum.try("POST", "/api/tasks/"+id+"/review", map[string]any{"ok": true}); code != 400 {
		t.Error("points were given twice")
	}
	if sum() != 30 || len(mum.list("/api/c/tasks")) != 2 {
		t.Fatalf("points %v", sum())
	}
	if code, _ := child.try("PATCH", "/api/c/tasks/"+id, map[string]any{"done": false}); code != 400 {
		t.Error("a child took a counted task back")
	}
	mum.ok("PATCH", "/api/c/tasks/"+id, map[string]any{"done": false})
	if sum() != 0 {
		t.Error("reopening must take the points back")
	}
	mum.ok("PATCH", "/api/c/tasks/"+id, map[string]any{"done": true}) // by a parent: counted at once
	mum.ok("POST", "/api/points", map[string]any{"person": kid, "type": "bonus", "amount": 25, "note": "Helped"})
	if code, _ := mum.try("POST", "/api/points", map[string]any{"person": kid, "type": "payout", "amount": 56}); code != 400 {
		t.Error("paid out more than there is")
	}
	if p := mum.ok("POST", "/api/points", map[string]any{"person": kid, "type": "payout", "amount": 5}); p["money"] != 50.0 {
		t.Errorf("payout: %v", p)
	}
	goal := child.ok("POST", "/api/c/goals", map[string]any{"person": kid, "name": "Ball", "emoji": "⚽", "amount": 505})["id"].(string)
	if code, _ := mum.try("POST", "/api/goals/"+goal+"/reached", nil); code != 400 {
		t.Error("50 points of 0.10 don't pay 5.05")
	}
	child.ok("PATCH", "/api/c/goals/"+goal, map[string]any{"amount": 495})
	mum.ok("POST", "/api/goals/"+goal+"/reached", nil)
	if sum() != 0 || len(mum.list("/api/c/goals")) != 0 {
		t.Errorf("after the goal: %v", sum())
	}
	if code, _ := mum.try("POST", "/api/c/points", map[string]any{"person": kid, "amount": 1000}); code != 404 {
		t.Error("points can be written directly")
	}
}

func TestLabels(t *testing.T) {
	f := start(t, "2027-03-10T12:00")
	mum := f.parent()
	list := mum.list("/api/c/shopping_lists")[0]["id"]
	item := mum.ok("POST", "/api/c/shopping_items", map[string]any{"list": list, "name": "Milk", "aisle": "shopping-03"})["id"]
	if code, _ := mum.try("POST", "/api/c/labels", map[string]any{"part": "shopping", "name": "bread"}); code != 400 {
		t.Error("the same name twice")
	}
	mum.ok("DELETE", "/api/c/labels/shopping-03", nil)
	if got := find(mum.list("/api/c/shopping_items"), "id", item)["aisle"]; got != "shopping-13" {
		t.Errorf("milk is now in %v", got)
	}
	for _, l := range mum.list("/api/c/labels") {
		if l["part"] == "recipes" {
			mum.try("DELETE", "/api/c/labels/"+l["id"].(string), nil)
		}
	}
	if find(mum.list("/api/c/labels"), "part", "recipes")["id"] == nil {
		t.Error("the last category was deleted")
	}
}

func TestCostOfAnEvent(t *testing.T) {
	f := start(t, "2027-03-10T12:00")
	mum := f.parent()
	bank := mum.list("/api/c/accounts")[0]["id"].(string)
	id := mum.ok("POST", "/api/c/events", map[string]any{"title": "Concert", "starts": "2027-03-20T19:00", "ends": "2027-03-20T22:00"})["id"].(string)
	mum.ok("POST", "/api/events/"+id+"/cost", map[string]any{"amount": 4500, "account": bank})
	mum.ok("PATCH", "/api/c/events/"+id, map[string]any{"title": "Opera", "starts": "2027-03-21T19:00", "ends": "2027-03-21T22:00"})
	b := mum.list("/api/c/transactions")
	if len(b) != 1 || b[0]["date"] != "2027-03-21" || b[0]["title"] != "Opera" {
		t.Fatalf("the booking did not follow: %v", b)
	}
	if m := mum.ok("GET", "/api/money?month=2027-03", nil); m["total"] != 0.0 || m["forecast"] != -4500.0 {
		t.Errorf("forecast: %v %v", m["total"], m["forecast"])
	}
	// Now it repeats: the booking becomes a regular payment.
	mum.ok("PATCH", "/api/c/events/"+id, map[string]any{"rule": "FREQ=WEEKLY"})
	mum.ok("POST", "/api/events/"+id+"/dates/2027-03-28", map[string]any{})
	r := mum.list("/api/c/regular_payments")
	if len(mum.list("/api/c/transactions")) != 0 || len(r) != 1 || r[0]["next_date"] != "2027-03-21" || r[0]["amount"] != 4500.0 {
		t.Fatalf("regular: %v", r)
	}
	f.set("2027-04-05T12:00")
	if err := f.s.bookRegular(); err != nil {
		t.Fatal(err)
	}
	if l := mum.list("/api/c/transactions"); len(l) != 2 { // 21 March and 4 April, not the 28th
		t.Errorf("booked: %v", l)
	}
	mum.ok("PATCH", "/api/c/events/"+id, map[string]any{"title": "Choir"})
	if r = mum.list("/api/c/regular_payments"); r[0]["next_date"] != "2027-04-11" || r[0]["title"] != "Choir" {
		t.Errorf("after a new title: %v", r[0])
	}
	mum.ok("DELETE", "/api/c/events/"+id, nil)
	if r = mum.list("/api/c/regular_payments"); len(r) != 1 || r[0]["event"] != "" {
		t.Errorf("deleting the event must keep the payment: %v", r)
	}
	if code, _ := mum.try("POST", "/api/events/"+id+"/cost", map[string]any{"amount": 1}); code != 404 {
		t.Error("cost of a deleted event")
	}
	// And the other way round.
	mum.ok("POST", "/api/money/regular_payments/"+r[0]["id"].(string)+"/event", nil)
	if e := find(mum.list("/api/c/events"), "title", "Choir"); e["rule"] != "FREQ=WEEKLY" || e["all_day"] != true || e["starts"] != "2027-04-11" {
		t.Errorf("event from a payment: %v", e)
	}
}

func TestForecast(t *testing.T) {
	f := start(t, "2027-03-10T12:00")
	mum := f.parent()
	bank := mum.list("/api/c/accounts")[0]["id"].(string)
	mum.ok("PATCH", "/api/c/accounts/"+bank, map[string]any{"opening": 100000, "opened": "2027-03-01"})
	mum.ok("POST", "/api/c/transactions", map[string]any{"type": "out", "amount": 700, "account": bank, "date": "2027-02-20"}) // before the known balance
	mum.ok("POST", "/api/c/transactions", map[string]any{"type": "out", "amount": 300, "date": "2027-03-02"})                  // without an account
	mum.ok("POST", "/api/c/regular_payments", map[string]any{"type": "out", "amount": 1000, "account": bank, "title": "Lunch", "next_date": "2027-03-11", "repeat": "daily", "until": "2027-03-13"})
	mum.ok("POST", "/api/c/regular_payments", map[string]any{"type": "in", "amount": 50000, "account": bank, "title": "Pay", "next_date": "2027-03-31", "repeat": "monthly"})
	m := mum.ok("GET", "/api/money?month=2027-03", nil)
	if m["total"] != 99700.0 || m["forecast"] != 146700.0 || len(m["planned"].([]any)) != 4 {
		t.Errorf("this month: %v %v %v", m["total"], m["forecast"], m["planned"])
	}
	m = mum.ok("GET", "/api/money?month=2027-04", nil)
	if m["opening"] != 146700.0 || m["forecast"] != 196700.0 || len(m["planned"].([]any)) != 1 {
		t.Errorf("next month: %v %v %v", m["opening"], m["forecast"], m["planned"])
	}
	mum.ok("PATCH", "/api/family", map[string]any{"currency": "GBP"})
	if got := f.s.money(123456); got != "£1,234.56" {
		t.Error(got)
	}
	mum.ok("POST", "/api/c/kakeibo", map[string]any{"month": "2027-03", "incomes": map[string]any{"abcdefgh": 200000}, "goal": 30000})
	if code, _ := mum.try("POST", "/api/c/kakeibo", map[string]any{"month": "2027-03"}); code != 400 {
		t.Error("the month exists twice")
	}
}

func TestOutsideCalendarsByName(t *testing.T) {
	f := start(t, "2027-03-10T12:00")
	mum := f.parent()
	lena, kid := mum.join("Lena", "child")
	mum.ok("PATCH", "/api/c/people/"+kid, map[string]any{"name": "Lena Example", "nicknames": []string{"Lenchen"}})
	file := "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:a\r\nDTSTART:20270312T150000Z\r\nDTEND:20270312T160000Z\r\nSUMMARY:Lenchen: judo\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:b\r\nDTSTART:20270312T170000Z\r\nDTEND:20270312T180000Z\r\nSUMMARY:Lenahan meeting\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
	page := false
	h := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if page {
			w.Write([]byte("<!doctype html><html>Sign in</html>"))
			return
		}
		w.Write([]byte(file))
	}))
	defer h.Close()
	c := mum.ok("POST", "/api/c/outside_calendars", map[string]any{"name": "Club", "url": h.URL + "/secret-path", "by_name": true})
	mum.ok("POST", "/api/c/outside_calendars", map[string]any{"name": "Same again", "url": h.URL + "/2"})
	if c["url"] != hidden {
		t.Errorf("the address came back: %v", c["url"])
	}
	id := c["id"].(string)
	f.s.refreshAll()
	items := func() []map[string]any { return mum.list("/api/calendar?from=2027-03-12&to=2027-03-12") }
	l := items()
	if len(l) != 2 {
		t.Fatalf("one event in two calendars must show once: %v", l)
	}
	judo := find(l, "title", "Lenchen: judo")
	if p := judo["people"].([]any); len(p) != 1 || p[0] != kid {
		t.Errorf("nickname not found: %v", judo)
	}
	if p := find(l, "title", "Lenahan meeting")["people"].([]any); len(p) != 0 {
		t.Error("part of a word is not a name")
	}
	mum.ok("POST", "/api/c/outside_extras", map[string]any{"key": judo["extra"], "people": []string{}, "reminders": []int{30}, "notes": "Bring the belt"})
	if x := find(items(), "title", "Lenchen: judo"); !strings.Contains(x["notes"].(string), "belt") {
		t.Errorf("note: %v", x)
	}
	f.set("2027-03-12T15:30") // 16:00 in Berlin
	if err := f.s.remind(); err != nil {
		t.Fatal(err)
	}
	if find(lena.list("/api/news"), "title", "Lenchen: judo")["id"] == nil {
		t.Error("no reminder for an outside event")
	}
	page = true
	f.s.refreshOne(id)
	got := find(mum.list("/api/c/outside_calendars"), "id", id)
	if !strings.Contains(got["problem"].(string), "web page") || len(items()) != 2 {
		t.Errorf("a failed refresh must keep the events: %v", got)
	}
	// The address is not readable in the database either.
	var stored string
	f.s.db.QueryRow("SELECT url FROM outside_calendars WHERE id=?", id).Scan(&stored)
	if strings.Contains(stored, "secret") || stored == "" {
		t.Errorf("stored as %q", stored)
	}
	// A file: preview, import, again, changed.
	send := func(q, text string) map[string]any {
		code, b := mum.raw("POST", "/api/calendar/import"+q, []byte(text))
		if code != 200 {
			t.Fatalf("%d %s", code, b)
		}
		return mum.parse(b)
	}
	if r := send("?try=1", file); r["added"] != 2.0 || r["nobody"] != 1.0 || len(mum.list("/api/c/events")) != 0 {
		t.Errorf("preview: %v", r)
	}
	send("?names=1", file)
	if r := send("", strings.Replace(file, "Lenahan", "Project", 1)); r["updated"] != 1.0 || r["known"] != 1.0 {
		t.Errorf("again: %v", r)
	}
	if e := find(mum.list("/api/c/events"), "title", "Lenchen: judo"); len(e["people"].([]any)) != 1 {
		t.Errorf("names in the file: %v", e)
	}
}

func TestPostsNotesAndPlan(t *testing.T) {
	f := start(t, "2027-03-10T12:00")
	mum := f.parent()
	child, kid := mum.join("Kid", "child")
	p := mum.ok("POST", "/api/c/posts", map[string]any{"body": "Grandma arrives"})["id"].(string)
	if find(child.list("/api/news"), "title", "New post from First")["id"] == nil {
		t.Error("no news about a post")
	}
	child.ok("POST", "/api/posts/"+p+"/seen", nil)
	child.ok("POST", "/api/posts/"+p+"/seen", nil)
	if x := child.list("/api/c/posts")[0]; len(x["seen"].([]any)) != 2 || x["edited"] != false {
		t.Errorf("seen: %v", x)
	}
	if code, _ := child.try("PATCH", "/api/c/posts/"+p, map[string]any{"body": "x"}); code != 403 {
		t.Error("someone else changed a post")
	}
	if code, _ := child.try("DELETE", "/api/c/posts/"+p, nil); code != 403 {
		t.Error("a child deleted a parent's post")
	}
	mum.ok("POST", "/api/c/notes", map[string]any{"body": "Back at six", "keep": "tonight"})
	n := mum.list("/api/c/notes")[0]["until"].(float64)
	if got := time.UnixMilli(int64(n)).In(berlin).Format(stampForm); got != "2027-03-11T00:00" {
		t.Errorf("until %s", got)
	}
	w := mum.ok("POST", "/api/c/week_plan", map[string]any{"title": "Night shift", "people": []string{kid}, "days": []int{1, 5}, "starts": "22:00", "ends": "06:00", "week": "2027-03-10"})
	if w["week"] != "2027-03-08" {
		t.Errorf("week begins %v", w["week"])
	}
	if code, _ := mum.try("POST", "/api/c/week_plan", map[string]any{"title": "x", "people": []string{kid}, "days": []int{8}, "starts": "10:00", "ends": "11:00"}); code != 400 {
		t.Error("an eighth day")
	}
}

func TestJoinRequests(t *testing.T) {
	f := start(t, "2027-03-10T12:00")
	mum := f.parent()
	g := f.guest()
	ask := map[string]any{"name": "Gran", "email": "gran@example.com", "password": "correct horse"}
	g.ok("POST", "/api/requests", ask)
	first := g.ok("POST", "/api/requests", map[string]any{"name": "X", "email": "first@example.com", "password": "correct horse"})
	if first["ok"] != true || len(mum.list("/api/requests")) != 1 {
		t.Error("a known address must look like any other")
	}
	if code, m := g.try("POST", "/api/sign-in", ask); code == 200 || !strings.Contains(m["error"].(string), "not answered") {
		t.Errorf("before the answer: %d %v", code, m)
	}
	id := mum.list("/api/requests")[0]["id"].(string)
	mum.ok("POST", "/api/requests/"+id, map[string]any{"ok": true, "role": "other"})
	g.ok("POST", "/api/sign-in", ask)
	if me := g.ok("GET", "/api/hello", nil)["me"].(map[string]any); me["name"] != "Gran" || me["role"] != "other" {
		t.Errorf("me: %v", me)
	}
	if code, _ := g.try("PATCH", "/api/family", map[string]any{"currency": "USD"}); code != 403 {
		t.Error("not a parent, but changed the family")
	}
}

func TestOwnExportComesBack(t *testing.T) {
	f := start(t, "2027-03-10T12:00")
	mum := f.parent()
	id := mum.ok("POST", "/api/c/tasks", map[string]any{"title": "Repeat", "due": "2027-03-09", "repeat": "weekly"})["id"].(string)
	mum.ok("PATCH", "/api/c/tasks/"+id, map[string]any{"done": true})
	mum.ok("POST", "/api/c/transactions", map[string]any{"type": "out", "amount": 250, "date": "2027-03-01", "title": "Bread"})
	_, file := mum.raw("GET", "/api/export", nil)
	g := start(t, "2027-03-11T12:00")
	dad := g.parent()
	for i := 0; i < 2; i++ {
		code, b := dad.raw("POST", "/api/import", file)
		if code != 200 {
			t.Fatalf("%d %s", code, b)
		}
		if r := dad.parse(b); i == 1 && len(r["added"].(map[string]any)) != 0 {
			t.Errorf("doubled: %v", r)
		} else if r["failed"] != 0.0 {
			t.Errorf("failed: %s", b)
		}
	}
	if n := len(dad.list("/api/c/people")); n != 1 {
		t.Errorf("the same person is there %d times", n)
	}
	if l := dad.list("/api/c/tasks"); len(l) != 2 || find(l, "id", id)["done"] != true {
		t.Errorf("tasks: %v", l)
	}
	if code, _ := dad.raw("POST", "/api/import", []byte(`{"x":1}`)); code != 400 {
		t.Error("any file was accepted")
	}
}

func TestRecipesAndBarcodes(t *testing.T) {
	f := start(t, "2027-03-10T12:00")
	mum := f.parent()
	h := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/soup":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Write([]byte(`<html><script type="application/ld+json">{"@graph":[{"@type":"WebPage"},{"@type":["Recipe"],"name":"Lentil &amp; tomato soup","recipeYield":["4","4 servings"],"prepTime":"PT15M","cookTime":"PT1H5M","keywords":"soup, quick","nutrition":{"calories":"320 kcal","proteinContent":"18 g"},"recipeIngredient":["200 g lentils","1&nbsp;onion"],"recipeInstructions":[{"@type":"HowToSection","itemListElement":[{"@type":"HowToStep","text":"<b>Chop</b> it."},{"@type":"HowToStep","text":"Cook."}]}]}]}</script></html>`))
		case strings.HasPrefix(r.URL.Path, "/api/v2/product/4000000000000"):
			w.Write([]byte(`{"product":{"product_name":"Oats","brands":"Mill, Other","quantity":"500 g"}}`))
		case r.URL.Path == "/plain":
			w.Header().Set("Content-Type", "text/html")
			w.Write([]byte(`<html>hello</html>`))
		default:
			w.WriteHeader(404)
		}
	}))
	defer h.Close()
	f.s.foodFacts = h.URL
	r := mum.ok("POST", "/api/recipes/fetch", map[string]any{"link": h.URL + "/soup"})
	if r["title"] != "Lentil & tomato soup" || r["serves"] != 4.0 || r["cook"] != 65.0 || r["kcal"] != 320.0 || r["protein"] != 18.0 || r["steps"] != "Chop it.\nCook." || r["parts"].([]any)[1] != "1 onion" {
		t.Errorf("recipe: %v", r)
	}
	for _, p := range []string{"/plain", "/missing"} {
		if code, _ := mum.try("POST", "/api/recipes/fetch", map[string]any{"link": h.URL + p}); code != 400 {
			t.Errorf("%s: %d", p, code)
		}
	}
	if b := mum.ok("GET", "/api/barcode/4000000000000", nil); b["name"] != "Oats, Mill" {
		t.Errorf("barcode: %v", b)
	}
	if b := mum.ok("GET", "/api/barcode/40000001", nil); b["name"] != "" || b["problem"] == nil {
		t.Errorf("unknown code: %v", b)
	}
	mum.ok("POST", "/api/c/pantry", map[string]any{"name": "Gran's jam", "barcode": "40000001"})
	if b := mum.ok("GET", "/api/barcode/40000001", nil); b["name"] != "Gran's jam" || b["from"] != "family" {
		t.Errorf("remembered: %v", b)
	}
}
