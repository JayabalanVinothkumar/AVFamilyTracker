package main

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// One connector for each app, written from its public description of
// addresses and fields.

var connectors map[string]connector

func init() {
	connectors = map[string]connector{
		"mealie":        {test: testMealie, sync: syncMealie},
		"tandoor":       {test: testTandoor, sync: syncTandoor},
		"homeassistant": {test: testHomeAssistant, sync: syncHomeAssistant},
		"grocy":         {test: testGrocy, sync: syncGrocy},
		"homebox":       {test: testHomebox, sync: syncHomebox},
		"nextcloud":     {test: testNextcloud, sync: syncNextcloud, leave: leaveNextcloud},
		"immich":        {test: testImmich},
		"google":        {address: "https://www.googleapis.com/calendar/v3", test: testGoogle, sync: syncGoogle, leave: leaveGoogle},
	}
}

func tidyNumber(f float64) string { return strconv.FormatFloat(f, 'f', -1, 64) }

// inner is a unit, a food or a tag: only its name matters here.
type inner struct {
	Name string `json:"name"`
}

func nameOf(n *inner) string {
	if n == nil {
		return ""
	}
	return n.Name
}

func amountOf(q float64, unit string) string {
	if q == 0 {
		return ""
	}
	if q == 1 && unit == "" {
		return ""
	}
	return strings.TrimSpace(tidyNumber(q) + " " + unit)
}

func short(s string, n int) string { return clip(strings.TrimSpace(s), n) }

// ---- Mealie: recipes and what is left to buy ----

func testMealie(ctx context.Context, l *link) (map[string][]choice, error) {
	var lists struct {
		Items []choice `json:"items"`
	}
	_, err := l.ask(ctx, "GET", "/api/households/shopping/lists?page=1&perPage=100", nil, &lists)
	return map[string][]choice{"lists": lists.Items}, err
}

func syncMealie(ctx context.Context, l *link) (count, error) {
	var n count
	if l.on("recipes") {
		var all struct {
			Items []struct {
				ID, Slug, Name string
				DateUpdated    string `json:"dateUpdated"`
				UpdatedAt      string `json:"updatedAt"`
			} `json:"items"`
		}
		if _, err := l.ask(ctx, "GET", "/api/recipes?page=1&perPage=2000&orderBy=name&orderDirection=asc", nil, &all); err != nil {
			return n, err
		}
		var things []thing
		for _, r := range all.Items {
			things = append(things, thing{r.ID, r.UpdatedAt + r.DateUpdated, func() (map[string]any, error) { return mealieRecipe(ctx, l, r.Slug) }})
		}
		c, err := l.s.takeOver(l.kind, "recipes", things, false)
		if err != nil {
			return n, err
		}
		n.add(c)
	}
	if l.on("shopping") {
		to, err := l.mainList()
		if err != nil {
			return n, err
		}
		var all struct {
			Items []struct {
				ID             string
				Quantity       float64
				Checked        bool
				Note, Display  string
				Food, Unit     *inner
				ShoppingListID string `json:"shoppingListId"`
			} `json:"items"`
		}
		if _, err := l.ask(ctx, "GET", "/api/households/shopping/items?page=1&perPage=1000&queryFilter="+url.QueryEscape("checked = false"), nil, &all); err != nil {
			return n, err
		}
		only := map[string]bool{}
		for _, id := range l.list("lists") {
			only[id] = true
		}
		var things []thing
		for _, i := range all.Items {
			if i.Checked || len(only) > 0 && !only[i.ShoppingListID] {
				continue
			}
			name, amount, notes := nameOf(i.Food), amountOf(i.Quantity, nameOf(i.Unit)), i.Note
			if name == "" {
				if name, notes = i.Note, ""; name == "" {
					name, amount = i.Display, ""
				}
			}
			if name != "" {
				things = append(things, ready(i.ID, map[string]any{"list": to, "name": short(name, 200), "amount": amount, "notes": short(notes, 400)}))
			}
		}
		c, err := l.s.takeOver(l.kind, "shopping_items", things, true)
		if err != nil {
			return n, err
		}
		n.add(c)
	}
	return n, nil
}

