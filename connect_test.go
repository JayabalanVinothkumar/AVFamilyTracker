package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

// other stands in for the apps at the far end. Answers are kept by method and
// path; what was sent there is written down.
type other struct {
	*httptest.Server
	sync.Mutex
	say  map[string]any // text, or anything as JSON; a number is a status code
	seen []string
	last map[string]string // body by method and path
	head http.Header
}

func newOther(t *testing.T) *other {
	o := &other{say: map[string]any{}, last: map[string]string{}}
	o.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		o.Lock()
		defer o.Unlock()
		k := r.Method + " " + r.URL.Path
		o.seen, o.last[k], o.head = append(o.seen, k), string(b), r.Header
		switch v := o.say[k].(type) {
		case nil:
			w.WriteHeader(404)
		case int:
			w.WriteHeader(v)
		case string:
			io.WriteString(w, v)
		default:
			json.NewEncoder(w).Encode(v)
		}
	}))
	allowLocal = true
	t.Cleanup(func() { allowLocal = false; o.Close() })
	return o
}

func (o *other) put(k string, v any) { o.Lock(); o.say[k] = v; o.Unlock() }
func (o *other) count(k string) (n int) {
	o.Lock()
	defer o.Unlock()
	for _, s := range o.seen {
		if s == k {
			n++
		}
	}
	return n
}

type js = map[string]any

func names(rows []map[string]any, key string) string {
	var out []string
	for _, r := range rows {
		out = append(out, fmt.Sprint(r[key]))
	}
	return strings.Join(out, ",")
}

func TestShoppingFromElsewhere(t *testing.T) {
	f := start(t, "2027-03-10T12:00")
	mum, o := f.parent(), newOther(t)
	item := func(uid, name string) js { return js{"uid": uid, "summary": name, "status": "needs_action"} }
	lists := func(items ...js) {
		o.put("POST /api/services/todo/get_items", js{"service_response": js{"todo.shop": js{"items": items}}})
	}
	if code, r := mum.try("POST", "/api/connections/homeassistant", js{"address": o.URL, "key": "abc"}); code != 400 || !strings.Contains(fmt.Sprint(r), "not found") {
		t.Fatalf("a wrong address must be refused: %d %v", code, r)
	}
	o.put("GET /api/states", 401)
	if _, r := mum.try("POST", "/api/connections/homeassistant", js{"address": o.URL, "key": "abc"}); !strings.Contains(fmt.Sprint(r), "refused the key") {
		t.Fatalf("a wrong key: %v", r)
	}
	o.put("GET /api/states", []js{{"entity_id": "todo.shop", "attributes": js{"friendly_name": "Shop"}}, {"entity_id": "light.x"}})
	r := mum.ok("POST", "/api/connections/homeassistant", js{"address": o.URL + "/", "key": "abc", "options": js{"lists": []string{"todo.shop"}}, "every": "hour"})
	if fmt.Sprint(r["choices"]) != "map[lists:[map[id:todo.shop name:Shop]]]" || o.head.Get("Authorization") != "Bearer abc" {
		t.Errorf("choices: %v", r)
	}
	if b := fmt.Sprint(mum.ok("GET", "/api/connections", nil)); strings.Contains(b, "abc") || !strings.Contains(b, hostOf(o.URL)) {
		t.Errorf("the key must stay hidden: %s", b)
	}
	list := mum.list("/api/c/shopping_lists")[0]["id"]
	mum.ok("POST", "/api/c/shopping_items", js{"list": list, "name": "Milk"})
	lists(item("1", "milk"), item("2", "Bread"), item("3", "Soap"))
	f.s.syncDue()
	for i := 0; i < 100 && len(mum.list("/api/c/shopping_items")) < 3; i++ {
		time.Sleep(20 * time.Millisecond)
	}
	if got := names(mum.list("/api/c/shopping_items"), "name"); got != "Milk,Bread,Soap" {
		t.Fatalf("after the first update: %s", got)
	}
	// Ticked or deleted here: it must not come back. Gone there: it leaves.
	all := mum.list("/api/c/shopping_items")
	mum.ok("PATCH", "/api/c/shopping_items/"+all[1]["id"].(string), js{"done": true})
	mum.ok("DELETE", "/api/c/shopping_items/"+all[2]["id"].(string), nil)
	mum.ok("POST", "/api/shopping/"+list.(string)+"/clear", nil)
	lists(item("1", "Milk"), item("2", "Bread, dark"), item("3", "Soap"), item("4", "Tea"))
	mum.ok("POST", "/api/connections/homeassistant/sync", nil)
	if got := names(mum.list("/api/c/shopping_items"), "name"); got != "Milk,Tea" {
		t.Errorf("after ticking and deleting: %s", got)
	}
	lists(item("2", "Bread"))
	mum.ok("POST", "/api/connections/homeassistant/sync", nil)
	if got := names(mum.list("/api/c/shopping_items"), "name"); got != "Milk" { // our own stays
		t.Errorf("after buying there: %s", got)
	}
	// Another address needs the key again.
	if code, _ := mum.try("POST", "/api/connections/homeassistant", js{"address": "https://elsewhere.example"}); code != 400 {
		t.Error("the key would have been sent to another address")
	}
	o.put("POST /api/services/todo/get_items", 500)
	if code, _ := mum.try("POST", "/api/connections/homeassistant/sync", nil); code != 400 {
		t.Error("a broken app must be reported")
	}
	if c := mum.ok("GET", "/api/connections", nil)["connections"].([]any)[0].(js); c["problem"] == "" || len(mum.list("/api/c/shopping_items")) != 1 {
		t.Errorf("a failure must be shown and must not empty the list: %v", c)
	}
	mum.ok("DELETE", "/api/connections/homeassistant", nil)
	if n := len(mum.ok("GET", "/api/connections", nil)["connections"].([]any)); n != 0 {
		t.Error("still connected")
	}
}

