package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Looking things up on other servers: recipes on web pages and names of
// products. Private addresses are refused, see outsideClient.

func (s *server) fetch(address string, most int64) ([]byte, string, error) {
	u, err := url.Parse(address)
	if err != nil || u.Host == "" || u.Scheme != "https" && u.Scheme != "http" {
		return nil, "", bad("Enter a complete web address, starting with https://")
	}
	req, err := http.NewRequest("GET", address, nil)
	if err != nil {
		return nil, "", bad("Enter a complete web address, starting with https://")
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; FamilyApp/1.0)")
	req.Header.Set("Accept-Language", "en,de;q=0.8,*;q=0.5")
	resp, err := s.push.client.Do(req)
	if err != nil {
		return nil, "", bad("That page can't be reached. Check the address.")
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, "", bad(fmt.Sprintf("That page answered with code %d.", resp.StatusCode))
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, most+1))
	if err != nil || int64(len(b)) > most {
		return nil, "", bad("That page is too large or broke off.")
	}
	return b, resp.Header.Get("Content-Type"), nil
}

var (
	ldBlock = regexp.MustCompile(`(?is)<script[^>]*application/ld\+json[^>]*>(.*?)</script>`)
	htmlTag = regexp.MustCompile(`(?s)<[^>]*>`)
	spaces  = regexp.MustCompile(`[ \t\r\n\x{a0}]+`)
	isoTime = regexp.MustCompile(`^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?`)
	digits  = regexp.MustCompile(`\d+`)
)

func plain(v any) string {
	t, _ := v.(string)
	t = htmlTag.ReplaceAllString(html.UnescapeString(t), " ")
	return strings.TrimSpace(spaces.ReplaceAllString(html.UnescapeString(t), " "))
}

// findRecipe looks for the recipe that many pages describe for search engines
// (schema.org, as JSON inside the page).
func findRecipe(v any) map[string]any {
	switch x := v.(type) {
	case []any:
		for _, y := range x {
			if r := findRecipe(y); r != nil {
				return r
			}
		}
	case map[string]any:
		for _, t := range many(x["@type"]) {
			if t == "Recipe" {
				return x
			}
		}
		for _, k := range []string{"@graph", "mainEntity", "mainEntityOfPage", "itemListElement"} {
			if r := findRecipe(x[k]); r != nil {
				return r
			}
		}
	}
	return nil
}

func many(v any) []any {
	if l, ok := v.([]any); ok {
		return l
	}
	if v == nil {
		return nil
	}
	return []any{v}
}

func minutesOf(v any) int {
	m := isoTime.FindStringSubmatch(str(v))
	if m == nil {
		return 0
	}
	n := func(i int) int { k, _ := strconv.Atoi(m[i]); return k }
	return min(n(1)*1440+n(2)*60+n(3), 6000)
}

func stepsOf(v any) []string {
	var out []string
	for _, x := range many(v) {
		switch y := x.(type) {
		case string:
			for _, l := range strings.Split(regexp.MustCompile(`(?i)<br\s*/?>|</p>|</li>`).ReplaceAllString(y, "\n"), "\n") {
				if l = plain(l); l != "" {
					out = append(out, l)
				}
			}
		case map[string]any:
			if y["itemListElement"] != nil {
				out = append(out, stepsOf(y["itemListElement"])...)
			} else if t := plain(y["text"]); t != "" {
				out = append(out, t)
			} else if t := plain(y["name"]); t != "" {
				out = append(out, t)
			}
		}
	}
	return out
}

func recipeFrom(page string) map[string]any {
	for _, m := range ldBlock.FindAllStringSubmatch(page, 50) {
		var v any
		raw := strings.TrimSpace(m[1])
		if json.Unmarshal([]byte(raw), &v) != nil {
			// Some pages put real line breaks inside their texts.
			if json.Unmarshal([]byte(strings.NewReplacer("\n", " ", "\r", " ", "\t", " ").Replace(raw)), &v) != nil {
				continue
			}
		}
		r := findRecipe(v)
		if r == nil || plain(r["name"]) == "" {
			continue
		}
		var parts, tags []string
		for _, p := range many(first(r["recipeIngredient"], r["ingredients"])) {
			if t := plain(p); t != "" {
				parts = append(parts, clip(t, 300))
			}
		}
		for _, k := range many(first(r["keywords"], r["recipeCuisine"])) {
			for _, t := range strings.Split(plain(k), ",") {
				if t = strings.TrimSpace(t); t != "" && len(tags) < 6 && len(t) < 30 {
					tags = append(tags, t)
				}
			}
		}
		serves := 0
		for _, y := range many(r["recipeYield"]) {
			if n, ok := y.(float64); ok {
				serves = int(n)
			} else if d := digits.FindString(str(y)); d != "" {
				serves, _ = strconv.Atoi(d)
			}
			if serves > 0 {
				break
			}
		}
		prep, cook := minutesOf(r["prepTime"]), minutesOf(r["cookTime"])
		if prep+cook == 0 {
			cook = minutesOf(r["totalTime"])
		}
		picture := ""
		for _, p := range many(r["image"]) {
			if o, ok := p.(map[string]any); ok {
				p = o["url"]
			}
			if picture = str(p); picture != "" {
				break
			}
		}
		// The values for one portion, as "450 kcal" or "20 g".
		facts, _ := r["nutrition"].(map[string]any)
		value := func(name string, most int) int {
			n, _ := strconv.Atoi(digits.FindString(str(facts[name])))
			return min(n, most)
		}
		return map[string]any{"kcal": value("calories", 9999), "protein": value("proteinContent", 999), "carbs": value("carbohydrateContent", 999), "fat": value("fatContent", 999),
			"title": clip(plain(r["name"]), 300), "about": clip(plain(r["description"]), 2000), "serves": min(serves, 99), "prep": prep, "cook": cook,
			"parts": parts, "steps": clip(strings.Join(stepsOf(r["recipeInstructions"]), "\n"), 15000), "tags": tags, "picture_url": picture}
	}
	return nil
}