func mealieRecipe(ctx context.Context, l *link, slug string) (map[string]any, error) {
	var r struct {
		ID, Name, Description string
		RecipeServings        float64 `json:"recipeServings"`
		RecipeYield           string  `json:"recipeYield"`
		PrepTime              string  `json:"prepTime"`
		PerformTime           string  `json:"performTime"`
		TotalTime             string  `json:"totalTime"`
		OrgURL                string  `json:"orgURL"`
		Image                 any     `json:"image"`
		Tags                  []inner
		RecipeIngredient      []struct {
			Quantity      float64
			Unit, Food    *inner
			Note, Display string
		} `json:"recipeIngredient"`
		RecipeInstructions []struct{ Title, Text string } `json:"recipeInstructions"`
	}
	if _, err := l.ask(ctx, "GET", "/api/recipes/"+url.PathEscape(slug), nil, &r); err != nil {
		if codeOf(err) == 404 {
			return nil, nil
		}
		return nil, err
	}
	parts := []any{}
	for _, i := range r.RecipeIngredient {
		name, note := nameOf(i.Food), i.Note
		if name == "" {
			name, note = note, ""
		}
		if name == "" {
			name = i.Display
		}
		if note != "" {
			name += ", " + note
		}
		parts = appendPart(parts, i.Quantity, nameOf(i.Unit), name)
	}
	var steps []string
	for _, s := range r.RecipeInstructions {
		steps = append(steps, plain(strings.ReplaceAll(s.Text, "\n", " ")))
	}
	serves := int(r.RecipeServings)
	if serves == 0 {
		serves, _ = strconv.Atoi(digits.FindString(r.RecipeYield))
	}
	prep, cook := wordsToMinutes(r.PrepTime), wordsToMinutes(r.PerformTime)
	if prep+cook == 0 {
		cook = wordsToMinutes(r.TotalTime)
	}
	v := recipeValues(r.Name, r.Description, serves, prep, cook, parts, steps, r.OrgURL)
	var tags []any
	for _, t := range r.Tags {
		tags = append(tags, short(t.Name, 60))
	}
	v["tags"] = tags
	if r.Image != nil && r.Image != "" {
		l.addPicture(ctx, v, "/api/media/recipes/"+url.PathEscape(r.ID)+"/images/min-original.webp")
	}
	return v, nil
}

func (l *link) addPicture(ctx context.Context, v map[string]any, path string) {
	b, err := l.ask(ctx, "GET", path, nil, nil)
	if err != nil || len(b) > 3<<20 {
		return // the recipe is what matters
	}
	if id, err := l.s.keepPicture(b); err == nil {
		v["picture"] = id
	}
}

func appendPart(parts []any, amount float64, unit, name string) []any {
	if name = short(name, 200); name == "" {
		return parts
	}
	p := map[string]any{"name": name, "unit": short(unit, 40)}
	if amount > 0 {
		p["amount"] = amount
	}
	return append(parts, p)
}

func recipeValues(title, about string, serves, prep, cook int, parts []any, steps []string, source string) map[string]any {
	v := map[string]any{"title": short(title, 200), "about": short(plain(about), 2000), "serves": max(serves, 0), "prep": max(prep, 0), "cook": max(cook, 0), "ingredients": parts, "steps": short(strings.Join(steps, "\n"), 15000)}
	if u, err := url.Parse(source); err == nil && u.Host != "" && (u.Scheme == "https" || u.Scheme == "http") {
		v["link"] = source
	}
	return v
}

var timeWords = regexp.MustCompile(`(?i)(\d+)\s*(d|h|m|std|stunden?|min)?`)

func wordsToMinutes(t string) int {
	if strings.HasPrefix(t, "P") {
		return minutesOf(t)
	}
	n := 0
	for _, m := range timeWords.FindAllStringSubmatch(t, 4) {
		k, _ := strconv.Atoi(m[1])
		switch u := strings.ToLower(m[2]); {
		case strings.HasPrefix(u, "d"):
			k *= 1440
		case strings.HasPrefix(u, "h"), strings.HasPrefix(u, "st"):
			k *= 60
		}
		n += k
	}
	return min(n, 6000)
}

// ---- Tandoor: recipes and the meal plan ----

func testTandoor(ctx context.Context, l *link) (map[string][]choice, error) {
	var page struct {
		Count *int `json:"count"`
	}
	_, err := l.ask(ctx, "GET", "/api/recipe/?page_size=1", nil, &page)
	if err == nil && page.Count == nil {
		err = bad("This address answers, but not like the app that is expected there.")
	}
	return nil, err
}