func TestRecipesFromElsewhere(t *testing.T) {
	f := start(t, "2027-03-10T12:00")
	mum, o := f.parent(), newOther(t)
	o.put("GET /api/recipe/", js{"count": 1, "next": nil, "results": []js{{"id": 7, "updated_at": "a"}}})
	soup := js{"name": "Soup", "servings": 4, "working_time": 10, "waiting_time": 20, "keywords": []js{{"name": "quick"}}, "steps": []js{{"instruction": "Cut.\n\n**Boil.**", "ingredients": []js{{"food": js{"name": "Leek"}, "unit": js{"name": "g"}, "amount": 200.0}, {"food": js{"name": "Salt"}, "no_amount": true, "amount": 1.0}}}}}
	o.put("GET /api/recipe/7/", soup)
	o.put("GET /api/meal-plan/", js{"results": []js{{"id": 3, "title": "", "servings": 4, "from_date": "2027-03-11T00:00:00+01:00", "meal_type_name": "Mittagessen", "recipe": js{"id": 7, "name": "Soup"}}}})
	mum.ok("POST", "/api/connections/tandoor", js{"address": o.URL, "key": "k"})
	n := mum.ok("POST", "/api/connections/tandoor/sync", nil)
	rec := mum.list("/api/c/recipes")
	if len(rec) != 1 || rec[0]["cook"] != 20.0 || rec[0]["steps"] != "Cut.\nBoil.**" && rec[0]["steps"] != "Cut.\nBoil." || fmt.Sprint(rec[0]["ingredients"]) != "[map[amount:200 name:Leek unit:g] map[name:Salt unit:]]" {
		t.Fatalf("recipe: %v (%v)", rec, n)
	}
	if m := mum.list("/api/c/meals"); len(m) != 1 || m[0]["slot"] != "lunch" || m[0]["date"] != "2027-03-11" || m[0]["recipe"] != rec[0]["id"] || m[0]["title"] != "Soup" {
		t.Errorf("meal: %v", m)
	}
	mum.ok("POST", "/api/connections/tandoor/sync", nil)
	if o.count("GET /api/recipe/7/") != 1 {
		t.Error("an unchanged recipe was loaded again")
	}

	o.put("GET /api/households/shopping/lists", js{"items": []js{{"id": "l1", "name": "Week"}}})
	o.put("GET /api/households/shopping/items", js{"items": []js{{"id": "i1", "quantity": 2.0, "food": js{"name": "Apples"}, "unit": js{"name": "kg"}, "shoppingListId": "l1"}, {"id": "i2", "quantity": 1.0, "note": "Candles", "food": nil, "shoppingListId": "l1"}, {"id": "i3", "note": "Not this", "shoppingListId": "l2"}}})
	o.put("GET /api/recipes", js{"items": []js{{"id": "r1", "slug": "cake", "name": "Cake"}}})
	o.put("GET /api/recipes/cake", js{"id": "r1", "name": "Cake", "recipeServings": 8, "prepTime": "1 hour 15 minutes", "performTime": "PT30M", "orgURL": "https://example.com/cake", "tags": []js{{"name": "sweet"}}, "recipeIngredient": []js{{"quantity": 0.5, "unit": js{"name": "cup"}, "food": js{"name": "Sugar"}, "note": "brown"}, {"quantity": 0, "note": "a pinch of salt"}}, "recipeInstructions": []js{{"text": "Mix."}, {"text": "Bake."}}})
	mum.ok("POST", "/api/connections/mealie", js{"address": o.URL, "key": "k", "options": js{"lists": []string{"l1"}}})
	mum.ok("POST", "/api/connections/mealie/sync", nil)
	if i := mum.list("/api/c/shopping_items"); names(i, "name") != "Apples,Candles" || i[0]["amount"] != "2 kg" || i[1]["amount"] != "" {
		t.Errorf("shopping: %v", i)
	}
	cake := find(mum.list("/api/c/recipes"), "title", "Cake")
	if cake["prep"] != 75.0 || cake["cook"] != 30.0 || cake["link"] != "https://example.com/cake" || !strings.Contains(fmt.Sprint(cake["ingredients"]), "Sugar, brown") {
		t.Errorf("cake: %v", cake)
	}
}

