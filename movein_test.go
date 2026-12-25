package main

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

// The file is invented, in the form the earlier app writes it.
func TestMovingIn(t *testing.T) {
	f := start(t, "2027-01-05T12:00")
	mum := f.parent()
	b, err := os.ReadFile("testdata/movein.json")
	if err != nil {
		t.Fatal(err)
	}
	send := func(query string, b []byte) map[string]any {
		t.Helper()
		code, out := mum.raw("POST", "/api/import"+query, b)
		if code != 200 {
			t.Fatalf("%d %s", code, out)
		}
		return mum.parse(out)
	}
	sum := func(r map[string]any, key string) (n int) {
		for _, c := range r["counts"].(map[string]any) {
			n += int(c.(map[string]any)[key].(float64))
		}
		return n
	}
	before := len(mum.list("/api/c/people"))
	look := send("", b)
	if n := len(mum.list("/api/c/people")); n != before || len(mum.list("/api/c/tasks")) != 0 || look["saved"] != false {
		t.Fatal("the preview saved something")
	}
	if l := look["left"].([]any); len(l) > 0 {
		t.Errorf("left out: %v", l)
	}
	got := send("?save=1", b)
	if sum(got, "added") == 0 || sum(got, "added") != sum(look, "added") {
		t.Errorf("the preview promised %v, and it became %v", look["counts"], got["counts"])
	}
	c := func(name string) []map[string]any { return mum.list("/api/c/" + name) }
	// One account is there from the start.
	for name, want := range map[string]int{"recipes": 1, "meals": 2, "pantry": 1, "notes": 0, "posts": 1, "goals": 1, "week_plan": 2, "points": 4, "accounts": 3, "kakeibo": 1, "regular_payments": 1} {
		if n := len(c(name)); n != want {
			t.Errorf("%s: %d instead of %d", name, n, want)
		}
	}
	ben := find(c("people"), "name", "Ben")
	if ben["role"] != "child" {
		t.Errorf("Ben: %v", ben)
	}
	// Two rounds of rent have passed: the one ticked off in the file and January.
	rent := map[string]any{}
	for _, x := range c("transactions") {
		if x["regular"] != "" {
			rent[x["regular_date"].(string)] = x["checked"]
		}
	}
	if len(rent) != 2 || rent["2026-12-01"] != true || rent["2027-01-01"] != false {
		t.Errorf("rent: %v", rent)
	}
	if p := c("regular_payments")[0]; p["next_date"] != "2027-02-01" || p["amount"] != 80000.0 {
		t.Errorf("regular: %v", p)
	}
	if x := find(c("transactions"), "type", "move"); x["amount"] != 2500.0 || x["account"] == "" || x["to_account"] == "" {
		t.Errorf("transfer: %v", x)
	}
	// A series with one date moved and one left out.
	late := find(c("events"), "title", "Swim (late)")
	if late["starts"] != "2026-12-30T18:00" || late["series_date"] != "2026-12-30" {
		t.Errorf("moved date: %v", late)
	}
	series := find(c("events"), "id", late["series"])
	if sk, _ := json.Marshal(series["skip"]); string(sk) != `["2026-12-30","2027-01-04"]` {
		t.Errorf("skipped dates: %s of %v", sk, series["title"])
	}
	bins, done := 0, 0
	for _, x := range c("tasks") {
		if x["title"] == "Bins" {
			bins++
			if x["done"] == true {
				done++
				if x["due_time"] != "18:30" || x["priority"] != "high" {
					t.Errorf("bins: %v", x)
				}
			}
		}
	}
	if bins != 2 || done != 1 {
		t.Errorf("bins %d, done %d", bins, done)
	}
	if soup := c("recipes")[0]; soup["picture"] == "" || soup["category"] != "recipes-02" || len(soup["ingredients"].([]any)) != 2 {
		t.Errorf("soup: %v", soup)
	}
	milk := find(c("shopping_items"), "name", "Milk")
	if milk["amount"] != "2 l" || milk["price"] != 258.0 {
		t.Errorf("milk: %v", milk)
	}
	size := func() (n int) {
		for _, x := range []string{"people", "tasks", "events", "transactions", "shopping_items", "shopping_lists", "labels", "budget_categories", "points", "posts"} {
			n += len(c(x))
		}
		return n
	}

	// The same file again changes nothing.
	all := size()
	again := send("?save=1", b)
	if sum(again, "added") != 0 || sum(again, "changed") != 0 || size() != all {
		t.Errorf("twice: %v, %d rows instead of %d", again["counts"], size(), all)
	}

	// A newer file: what changed there comes over, unless it was touched here.
	// What was deleted here stays away.
	id := milk["id"].(string)
	f.set("2027-01-05T13:00")
	mum.ok("PATCH", "/api/c/recipes/"+c("recipes")[0]["id"].(string), map[string]any{"title": "Our soup"})
	mum.ok("DELETE", "/api/c/posts/"+c("posts")[0]["id"].(string), nil)
	newer := strings.NewReplacer(`"name": "Milk"`, `"name": "Oat milk"`, `"name":"Milk"`, `"name":"Oat milk"`, `"Soup"`, `"Broth"`).Replace(string(b))
	third := send("?save=1", []byte(newer))
	if x := find(c("shopping_items"), "id", id); x["name"] != "Oat milk" || sum(third, "added") != 0 {
		t.Errorf("changed there: %v %v", x["name"], third["counts"])
	}
	if c("recipes")[0]["title"] != "Our soup" || len(c("posts")) != 0 {
		t.Error("what happened here was lost")
	}

	// Members can be matched by hand.
	child, _ := mum.join("Kid", "child")
	if code, _ := child.raw("POST", "/api/import", b); code != 403 {
		t.Errorf("a child may import: %d", code)
	}
	if code, _ := mum.raw("POST", "/api/import", []byte(`{"family_members":[{"id":5}],"tasks":7,"recipes":[{"name":null}]}`)); code >= 500 {
		t.Errorf("a broken file: %d", code)
	}
}