func syncTandoor(ctx context.Context, l *link) (count, error) {
	var n count
	if l.on("recipes") {
		var things []thing
		for page := 1; page <= 40; page++ {
			var p struct {
				Next    *string `json:"next"`
				Results []struct {
					ID        int64  `json:"id"`
					UpdatedAt string `json:"updated_at"`
				} `json:"results"`
			}
			if _, err := l.ask(ctx, "GET", fmt.Sprintf("/api/recipe/?page_size=100&page=%d", page), nil, &p); err != nil {
				return n, err
			}
			for _, r := range p.Results {
				things = append(things, thing{itoa(r.ID), r.UpdatedAt, func() (map[string]any, error) { return tandoorRecipe(ctx, l, r.ID) }})
			}
			if p.Next == nil {
				break
			}
		}
		c, err := l.s.takeOver(l.kind, "recipes", things, false)
		if err != nil {
			return n, err
		}
		n.add(c)
	}
	if l.on("meals") {
		recipes, err := l.s.takenOf(l.s.db, l.kind, "recipes")
		if err != nil {
			return n, err
		}
		today := l.s.now().In(l.s.home())
		b, err := l.ask(ctx, "GET", "/api/meal-plan/?page_size=200&from_date="+today.AddDate(0, 0, -7).Format(dateForm)+"&to_date="+today.AddDate(0, 0, 60).Format(dateForm), nil, nil)
		if err != nil {
			return n, err
		}
		type meal struct {
			ID           int64   `json:"id"`
			Title        string  `json:"title"`
			Servings     float64 `json:"servings"`
			Note         string  `json:"note"`
			FromDate     string  `json:"from_date"`
			MealTypeName string  `json:"meal_type_name"`
			RecipeName   string  `json:"recipe_name"`
			Recipe       *struct {
				ID   int64  `json:"id"`
				Name string `json:"name"`
			} `json:"recipe"`
		}
		var meals []meal
		if json.Unmarshal(b, &meals) != nil { // newer versions answer in pages
			var p struct {
				Results []meal `json:"results"`
			}
			if json.Unmarshal(b, &p) != nil {
				return n, bad("This address answers, but not like the app that is expected there.")
			}
			meals = p.Results
		}
		var things []thing
		for _, m := range meals {
			if len(m.FromDate) < 10 {
				continue
			}
			v := map[string]any{"date": m.FromDate[:10], "slot": slotOf(m.MealTypeName), "title": m.Title, "serves": int(m.Servings), "notes": short(m.Note, 400)}
			if m.Recipe != nil {
				if v["title"] == "" {
					v["title"] = m.Recipe.Name
				}
				if t, ok := recipes[itoa(m.Recipe.ID)]; ok {
					if _, err := getRow(l.s.db, collections["recipes"], t.row); err == nil {
						v["recipe"] = t.row
					}
				}
			}
			if v["title"] == "" {
				continue
			}
			things = append(things, ready(itoa(m.ID), v))
		}
		c, err := l.s.takeOver(l.kind, "meals", things, true)
		if err != nil {
			return n, err
		}
		n.add(c)
	}
	return n, nil
}

func slotOf(name string) string {
	name = strings.ToLower(name)
	for _, w := range [][]string{{"breakfast", "breakfast", "früh", "petit", "desayuno", "colazione", "café da manhã"}, {"lunch", "lunch", "mittag", "midi", "almuerzo", "pranzo", "almoço"}, {"snack", "snack", "kaffee", "goûter", "merienda", "zwischen"}} {
		for _, k := range w[1:] {
			if strings.Contains(name, k) {
				return w[0]
			}
		}
	}
	return "dinner"
}