func TestStockInventoryAndCalendars(t *testing.T) {
	f := start(t, "2027-03-10T12:00")
	mum, o := f.parent(), newOther(t)
	o.put("GET /api/system/info", js{"grocy_version": js{"Version": "4"}})
	o.put("GET /api/objects/products", []js{{"id": "1", "name": "Peas", "qu_id_stock": 2, "location_id": "5"}})
	o.put("GET /api/objects/quantity_units", []js{{"id": 2, "name": "bag"}})
	o.put("GET /api/objects/locations", []js{{"id": 5, "name": "Tiefkühltruhe"}})
	o.put("GET /api/objects/shopping_list", []js{{"id": 9, "product_id": 1, "amount": 3, "done": 0}, {"id": 10, "note": "Old", "done": 1}})
	o.put("GET /api/stock", []js{{"product_id": 1, "amount": "2", "best_before_date": "2027-04-01"}})
	mum.ok("POST", "/api/connections/grocy", js{"address": o.URL, "key": "k"})
	mum.ok("POST", "/api/connections/grocy/sync", nil)
	if p := mum.list("/api/c/pantry"); len(p) != 1 || p[0]["amount"] != "2 bag" || p[0]["place"] != "freezer" || p[0]["use_by"] != "2027-04-01" {
		t.Errorf("pantry: %v", p)
	}
	if i := mum.list("/api/c/shopping_items"); len(i) != 1 || i[0]["amount"] != "3 bag" || o.head.Get("GROCY-API-KEY") != "k" {
		t.Errorf("shopping: %v", i)
	}

	o.put("POST /api/v1/users/login", js{"token": "Bearer tok"})
	o.put("GET /api/v1/entities", js{"items": []js{{"id": "a", "name": "Drill", "quantity": 1, "parent": js{"id": "g", "name": "Garage"}, "entityType": js{"isLocation": false}}, {"id": "g", "name": "Garage", "entityType": js{"isLocation": true}}}})
	o.put("GET /api/v1/entity-types", []js{{"id": "t", "isLocation": true}})
	o.put("GET /api/v1/entities/a", js{"id": "a", "name": "Drill", "warrantyExpires": "2028-01-31T00:00:00Z"})
	o.put("GET /api/v1/maintenance", []js{{"id": "m", "name": "New filter", "itemName": "Boiler", "scheduledDate": "2027-05-01"}})
	o.put("POST /api/v1/entities", js{"id": "n"})
	mum.ok("POST", "/api/connections/homebox", js{"address": o.URL, "login": "me@example.com", "key": "pw", "options": js{"place": "g"}})
	mum.ok("POST", "/api/connections/homebox/sync", nil)
	e := mum.list("/api/c/events")
	if names(e, "title") != "Boiler: New filter,Warranty ends: Drill" || e[1]["starts"] != "2028-01-31" || o.head.Get("Authorization") != "Bearer tok" {
		t.Errorf("homebox events: %v", e)
	}
	if l := mum.list("/api/inventory?q=drill"); len(l) != 1 || l[0]["place"] != "Garage" {
		t.Errorf("search: %v", l)
	}
	mum.ok("POST", "/api/inventory", js{"name": "Lamp"})
	if b := o.last["POST /api/v1/entities"]; !strings.Contains(b, `"parentId":"g"`) {
		t.Errorf("added: %s", b)
	}

	o.put("PROPFIND /remote.php/dav/calendars/maya/", `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav"><d:response><d:href>/remote.php/dav/calendars/maya/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response><d:response><d:href>/remote.php/dav/calendars/maya/personal/</d:href><d:propstat><d:prop><d:displayname>Personal</d:displayname><d:resourcetype><d:collection/><cal:calendar/></d:resourcetype><cal:supported-calendar-component-set><cal:comp name="VEVENT"/></cal:supported-calendar-component-set></d:prop></d:propstat></d:response></d:multistatus>`)
	o.put("GET /remote.php/dav/calendars/maya/personal/", "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:1\r\nDTSTART:20270312T170000Z\r\nDTEND:20270312T180000Z\r\nSUMMARY:Choir\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n")
	r := mum.ok("POST", "/api/connections/nextcloud", js{"address": o.URL, "login": "maya", "key": "pw", "options": js{"calendars": []string{"/remote.php/dav/calendars/maya/personal/"}}})
	if !strings.Contains(fmt.Sprint(r), "Personal") {
		t.Fatalf("calendars: %v", r)
	}
	mum.ok("POST", "/api/connections/nextcloud/sync", nil)
	c := mum.list("/api/c/outside_calendars")
	if len(c) != 1 || c[0]["problem"] != "" || c[0]["events"] != 1.0 {
		t.Fatalf("nextcloud: %v", c)
	}
	mum.ok("PATCH", "/api/c/outside_calendars/"+c[0]["id"].(string), js{"name": "Choir plan"})
	mum.ok("POST", "/api/connections/nextcloud/sync", nil)
	if c = mum.list("/api/c/outside_calendars"); len(c) != 1 || c[0]["name"] != "Choir plan" {
		t.Errorf("the family's own name was lost: %v", c)
	}
	mum.ok("DELETE", "/api/c/outside_calendars/"+c[0]["id"].(string), nil)
	mum.ok("POST", "/api/connections/nextcloud/sync", nil)
	if c = mum.list("/api/c/outside_calendars"); len(c) != 0 {
		t.Errorf("a deleted calendar came back: %v", c)
	}
}