func TestMovingInAsSomeoneHere(t *testing.T) {
	f := start(t, "2027-01-05T12:00")
	mum := f.parent()
	b, _ := os.ReadFile("testdata/movein.json")
	me := mum.list("/api/c/people")[0]["id"].(string)
	var file struct {
		Members []struct{ ID, Name string } `json:"family_members"`
	}
	_ = json.Unmarshal(b, &file)
	mia := file.Members[0]
	for _, x := range file.Members {
		if x.Name != "Ben" {
			mia = x
		}
	}
	code, out := mum.raw("POST", `/api/import?save=1&people={"`+mia.ID+`":"`+me+`"}`, b)
	if code != 200 {
		t.Fatalf("%d %s", code, out)
	}
	if l := mum.list("/api/c/people"); len(l) != 2 {
		t.Errorf("%d people", len(l))
	}
	if p := find(mum.list("/api/c/transactions"), "title", "Shop"); p["person"] != me {
		t.Errorf("shop: %v", p)
	}
}

func TestIngredient(t *testing.T) {
	for in, want := range map[string]string{
		"2 carrots": `{"amount":2,"name":"carrots","unit":""}`, "1 l water": `{"amount":1,"name":"water","unit":"l"}`, "250g flour": `{"amount":250,"name":"flour","unit":"g"}`,
		"1/2 tsp salt": `{"amount":0.5,"name":"salt","unit":"tsp"}`, "1,5 kg Mehl": `{"amount":1.5,"name":"Mehl","unit":"kg"}`, "Salt": `{"name":"Salt","unit":""}`, "2 garlic cloves": `{"amount":2,"name":"garlic cloves","unit":""}`,
	} {
		if b, _ := json.Marshal(ingredient(in)); string(b) != want {
			t.Errorf("%s: %s", in, b)
		}
	}
}