func tandoorRecipe(ctx context.Context, l *link, id int64) (map[string]any, error) {
	var r struct {
		Name        string  `json:"name"`
		Description string  `json:"description"`
		Image       string  `json:"image"`
		Servings    float64 `json:"servings"`
		Working     int     `json:"working_time"`
		Waiting     int     `json:"waiting_time"`
		Source      string  `json:"source_url"`
		Keywords    []inner `json:"keywords"`
		Steps       []struct {
			Name        string `json:"name"`
			Instruction string `json:"instruction"`
			Ingredients []struct {
				Food     *inner  `json:"food"`
				Unit     *inner  `json:"unit"`
				Amount   float64 `json:"amount"`
				NoAmount bool    `json:"no_amount"`
				Note     string  `json:"note"`
				IsHeader bool    `json:"is_header"`
			} `json:"ingredients"`
		} `json:"steps"`
	}
	if _, err := l.ask(ctx, "GET", fmt.Sprintf("/api/recipe/%d/", id), nil, &r); err != nil {
		if codeOf(err) == 404 || codeOf(err) == 403 {
			return nil, nil
		}
		return nil, err
	}
	parts := []any{}
	var steps []string
	for _, s := range r.Steps {
		for _, i := range s.Ingredients {
			if i.IsHeader {
				continue
			}
			name := nameOf(i.Food)
			if i.Note != "" {
				name += ", " + i.Note
			}
			if i.NoAmount {
				i.Amount = 0
			}
			parts = appendPart(parts, i.Amount, nameOf(i.Unit), name)
		}
		for _, line := range strings.Split(s.Instruction, "\n") {
			if line = plain(strings.TrimLeft(line, "#*- ")); line != "" {
				steps = append(steps, line)
			}
		}
	}
	v := recipeValues(r.Name, r.Description, int(r.Servings), r.Working, r.Waiting, parts, steps, r.Source)
	var tags []any
	for _, k := range r.Keywords {
		tags = append(tags, short(k.Name, 60))
	}
	v["tags"] = tags
	// The picture may lie on another host; the key only goes to the app itself.
	if u, err := url.Parse(r.Image); err == nil && r.Image != "" && (u.Host == "" || u.Host == hostOf(l.address)) {
		l.addPicture(ctx, v, u.RequestURI())
	}
	return v, nil
}

// ---- Home Assistant: what is open on its lists ----

func testHomeAssistant(ctx context.Context, l *link) (map[string][]choice, error) {
	var all []struct {
		EntityID   string `json:"entity_id"`
		Attributes struct {
			Name string `json:"friendly_name"`
		} `json:"attributes"`
	}
	if _, err := l.ask(ctx, "GET", "/api/states", nil, &all); err != nil {
		return nil, err
	}
	lists := []choice{}
	for _, e := range all {
		if strings.HasPrefix(e.EntityID, "todo.") {
			name := e.Attributes.Name
			if name == "" {
				name = e.EntityID
			}
			lists = append(lists, choice{e.EntityID, name})
		}
	}
	return map[string][]choice{"lists": lists}, nil
}

func syncHomeAssistant(ctx context.Context, l *link) (count, error) {
	lists := l.list("lists")
	if len(lists) == 0 {
		return count{}, bad("Choose at least one list.")
	}
	to, err := l.mainList()
	if err != nil {
		return count{}, err
	}
	var answer struct {
		Response map[string]struct {
			Items []struct{ UID, Summary, Status, Description string } `json:"items"`
		} `json:"service_response"`
	}
	if _, err := l.ask(ctx, "POST", "/api/services/todo/get_items?return_response", map[string]any{"entity_id": lists, "status": []string{"needs_action"}}, &answer); err != nil {
		return count{}, err
	}
	if answer.Response == nil {
		return count{}, bad("This address answers, but not like the app that is expected there.")
	}
	var things []thing
	for _, entity := range lists {
		for _, i := range answer.Response[entity].Items {
			if i.Status != "" && i.Status != "needs_action" || strings.TrimSpace(i.Summary) == "" {
				continue
			}
			id := i.UID
			if id == "" {
				id = i.Summary
			}
			things = append(things, ready(entity+"/"+id, map[string]any{"list": to, "name": short(i.Summary, 200), "notes": short(i.Description, 400)}))
		}
	}
	return l.s.takeOver(l.kind, "shopping_items", things, true)
}

// ---- Grocy: shopping list and stock ----

// Grocy sends numbers as numbers or as texts, depending on its version.
type loose float64

func (f *loose) UnmarshalJSON(b []byte) error {
	v, _ := strconv.ParseFloat(strings.Trim(string(b), `"`), 64)
	*f = loose(v)
	return nil
}

func testGrocy(ctx context.Context, l *link) (map[string][]choice, error) {
	var info map[string]any
	_, err := l.ask(ctx, "GET", "/api/system/info", nil, &info)
	if err == nil && info["grocy_version"] == nil {
		err = bad("This address answers, but not like the app that is expected there.")
	}
	return nil, err
}

type grocyProduct struct {
	ID       loose  `json:"id"`
	Name     string `json:"name"`
	Unit     loose  `json:"qu_id_stock"`
	Location loose  `json:"location_id"`
}