func TestGoogleCalendar(t *testing.T) {
	f := start(t, "2027-03-10T12:00")
	mum, o := f.parent(), newOther(t)
	was, tokens, revoke := connectors["google"], googleTokens, googleRevoke
	c := was
	c.address = o.URL
	connectors["google"], googleTokens, googleRevoke = c, o.URL+"/token", o.URL+"/revoke"
	defer func() { connectors["google"], googleTokens, googleRevoke = was, tokens, revoke }()
	mum.ok("POST", "/api/connections/google", js{"login": "x.apps.googleusercontent.com", "key": "s"})
	open, _ := url.Parse(mum.ok("POST", "/api/google/start", nil)["open"].(string))
	o.put("POST /token", js{"access_token": "acc", "refresh_token": "ref"})
	back := func(state string) string {
		g := f.guest()
		g.http.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
		resp, err := g.http.Get(f.url + "/api/google/back?code=c&state=" + url.QueryEscape(state))
		if err != nil {
			t.Fatal(err)
		}
		return resp.Header.Get("Location")
	}
	if l := back("wrong"); l != "/#/connections/google-expired" {
		t.Errorf("a made-up state: %s", l)
	}
	if l := back(open.Query().Get("state")); l != "/#/connections/google-connected" {
		t.Fatalf("back from google: %s", l)
	}
	if b := fmt.Sprint(mum.ok("GET", "/api/connections", nil)); !strings.Contains(b, "signed_in:true") || strings.Contains(b, "refresh") {
		t.Errorf("state: %s", b)
	}
	o.put("GET /users/me/calendarList", js{"items": []js{{"id": "fam", "summary": "Family"}}})
	mum.ok("POST", "/api/connections/google", js{"options": js{"calendar": "fam"}})
	e := mum.ok("POST", "/api/c/events", js{"title": "Choir", "starts": "2027-03-12T18:00", "ends": "2027-03-12T19:00", "rule": "FREQ=WEEKLY", "reminders": []int{30, -60}})["id"].(string)
	mum.ok("POST", "/api/events/"+e+"/dates/2027-03-19", js{})
	o.put("POST /calendars/fam/events", js{})
	mum.ok("POST", "/api/connections/google/sync", nil)
	var sent js
	_ = json.Unmarshal([]byte(o.last["POST /calendars/fam/events"]), &sent)
	if sent["summary"] != "Choir" || fmt.Sprint(sent["recurrence"]) != "[RRULE:FREQ=WEEKLY EXDATE;TZID=Europe/Berlin:20270319T180000]" || fmt.Sprint(sent["reminders"]) != "map[overrides:[map[method:popup minutes:30]] useDefault:false]" {
		t.Fatalf("sent: %v", sent)
	}
	path := " /calendars/fam/events/" + sent["id"].(string)
	o.put("PUT"+path, js{})
	o.put("DELETE"+path, 204)
	mum.ok("POST", "/api/connections/google/sync", nil)
	if o.count("PUT"+path) != 0 {
		t.Error("an unchanged event was sent again")
	}
	mum.ok("PATCH", "/api/c/events/"+e, js{"title": "Big choir"})
	mum.ok("POST", "/api/connections/google/sync", nil)
	if o.count("PUT"+path) != 1 {
		t.Error("the change was not sent")
	}
	o.put("POST /revoke", js{})
	mum.ok("DELETE", "/api/connections/google", nil)
	if o.count("DELETE"+path) != 1 || o.count("POST /revoke") != 1 {
		t.Error("disconnecting must tidy up at Google")
	}
}

func TestPhotos(t *testing.T) {
	f := start(t, "2027-03-10T12:00")
	mum, o := f.parent(), newOther(t)
	id := "0f8fad5b-d9cb-469f-a165-70867728950e"
	o.put("GET /api/albums", []js{{"id": "a", "albumName": "Holidays", "assetCount": 3}})
	o.put("POST /api/search/random", []js{{"id": id}})
	o.put("GET /api/assets/"+id+"/thumbnail", "\x89PNG\r\n\x1a\n0000")
	if l := mum.list0("/api/photos"); len(l) != 0 {
		t.Error("photos without a connection")
	}
	mum.ok("POST", "/api/connections/immich", js{"address": o.URL, "key": "k", "options": js{"from": "albums", "albums": []string{"a"}}})
	if l := mum.list0("/api/photos"); len(l) != 1 || !strings.Contains(o.last["POST /api/search/random"], `"albumIds":["a"]`) {
		t.Errorf("photos: %v", l)
	}
	if code, b := mum.raw("GET", "/api/photos/"+id, nil); code != 200 || !strings.HasPrefix(string(b), "\x89PNG") {
		t.Errorf("photo: %d", code)
	}
	if code, _ := mum.raw("GET", "/api/photos/..%2Fusers", nil); code != 404 {
		t.Errorf("a made-up photo: %d", code)
	}
}

func (u *user) list0(path string) []any {
	u.t.Helper()
	_, b := u.raw("GET", path, nil)
	var l []any
	if err := json.Unmarshal(b, &l); err != nil {
		u.t.Fatalf("%s: %s", path, b)
	}
	return l
}