func first(v ...any) any {
	for _, x := range v {
		if x != nil {
			return x
		}
	}
	return nil
}

func (s *server) handleRecipeFetch(w http.ResponseWriter, r *http.Request, _ *person) error {
	var in struct{ Link string }
	if err := readJSON(r, &in); err != nil {
		return err
	}
	in.Link = strings.TrimSpace(in.Link)
	b, kind, err := s.fetch(in.Link, 5<<20)
	if err != nil {
		return err
	}
	if kind != "" && !strings.Contains(kind, "html") {
		return bad("That address is not a web page.")
	}
	out := recipeFrom(string(b))
	if out == nil {
		return bad("There is no recipe on that page that the app can read. You can copy it by hand.")
	}
	if p := str(out["picture_url"]); p != "" {
		if base, err := url.Parse(in.Link); err == nil {
			if u, err := base.Parse(p); err == nil {
				if id, err := s.fetchPicture(u.String()); err == nil {
					out["picture"] = id
				}
			}
		}
	}
	delete(out, "picture_url")
	out["link"] = in.Link
	return reply(w, out)
}

func (s *server) fetchPicture(address string) (string, error) {
	b, _, err := s.fetch(address, 3<<20)
	if err != nil {
		return "", err
	}
	return s.keepPicture(b)
}

// ---- Barcodes ----

const foodFacts = "https://world.openfoodfacts.org"

var barcodeForm = regexp.MustCompile(`^\d{8,14}$`)

// handleBarcode gives the name of a product: from the family's own products,
// or from Open Food Facts, which only ever gets the digits.
func (s *server) handleBarcode(w http.ResponseWriter, r *http.Request, _ *person) error {
	code := r.PathValue("code")
	if !barcodeForm.MatchString(code) {
		return bad("A barcode has 8 to 14 digits.")
	}
	var name string
	err := s.db.QueryRow("SELECT name FROM barcodes WHERE code=?", code).Scan(&name)
	if err == nil {
		return reply(w, map[string]any{"code": code, "name": name, "from": "family"})
	} else if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	out := map[string]any{"code": code, "name": "", "from": ""}
	b, _, err := s.fetch(s.foodFacts+"/api/v2/product/"+code+".json?fields=product_name,product_name_de,product_name_en,brands,quantity", 1<<20)
	if err != nil {
		out["problem"] = "Open Food Facts does not know this code or can't be reached. Type the name, and the app remembers it."
		return reply(w, out)
	}
	var got struct {
		Product struct {
			Name   string `json:"product_name"`
			NameDE string `json:"product_name_de"`
			NameEN string `json:"product_name_en"`
			Brands string `json:"brands"`
			Amount string `json:"quantity"`
		} `json:"product"`
	}
	_ = json.Unmarshal(b, &got)
	p := got.Product
	for _, n := range []string{p.Name, p.NameDE, p.NameEN} {
		if n = plain(n); n != "" {
			brand, _, _ := strings.Cut(plain(p.Brands), ",")
			if brand != "" && !strings.Contains(strings.ToLower(n), strings.ToLower(brand)) {
				n += ", " + brand
			}
			out["name"], out["amount"], out["from"] = clip(n, 200), clip(plain(p.Amount), 60), "Open Food Facts"
			return reply(w, out)
		}
	}
	out["problem"] = "Open Food Facts does not know this code or can't be reached. Type the name, and the app remembers it."
	return reply(w, out)
}

func checkPantry(_ *server, tx *sql.Tx, _, row map[string]any, _ *person) error {
	code := str(row["barcode"])
	if code == "" {
		return nil
	}
	if !barcodeForm.MatchString(code) {
		return bad("A barcode has 8 to 14 digits.")
	}
	now := time.Now().UnixMilli()
	_, err := tx.Exec("INSERT INTO barcodes(id,created_at,updated_at,created_by,code,name) VALUES(?,?,?,'',?,?) ON CONFLICT(code) DO UPDATE SET name=excluded.name, updated_at=excluded.updated_at", newID(), now, now, code, row["name"])
	return err
}