func syncGrocy(ctx context.Context, l *link) (count, error) {
	var n count
	var products []grocyProduct
	var units, places []struct {
		ID   loose  `json:"id"`
		Name string `json:"name"`
	}
	for path, out := range map[string]any{"products": &products, "quantity_units": &units, "locations": &places} {
		if _, err := l.ask(ctx, "GET", "/api/objects/"+path, nil, out); err != nil {
			return n, err
		}
	}
	product, unit, place := map[loose]grocyProduct{}, map[loose]string{}, map[loose]string{}
	for _, p := range products {
		product[p.ID] = p
	}
	for _, u := range units {
		unit[u.ID] = u.Name
	}
	for _, p := range places {
		place[p.ID] = p.Name
	}
	if l.on("shopping") {
		to, err := l.mainList()
		if err != nil {
			return n, err
		}
		var items []struct {
			ID      loose  `json:"id"`
			Product loose  `json:"product_id"`
			Note    string `json:"note"`
			Amount  loose  `json:"amount"`
			Done    loose  `json:"done"`
			Unit    loose  `json:"qu_id"`
		}
		if _, err := l.ask(ctx, "GET", "/api/objects/shopping_list", nil, &items); err != nil {
			return n, err
		}
		var things []thing
		for _, i := range items {
			if i.Done != 0 {
				continue
			}
			p := product[i.Product]
			name, notes := p.Name, i.Note
			if name == "" {
				name, notes = i.Note, ""
			}
			if strings.TrimSpace(name) == "" {
				continue
			}
			u := unit[i.Unit]
			if u == "" {
				u = unit[p.Unit]
			}
			things = append(things, ready(tidyNumber(float64(i.ID)), map[string]any{"list": to, "name": short(name, 200), "amount": amountOf(float64(i.Amount), u), "notes": short(notes, 400)}))
		}
		c, err := l.s.takeOver(l.kind, "shopping_items", things, true)
		if err != nil {
			return n, err
		}
		n.add(c)
	}
	if l.on("pantry") {
		var stock []struct {
			Product loose  `json:"product_id"`
			Amount  loose  `json:"amount"`
			Best    string `json:"best_before_date"`
		}
		if _, err := l.ask(ctx, "GET", "/api/stock", nil, &stock); err != nil {
			return n, err
		}
		var things []thing
		for _, i := range stock {
			p := product[i.Product]
			if p.Name == "" || i.Amount <= 0 {
				continue
			}
			v := map[string]any{"name": short(p.Name, 200), "amount": strings.TrimSpace(tidyNumber(float64(i.Amount)) + " " + unit[p.Unit]), "place": placeOf(place[p.Location]), "use_by": ""}
			if _, err := time.Parse(dateForm, i.Best); err == nil && !strings.HasPrefix(i.Best, "2999") { // 2999 means never
				v["use_by"] = i.Best
			}
			things = append(things, ready(tidyNumber(float64(i.Product)), v))
		}
		c, err := l.s.takeOver(l.kind, "pantry", things, true)
		if err != nil {
			return n, err
		}
		n.add(c)
	}
	return n, nil
}

func placeOf(name string) string {
	name = strings.ToLower(name)
	for _, w := range [][]string{{"freezer", "freez", "tiefk", "gefrier", "congel"}, {"fridge", "fridge", "refrig", "kühl", "frigo", "nevera", "geladeira"}, {"cupboard", "cupboard", "pantry", "vorrat", "schrank", "placard", "despensa", "dispensa"}} {
		for _, k := range w[1:] {
			if strings.Contains(name, k) {
				return w[0]
			}
		}
	}
	return "other"
}

// ---- Homebox: maintenance, warranties, where things are ----

type boxItem struct {
	ID       string  `json:"id"`
	Name     string  `json:"name"`
	Quantity float64 `json:"quantity"`
	Location *struct {
		ID, Name string
	} `json:"location"`
	Parent *struct {
		ID, Name string
	} `json:"parent"`
	Type *struct {
		IsLocation bool `json:"isLocation"`
	} `json:"entityType"`
	WarrantyExpires string `json:"warrantyExpires"`
}

func (i boxItem) place() string {
	if i.Location != nil {
		return i.Location.Name
	}
	if i.Parent != nil {
		return i.Parent.Name
	}
	return ""
}

// boxItems asks newer versions, which call everything an entity, and falls
// back to the address of older ones.
func boxItems(ctx context.Context, l *link, q url.Values) ([]boxItem, bool, error) {
	var page struct {
		Items []boxItem `json:"items"`
	}
	_, err := l.ask(ctx, "GET", "/api/v1/entities?"+q.Encode(), nil, &page)
	newer := true
	if codeOf(err) == 404 {
		newer = false
		_, err = l.ask(ctx, "GET", "/api/v1/items?"+q.Encode(), nil, &page)
	}
	var out []boxItem
	for _, i := range page.Items {
		if i.Type == nil || !i.Type.IsLocation {
			out = append(out, i)
		}
	}
	return out, newer, err
}