func TestPrivateNetwork(t *testing.T) {
	f := start(t, "2027-03-10T12:00")
	mum, o := f.parent(), newOther(t)
	allowLocal = false
	f.s.connect = outsideClient(false)
	if code, r := mum.try("POST", "/api/connections/grocy", js{"address": o.URL, "key": "k"}); code != 400 || !strings.Contains(fmt.Sprint(r), "private network") || len(o.seen) > 0 {
		t.Errorf("a private address was called: %v", r)
	}
}

func withKey(f *fixture, method, path, key string, body any) (int, any) {
	b, _ := json.Marshal(body)
	r, _ := http.NewRequest(method, f.url+path, strings.NewReader(string(b)))
	r.Header.Set("Authorization", "Bearer "+key)
	resp, err := http.DefaultClient.Do(r)
	if err != nil {
		f.t.Fatal(err)
	}
	defer resp.Body.Close()
	var v any
	_ = json.NewDecoder(resp.Body).Decode(&v)
	return resp.StatusCode, v
}

func TestAccessKeys(t *testing.T) {
	f := start(t, "2027-03-10T12:00")
	mum := f.parent()
	reads := mum.ok("POST", "/api/programs", js{"name": "Frame"})["key"].(string)
	writes := mum.ok("POST", "/api/programs", js{"name": "Home", "writes": true})["key"].(string)
	if code, _ := withKey(f, "POST", "/api/v1/shopping", reads, js{"name": "Milk"}); code != 403 {
		t.Errorf("a reading key wrote: %d", code)
	}
	code, v := withKey(f, "POST", "/api/v1/shopping", writes, js{"name": "Milk"})
	if code != 200 || v.(js)["list"] == "" {
		t.Fatalf("shopping by key: %d %v", code, v)
	}
	if code, _ = withKey(f, "PATCH", "/api/v1/shopping/"+v.(js)["id"].(string), writes, js{"done": true}); code != 200 {
		t.Errorf("change: %d", code)
	}
	if _, v = withKey(f, "GET", "/api/v1/shopping", reads, nil); len(v.([]any)) != 1 {
		t.Errorf("reading: %v", v)
	}
	mum.ok("PATCH", "/api/c/people/"+mum.list("/api/c/people")[0]["id"].(string), js{"allergies": "nuts"})
	if _, v = withKey(f, "GET", "/api/v1/family", reads, nil); strings.Contains(fmt.Sprint(v), "nuts") {
		t.Error("health notes went out")
	}
	if code, _ = withKey(f, "POST", "/api/v1/tasks", writes, js{"title": "Water plants", "people": []any{mum.list("/api/c/people")[0]["id"]}}); code != 200 {
		t.Errorf("task: %d", code)
	}
	for _, p := range []string{"GET /api/hello", "GET /api/c/people", "GET /api/export", "GET /api/programs", "GET /api/connections", "GET /api/v1/contacts", "GET /api/v1/transactions", "PATCH /api/v1/family/x"} {
		m, path, _ := strings.Cut(p, " ")
		code, v := withKey(f, m, path, writes, js{})
		if code < 400 && path != "/api/hello" || path == "/api/hello" && v.(js)["me"] != nil {
			t.Errorf("a key reached %s: %d", p, code)
		}
	}
	if code, _ = withKey(f, "GET", "/api/v1/calendar?from=2027-03-01&to=2027-03-31", reads, nil); code != 200 {
		t.Errorf("calendar: %d", code)
	}
	d := f.guest().ok("GET", "/api/v1", nil)
	if d["openapi"] != "3.1.0" || d["paths"].(js)["/pantry/{id}"] == nil {
		t.Error("no description")
	}
	keys := mum.list("/api/programs")
	if keys[0]["seen_at"] == 0.0 || strings.Contains(fmt.Sprint(keys), reads) {
		t.Errorf("keys: %v", keys)
	}
	mum.ok("DELETE", "/api/programs/"+keys[0]["id"].(string), nil)
	if code, _ = withKey(f, "GET", "/api/v1/tasks", reads, nil); code != 401 {
		t.Error("a deleted key still works")
	}
	// Live messages.
	r, _ := http.NewRequest("GET", f.url+"/api/v1/live", nil)
	r.Header.Set("Authorization", "Bearer "+writes)
	resp, err := http.DefaultClient.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	got := make(chan string, 1)
	go func() {
		b := make([]byte, 4096)
		all := ""
		for !strings.Contains(all, "data: notes") {
			n, err := resp.Body.Read(b)
			if err != nil {
				break
			}
			all += string(b[:n])
		}
		got <- all
	}()
	time.Sleep(50 * time.Millisecond)
	mum.ok("POST", "/api/c/notes", js{"body": "Hi"})
	select {
	case all := <-got:
		if !strings.Contains(all, "data: notes") {
			t.Errorf("live: %s", all)
		}
	case <-time.After(3 * time.Second):
		t.Error("no live message")
	}
}