// boxSignIn accepts a key, or the e-mail and password of an account.
func boxSignIn(ctx context.Context, l *link) error {
	if l.login == "" || l.token != "" {
		return nil
	}
	var t struct {
		Token string `json:"token"`
	}
	key := l.key
	l.key = ""
	defer func() { l.key = key }()
	if _, err := l.ask(ctx, "POST", "/api/v1/users/login", map[string]any{"username": l.login, "password": key, "stayLoggedIn": false}, &t); err != nil {
		if codeOf(err) >= 500 {
			return bad("The other app refused the key or password.")
		}
		return err
	}
	l.token = strings.TrimPrefix(t.Token, "Bearer ")
	return nil
}

func testHomebox(ctx context.Context, l *link) (map[string][]choice, error) {
	if err := boxSignIn(ctx, l); err != nil {
		return nil, err
	}
	_, newer, err := boxItems(ctx, l, url.Values{"page": {"1"}, "pageSize": {"1"}})
	if err != nil {
		return nil, err
	}
	places, err := boxPlaces(ctx, l, newer)
	return map[string][]choice{"places": places}, err
}

func boxPlaces(ctx context.Context, l *link, newer bool) ([]choice, error) {
	places := []choice{}
	if !newer {
		_, err := l.ask(ctx, "GET", "/api/v1/locations", nil, &places)
		return places, err
	}
	var types []struct {
		ID         string `json:"id"`
		IsLocation bool   `json:"isLocation"`
	}
	if _, err := l.ask(ctx, "GET", "/api/v1/entity-types", nil, &types); err != nil {
		return places, err
	}
	q := url.Values{"page": {"1"}, "pageSize": {"500"}}
	for _, t := range types {
		if t.IsLocation {
			q.Add("entityTypeIds", t.ID)
		}
	}
	if len(q["entityTypeIds"]) == 0 {
		return places, nil
	}
	var page struct {
		Items []choice `json:"items"`
	}
	_, err := l.ask(ctx, "GET", "/api/v1/entities?"+q.Encode(), nil, &page)
	return append(places, page.Items...), err
}

func syncHomebox(ctx context.Context, l *link) (count, error) {
	if err := boxSignIn(ctx, l); err != nil {
		return count{}, err
	}
	var things []thing
	dated := func(id, title, notes, day string) {
		if len(day) > 10 {
			day = day[:10]
		}
		if d, err := time.Parse(dateForm, day); err == nil && d.Year() > 1900 {
			things = append(things, ready(id, map[string]any{"title": short(title, 200), "all_day": true, "starts": day, "ends": day, "notes": short(notes, 2000), "reminders": []any{-9 * 60.0}}))
		}
	}
	if l.on("maintenance") {
		var all []struct {
			ID, Name, Description string
			ItemName              string `json:"itemName"`
			ScheduledDate         string `json:"scheduledDate"`
			CompletedDate         string `json:"completedDate"`
		}
		if _, err := l.ask(ctx, "GET", "/api/v1/maintenance?status=scheduled", nil, &all); err != nil {
			return count{}, err
		}
		for _, m := range all {
			dated("m/"+m.ID, m.ItemName+": "+m.Name, m.Description, m.ScheduledDate)
		}
	}
	if l.on("warranty") {
		items, newer, err := boxItems(ctx, l, url.Values{"page": {"1"}, "pageSize": {"1000"}})
		if err != nil {
			return count{}, err
		}
		path := "/api/v1/items/"
		if newer {
			path = "/api/v1/entities/"
		}
		for _, i := range items {
			var full boxItem
			if _, err := l.ask(ctx, "GET", path+url.PathEscape(i.ID), nil, &full); err != nil {
				if codeOf(err) == 404 {
					continue
				}
				return count{}, err
			}
			dated("w/"+i.ID, "Warranty ends: "+full.Name, full.place(), full.WarrantyExpires)
		}
	}
	return l.s.takeOver(l.kind, "events", things, true)
}

func (s *server) handleBoxSearch(w http.ResponseWriter, r *http.Request, _ *person) error {
	l, err := s.linkOf("homebox")
	if err != nil {
		return err
	}
	if err := boxSignIn(r.Context(), l); err != nil {
		return asBad(err)
	}
	items, _, err := boxItems(r.Context(), l, url.Values{"q": {short(r.URL.Query().Get("q"), 100)}, "page": {"1"}, "pageSize": {"30"}})
	if err != nil {
		return asBad(err)
	}
	out := []map[string]any{}
	for _, i := range items {
		out = append(out, map[string]any{"id": i.ID, "name": i.Name, "place": i.place(), "quantity": i.Quantity})
	}
	return reply(w, out)
}

func (s *server) handleBoxAdd(w http.ResponseWriter, r *http.Request, _ *person) error {
	var in struct {
		Name     string
		Quantity float64
	}
	if err := readJSON(r, &in); err != nil {
		return err
	}
	if in.Name = short(in.Name, 200); in.Name == "" {
		return bad("Fill in the name.")
	}
	l, err := s.linkOf("homebox")
	if err != nil {
		return err
	}
	if err := boxSignIn(r.Context(), l); err != nil {
		return asBad(err)
	}
	place := str(l.options["place"])
	v := map[string]any{"name": in.Name, "quantity": max(in.Quantity, 1), "description": ""}
	if place != "" {
		v["parentId"], v["locationId"] = place, place
	}
	_, err = l.ask(r.Context(), "POST", "/api/v1/entities", v, nil)
	if c := codeOf(err); c == 404 || c == 405 {
		delete(v, "parentId")
		_, err = l.ask(r.Context(), "POST", "/api/v1/items", v, nil)
	}
	if err != nil {
		return asBad(err)
	}
	return reply(w, map[string]any{"ok": true})
}

// ---- Nextcloud: chosen calendars ----

func testNextcloud(ctx context.Context, l *link) (map[string][]choice, error) {
	if l.login == "" {
		return nil, bad("Fill in the user name.")
	}
	b, err := l.ask(ctx, "PROPFIND", "/remote.php/dav/calendars/"+url.PathEscape(l.login)+"/", `<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:displayname/><d:resourcetype/><c:supported-calendar-component-set/></d:prop></d:propfind>`, nil)
	if err != nil {
		return nil, err
	}
	var all struct {
		Responses []struct {
			Href string `xml:"href"`
			Name string `xml:"propstat>prop>displayname"`
			Type struct {
				Calendar *struct{} `xml:"urn:ietf:params:xml:ns:caldav calendar"`
			} `xml:"propstat>prop>resourcetype"`
			Holds []struct {
				Name string `xml:"name,attr"`
			} `xml:"propstat>prop>supported-calendar-component-set>comp"`
		} `xml:"response"`
	}
	if err := xml.Unmarshal(b, &all); err != nil {
		return nil, bad("This address answers, but not like the app that is expected there.")
	}
	list := []choice{}
	for _, r := range all.Responses {
		events := len(r.Holds) == 0
		for _, h := range r.Holds {
			events = events || h.Name == "VEVENT"
		}
		if r.Type.Calendar != nil && events && strings.HasPrefix(r.Href, "/") {
			list = append(list, choice{r.Href, r.Name})
		}
	}
	return map[string][]choice{"calendars": list}, nil
}

// syncNextcloud keeps one outside calendar for each chosen one. From there on
// they behave like every other calendar the family follows.
func syncNextcloud(ctx context.Context, l *link) (count, error) {
	var n count
	choices, err := testNextcloud(ctx, l)
	if err != nil {
		return n, err
	}
	if err := l.forgetDeleted(); err != nil {
		return n, err
	}
	u, _ := url.Parse(l.address)
	var things []thing
	want := map[string]bool{}
	for _, id := range l.list("calendars") {
		want[id] = true
	}
	for _, c := range choices["calendars"] {
		if want[c.ID] {
			// Only the address decides about a change, so that a new name or
			// colour given here stays.
			things = append(things, thing{c.ID, l.address, func() (map[string]any, error) {
				v := map[string]any{"name": c.Name, "url": u.Scheme + "://" + u.Host + c.ID + "?export", "source": "nextcloud"}
				if had, err := l.s.takenOf(l.s.db, l.kind, "outside_calendars"); err == nil && had[c.ID].row != "" {
					delete(v, "name")
				} else {
					v["color"] = "#1F7FD1"
				}
				return v, nil
			}})
		}
	}
	if n, err = l.s.takeOver(l.kind, "outside_calendars", things, false); err != nil {
		return n, err
	}
	had, err := l.s.takenOf(l.s.db, l.kind, "outside_calendars")
	if err != nil {
		return n, err
	}
	for id, h := range had {
		if want[id] {
			if _, err := getRow(l.s.db, collections["outside_calendars"], h.row); err == nil {
				l.s.refreshOne(h.row)
			}
		} else if l.s.dropNextcloud(h.row) == nil {
			n.Removed++
		}
	}
	return n, nil
}