func TestCallsToOthers(t *testing.T) {
	f := start(t, "2027-03-10T12:00")
	mum, o := f.parent(), newOther(t)
	o.put("POST /hook", js{})
	key := mum.ok("POST", "/api/hooks", js{"address": o.URL + "/hook?token=hidden", "kinds": []string{"notes"}})["secret"].(string)
	mum.ok("POST", "/api/c/tasks", js{"title": "Quiet"})
	mum.ok("POST", "/api/c/notes", js{"body": "The secret plan"})
	for i := 0; i < 100 && o.count("POST /hook") == 0; i++ {
		time.Sleep(30 * time.Millisecond)
	}
	b := o.last["POST /hook"]
	m := hmac.New(sha256.New, []byte(key))
	m.Write([]byte(o.head.Get("X-Family-Time") + "." + b))
	if o.count("POST /hook") != 1 || !strings.Contains(b, `"changed":"notes"`) || strings.Contains(b, "plan") || o.head.Get("X-Family-Signature") != "sha256="+hex.EncodeToString(m.Sum(nil)) {
		t.Fatalf("call: %d %s", o.count("POST /hook"), b)
	}
	h := mum.ok("GET", "/api/hooks", nil)["hooks"].([]any)[0].(js)
	if strings.Contains(fmt.Sprint(h), "hidden") || h["code"] != 200.0 {
		t.Errorf("shown: %v", h)
	}
	o.put("POST /hook", 500)
	for range 20 {
		if code, _ := mum.try("PATCH", "/api/hooks/"+h["id"].(string), js{"test": true}); code != 400 {
			t.Fatal("a failing test call must say so")
		}
	}
	if h = mum.ok("GET", "/api/hooks", nil)["hooks"].([]any)[0].(js); h["on"] != false {
		t.Errorf("after twenty failures: %v", h)
	}
}

func TestDisplayLinks(t *testing.T) {
	f := start(t, "2027-03-10T12:00") // a Wednesday
	mum := f.parent()
	me := mum.list("/api/c/people")[0]["id"]
	mum.ok("POST", "/api/c/events", js{"title": "Dentist <b>", "starts": "2027-03-10T15:00", "ends": "2027-03-10T15:30", "people": []any{me}})
	mum.ok("POST", "/api/c/events", js{"title": "Breakfast club", "starts": "2027-03-10T08:00", "ends": "2027-03-10T09:00"})
	mum.ok("POST", "/api/c/week_plan", js{"people": []any{me}, "type": "work", "title": "Office", "days": []int{3}, "starts": "09:00", "ends": "17:00", "every": 1})
	mum.ok("POST", "/api/c/week_plan", js{"people": []any{me}, "type": "work", "title": "Night duty", "days": []int{3}, "starts": "22:00", "ends": "06:00", "every": 2, "week": "2027-03-03"})
	link := mum.list2("POST", "/api/screens", js{"name": "Kitchen"})[0]["link"].(string)
	path := strings.TrimPrefix(link, f.url)
	code, b := f.guest().raw("GET", path+"?reload=0", nil)
	page := string(b)
	if code != 200 || !strings.Contains(page, "Dentist &lt;b&gt;") || strings.Contains(page, "Breakfast club") || !strings.Contains(page, "until 17:00") || strings.Contains(page, "Night duty") || strings.Contains(page, "http-equiv") || strings.Contains(page, "<script") {
		t.Fatalf("page: %d %s", code, page)
	}
	if _, b = f.guest().raw("GET", path+"?blocks=people&size=large", nil); strings.Contains(string(b), "Dentist") || !strings.Contains(string(b), `body class="large"`) {
		t.Errorf("options: %s", b)
	}
	s := mum.list("/api/screens")[0]
	if s["seen_at"] == 0.0 {
		t.Error("the last use is missing")
	}
	mum.ok("DELETE", "/api/screens/"+s["id"].(string), nil)
	if code, _ = f.guest().raw("GET", path, nil); code != 404 {
		t.Errorf("a revoked link: %d", code)
	}
}

func (u *user) list2(method, path string, body any) []map[string]any {
	u.t.Helper()
	in, _ := json.Marshal(body)
	code, b := u.raw(method, path, in)
	var l []map[string]any
	if err := json.Unmarshal(b, &l); err != nil || code != 200 {
		u.t.Fatalf("%s: %d %s", path, code, b)
	}
	return l
}

func TestWeather(t *testing.T) {
	f := start(t, "2027-03-10T12:00")
	mum, o := f.parent(), newOther(t)
	a, b := weatherAddress, placesAddress
	weatherAddress, placesAddress = o.URL+"/w", o.URL+"/p"
	defer func() { weatherAddress, placesAddress = a, b }()
	o.put("GET /p", js{"results": []js{{"name": "Springfield", "admin1": "North", "country": "Land", "latitude": 1.5, "longitude": 2.5}}})
	o.put("GET /w", js{"current": js{"temperature_2m": 7}})
	if p := mum.list("/api/weather/places?q=spring"); p[0]["detail"] != "North, Land" {
		t.Errorf("places: %v", p)
	}
	for range 3 {
		mum.ok("GET", "/api/weather?lat=1.5&lon=2.5", nil)
	}
	if o.count("GET /w") != 1 {
		t.Error("the weather is asked too often")
	}
	f.set("2027-03-10T13:00")
	o.put("GET /w", 500)
	if w := mum.ok("GET", "/api/weather?lat=1.5&lon=2.5", nil); w["current"] == nil {
		t.Error("older weather should be shown while the service is down")
	}
}