// forgetDeleted takes calendars out of the choice that the family deleted in
// the settings, so that they don't come back.
func (l *link) forgetDeleted() error {
	had, err := l.s.takenOf(l.s.db, l.kind, "outside_calendars")
	if err != nil {
		return err
	}
	gone := false
	for id, h := range had {
		if _, err := getRow(l.s.db, collections["outside_calendars"], h.row); err == nil {
			continue
		}
		gone = true
		left := []any{}
		for _, c := range l.list("calendars") {
			if c != id {
				left = append(left, c)
			}
		}
		l.options["calendars"] = left
		if err := l.s.dropNextcloud(h.row); err != nil {
			return err
		}
	}
	if !gone {
		return nil
	}
	options, _ := json.Marshal(l.options)
	_, err = l.s.db.Exec("UPDATE connections SET options=? WHERE kind=?", string(options), l.kind)
	return err
}

func (s *server) dropNextcloud(row string) error {
	for _, q := range []string{"DELETE FROM outside_events WHERE calendar=?", "DELETE FROM outside_calendars WHERE id=?", "DELETE FROM taken WHERE kind='nextcloud' AND row=?"} {
		if _, err := s.db.Exec(q, row); err != nil {
			return err
		}
	}
	s.changed("outside_calendars", "calendar")
	return nil
}

func leaveNextcloud(_ context.Context, l *link) {
	had, _ := l.s.takenOf(l.s.db, l.kind, "outside_calendars")
	for _, h := range had {
		_ = l.s.dropNextcloud(h.row)
	}
}

// ---- Immich: photos for the wall display ----

func testImmich(ctx context.Context, l *link) (map[string][]choice, error) {
	var albums []struct {
		ID   string `json:"id"`
		Name string `json:"albumName"`
		N    int    `json:"assetCount"`
	}
	if _, err := l.ask(ctx, "GET", "/api/albums", nil, &albums); err != nil {
		return nil, err
	}
	if _, err := immichPhotos(ctx, l, 1); err != nil {
		return nil, err
	}
	list := []choice{}
	for _, a := range albums {
		list = append(list, choice{a.ID, fmt.Sprintf("%s (%d)", a.Name, a.N)})
	}
	return map[string][]choice{"albums": list}, nil
}

func immichPhotos(ctx context.Context, l *link, n int) ([]string, error) {
	q := map[string]any{"size": n, "type": "IMAGE"}
	switch str(l.options["from"]) {
	case "favourites":
		q["isFavorite"] = true
	case "albums":
		if a := l.list("albums"); len(a) > 0 {
			q["albumIds"] = a
		}
	}
	var photos []struct {
		ID string `json:"id"`
	}
	if _, err := l.ask(ctx, "POST", "/api/search/random", q, &photos); err != nil {
		return nil, err
	}
	ids := []string{}
	for _, p := range photos {
		ids = append(ids, p.ID)
	}
	return ids, nil
}

var photoID = regexp.MustCompile(`^[0-9a-fA-F-]{36}$`)

func (s *server) handlePhotos(w http.ResponseWriter, r *http.Request, _ *person) error {
	l, err := s.linkOf("immich")
	if err != nil {
		return reply(w, []string{}) // not connected is nothing special
	}
	ids, err := immichPhotos(r.Context(), l, 40)
	if err != nil {
		return asBad(err)
	}
	return reply(w, ids)
}

func (s *server) handlePhoto(w http.ResponseWriter, r *http.Request, _ *person) error {
	id := r.PathValue("id")
	if !photoID.MatchString(id) {
		return errGone
	}
	l, err := s.linkOf("immich")
	if err != nil {
		return err
	}
	b, err := l.ask(r.Context(), "GET", "/api/assets/"+id+"/thumbnail?size=preview", nil, nil)
	if err != nil {
		return asBad(err)
	}
	kind := http.DetectContentType(b)
	if !strings.HasPrefix(kind, "image/") || strings.Contains(kind, "svg") {
		return bad("That is not a picture.")
	}
	w.Header().Set("Content-Type", kind)
	w.Header().Set("Cache-Control", "private, max-age=3600")
	_, err = w.Write(b)
	return err
}