func TestHelper(t *testing.T) {
	f := start(t, "2027-03-10T12:00")
	mum, o := f.parent(), newOther(t)
	mum.ok("POST", "/api/c/people", js{"name": "Lena", "role": "child"})
	answer := `{"items":[{"kind":"event","title":"Dentist","date":"2027-03-12","time":"9:00","end_date":"","end_time":"","place":"","people":["Lena"],"amount":"","price":0,"category":"","repeat":"none"},{"kind":"shopping","title":"Milk","date":"","time":"","people":[],"amount":"2 l","price":null},{"kind":"spent","title":"Pizza","price":18.5,"date":"nonsense"},{"kind":"weapon","title":"x"}]}`
	o.put("POST /v1/messages", js{"stop_reason": "end_turn", "content": []js{{"type": "thinking"}, {"type": "text", "text": answer}}})
	o.put("POST /chat/completions", js{"choices": []js{{"finish_reason": "stop", "message": js{"content": "Here:\n```json\n" + answer + "\n```"}}}})
	o.put("POST /api/chat", js{"message": js{"content": answer}})
	o.put("POST /v1beta/models/m:generateContent", js{"candidates": []js{{"finishReason": "STOP", "content": js{"parts": []js{{"text": answer}}}}}})
	if code, _ := mum.try("POST", "/api/helper/ask", js{"text": "x"}); code != 400 {
		t.Error("the helper answered before it was set up")
	}
	for provider, header := range map[string]string{"claude": "X-Api-Key", "openai": "Authorization", "ollama": "Authorization", "gemini": "X-Goog-Api-Key"} {
		mum.ok("POST", "/api/helper", js{"provider": provider, "address": o.URL, "model": "m", "key": "topsecret", "test": true})
		l := mum.list2("POST", "/api/helper/ask", js{"text": "Dentist with Lena on Friday at 9, buy 2 l milk, 18.50 for pizza"})
		if len(l) != 3 || l[0]["time"] != "09:00" || len(l[0]["people"].([]any)) != 1 || l[1]["amount"] != "2 l" || l[2]["price"] != 18.5 || l[2]["date"] != "" {
			t.Errorf("%s: %v", provider, l)
		}
		if !strings.Contains(o.head.Get(header), "topsecret") {
			t.Errorf("%s: the key was not sent in %s", provider, header)
		}
	}
	h := mum.ok("GET", "/api/helper", nil)
	if strings.Contains(fmt.Sprint(h), "topsecret") || h["has_key"] != true {
		t.Errorf("settings: %v", h)
	}
	set := h["settings"].(js)
	for code, text := range map[int]string{401: "refused the key", 404: "does not know this model", 429: "asks to wait", 503: "overloaded"} {
		o.put("POST /v1/messages", code)
		if _, r := mum.try("POST", "/api/helper", js{"provider": "claude", "address": o.URL, "model": "m", "key": "k", "test": true}); !strings.Contains(fmt.Sprint(r), text) {
			t.Errorf("%d: %v", code, r)
		}
	}
	mum.ok("POST", "/api/helper", js{"provider": set["provider"], "address": set["address"], "model": "m", "off": true})
	if h = mum.ok("GET", "/api/helper", nil); h["has_key"] != true || mum.ok("GET", "/api/hello", nil)["helper"] != false {
		t.Errorf("turned off: %v", h)
	}
	mum.ok("POST", "/api/helper", js{"provider": "openai", "address": "https://elsewhere.example", "model": "m"})
	if mum.ok("GET", "/api/helper", nil)["has_key"] != false {
		t.Error("the key moved to another address")
	}
}

func TestHelperCooks(t *testing.T) {
	f := start(t, "2027-03-10T12:00")
	mum, o := f.parent(), newOther(t)
	mum.ok("POST", "/api/helper", js{"provider": "claude", "address": o.URL, "model": "m", "key": "k"})
	say := func(text string) {
		o.put("POST /v1/messages", js{"stop_reason": "end_turn", "usage": js{"input_tokens": 100, "output_tokens": 20}, "content": []js{{"type": "text", "text": text}}})
	}
	say(`{"title":"Soup","ingredients":["2 carrots"],"steps":["Cut","Boil"]}`)
	if r := mum.ok("POST", "/api/helper/recipe", js{"title": "BEST SOUP EVER!!", "ingredients": "carrots (2)", "steps": "cut and boil"}); r["title"] != "Soup" || r["used"] != 120.0 || len(r["steps"].([]any)) != 2 {
		t.Errorf("recipe: %v", r)
	}
	say(`{"title":"Soup","ingredients":[],"steps":["Cut"]}`)
	if code, _ := mum.try("POST", "/api/helper/recipe", js{"title": "Soup", "ingredients": "2 carrots", "steps": "cut"}); code != 400 {
		t.Error("the ingredients got lost without a word")
	}
	days := js{"days": []string{"2027-03-10", "2027-03-11", "2027-03-12"}}
	for i := range 5 {
		if i == 4 {
			if code, _ := mum.try("POST", "/api/helper/meals", days); code != 400 {
				t.Error("four recipes were enough")
			}
		}
		mum.ok("POST", "/api/c/recipes", js{"title": fmt.Sprintf("Dish %d", i+1)})
	}
	mum.ok("POST", "/api/c/meals", js{"date": "2027-03-11", "slot": "dinner", "title": "Pizza"})
	say(`{"dinners":[{"date":"2027-03-12","n":2},{"date":"2027-03-11","n":1},{"date":"2027-03-10","n":99},{"date":"2027-03-10","n":3},{"date":"2027-03-10","n":4},{"date":"2027-05-01","n":4}]}`)
	d := mum.ok("POST", "/api/helper/meals", days)["dinners"].([]any)
	if len(d) != 2 || d[0].(js)["date"] != "2027-03-10" || d[0].(js)["recipe"] == "" || d[1].(js)["date"] != "2027-03-12" {
		t.Errorf("dinners: %v", d)
	}
}

func TestWithdraw(t *testing.T) {
	f := start(t, "2027-03-10T12:00")
	mum, g := f.parent(), f.guest()
	in := js{"name": "Nina", "email": "nina@example.com", "password": "a long password"}
	g.ok("POST", "/api/requests", in)
	if code, _ := g.try("POST", "/api/requests/withdraw", js{"email": "nina@example.com", "password": "something else"}); code != 400 || len(mum.list("/api/requests")) != 1 {
		t.Error("somebody else took the request back")
	}
	g.ok("POST", "/api/requests/withdraw", in)
	if len(mum.list("/api/requests")) != 0 {
		t.Error("the request is still there")
	}
	g.ok("POST", "/api/requests", in)
}

func TestOutsideSignIn(t *testing.T) {
	f := start(t, "2027-03-10T12:00")
	mum, o := f.parent(), newOther(t)
	t.Setenv("VA_OIDC_ISSUER", o.URL)
	t.Setenv("VA_OIDC_ID", "app")
	t.Setenv("VA_OIDC_NAME", "Home key")
	o.put("GET /.well-known/openid-configuration", js{"issuer": o.URL, "authorization_endpoint": o.URL + "/auth", "token_endpoint": o.URL + "/token"})
	travel := func(u *user, start, sub, email, aud string) string {
		u.http.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
		defer func() { u.http.CheckRedirect = nil }()
		resp, err := u.http.Get(f.url + "/api/outside/start?" + start)
		if err != nil {
			t.Fatal(err)
		}
		to, _ := url.Parse(resp.Header.Get("Location"))
		q := to.Query()
		c, _ := json.Marshal(js{"iss": o.URL, "sub": sub, "aud": aud, "exp": f.s.now().Unix() + 300, "nonce": q.Get("nonce"), "email": email, "given_name": "Nina"})
		o.put("POST /token", js{"id_token": "e30." + b64.EncodeToString(c) + ".x"})
		if resp, err = u.http.Get(f.url + "/api/outside/back?code=c&state=" + q.Get("state")); err != nil {
			t.Fatal(err)
		}
		return resp.Header.Get("Location")
	}
	if d := f.guest().ok("GET", "/api/hello", nil)["door"].(js); d["name"] != "Home key" || d["passwords"] != true {
		t.Errorf("door: %v", d)
	}
	stranger := f.guest()
	if l := travel(stranger, "for=in", "1", "first@example.com", "app"); l != "/#/outside/used" {
		t.Errorf("the same address must not open the account: %s", l)
	}
	if l := travel(stranger, "for=in", "2", "nina@example.com", "app"); l != "/#/outside/closed" {
		t.Errorf("a stranger: %s", l)
	}
	if l := travel(stranger, "for=in", "2", "nina@example.com", "someone-else"); l != "/#/outside/failed" {
		t.Errorf("a token for another app: %s", l)
	}
	if l := travel(mum, "for=link", "1", "other@example.com", "app"); l != "/#/outside/linked" {
		t.Errorf("link: %s", l)
	}
	again := f.guest()
	if l := travel(again, "for=in", "1", "", "app"); l != "/" || again.ok("GET", "/api/hello", nil)["me"] == nil {
		t.Errorf("signing in: %s", l)
	}
	kid := mum.ok("POST", "/api/c/people", js{"name": "Lena", "role": "child"})["id"].(string)
	token := strings.Split(mum.ok("POST", "/api/people/"+kid+"/invite", nil)["link"].(string), "#")[1]
	lena := f.guest()
	if l := travel(lena, "for=in&invite="+token, "3", "lena@example.com", "app"); l != "/" {
		t.Errorf("invite: %s", l)
	}
	if code, _ := lena.try("DELETE", "/api/outside", nil); code != 400 {
		t.Error("the only way to sign in was removed")
	}
	lena.ok("POST", "/api/password", js{"new": "a brand new one"})
	lena.ok("DELETE", "/api/outside", nil)
	t.Setenv("VA_OIDC_JOIN", "1")
	if l := travel(stranger, "for=in", "2", "nina@example.com", "app"); l != "/#/outside/asked" {
		t.Errorf("asking: %s", l)
	}
	mum.ok("POST", "/api/requests/"+mum.list("/api/requests")[0]["id"].(string), js{"ok": true, "role": "parent"})
	if l := travel(stranger, "for=in", "2", "nina@example.com", "app"); l != "/" {
		t.Errorf("after being accepted: %s", l)
	}
	if err := f.s.detach("nina@example.com"); err != nil || stranger.ok("GET", "/api/hello", nil)["me"] != nil {
		t.Errorf("detached on the server: %v", err)
	}
}
