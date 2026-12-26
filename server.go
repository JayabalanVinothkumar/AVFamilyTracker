package main

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"path"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

//go:embed web
var webFiles embed.FS

type server struct {
	db        *sql.DB
	place     atomic.Pointer[time.Location] // where the family lives
	key       []byte                        // for secrets in the database
	foodFacts string
	baseURL   string // https://… as the family types it
	dataDir   string
	now       func() time.Time
	version   string
	pages     map[string]page
	live      hub
	tries     limiter
	hashing   chan struct{} // password checks use memory, so few run at once
	push      pusher
	backups   struct {
		sync.Mutex
		problem string
		failed  time.Time
	}
	refreshing sync.Mutex
	connect    *http.Client // for apps that the parents connected
	syncing    sync.Mutex
	soonLock   sync.Mutex
	soon       *time.Timer
	hooks      hookQueue
	weather    weatherStore
}

type page struct {
	kind string
	body []byte
}

func (s *server) home() *time.Location { return s.place.Load() }

func (s *server) today() string { return s.now().In(s.home()).Format(dateForm) }

// ---- Errors and replies ----

type userError struct {
	code int
	text string
}

func (e *userError) Error() string { return e.text }

func bad(text string) error { return &userError{400, text} }

var (
	errGone    = &userError{404, "This was deleted in the meantime."}
	errParents = &userError{403, "Only a parent can change this."}
	errSignIn  = &userError{401, "Sign in first."}
)

func reply(w http.ResponseWriter, v any) error {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	return json.NewEncoder(w).Encode(v)
}

func readJSON(r *http.Request, v any) error {
	d := json.NewDecoder(io.LimitReader(r.Body, 1<<20))
	if err := d.Decode(v); err != nil {
		return bad("The request could not be read.")
	}
	return nil
}

type handler func(http.ResponseWriter, *http.Request, *person) error

type access int

const (
	open    access = iota // also without signing in
	member                // everyone in the family
	parents               // parents only
)

func (s *server) route(mux *http.ServeMux, pattern string, who access, h handler) {
	mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		err := func() error {
			if r.Method != "GET" && !s.sameSite(r) {
				return &userError{403, "This request did not come from the app."}
			}
			me, err := s.whoIs(w, r)
			if err != nil {
				return err
			}
			if who != open && me == nil {
				return errSignIn
			}
			if who == parents && !me.parent() {
				return errParents
			}
			return h(w, r, me)
		}()
		s.answerError(w, r, err)
	})
}

func (s *server) answerError(w http.ResponseWriter, r *http.Request, err error) {
	if err == nil {
		return
	}
	var u *userError
	if !errors.As(err, &u) {
		log.Printf("%s %s: %v", r.Method, r.URL.Path, err)
		u = &userError{500, "Something went wrong on the server. Try again."}
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(u.code)
	json.NewEncoder(w).Encode(map[string]string{"error": u.text})
}

// sameSite refuses changes that another website tries to send with the
// family's cookie: such a site can't add the header, nor fake its origin.
func (s *server) sameSite(r *http.Request) bool {
	if r.Header.Get("X-VA-Family") != "1" {
		return false
	}
	o := r.Header.Get("Origin")
	return o == "" || o == s.baseURL
}

func clientIP(r *http.Request) string {
	host, _, _ := net.SplitHostPort(r.RemoteAddr)
	if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
		// Caddy on the same machine adds the real address at the end.
		parts := strings.Split(r.Header.Get("X-Forwarded-For"), ",")
		if last := strings.TrimSpace(parts[len(parts)-1]); last != "" {
			return last
		}
	}
	return host
}

func (s *server) handler() http.Handler {
	mux := http.NewServeMux()
	s.route(mux, "GET /api/hello", open, s.handleHello)
	s.route(mux, "POST /api/setup", open, s.handleSetup)
	s.route(mux, "POST /api/sign-in", open, s.handleSignIn)
	s.route(mux, "POST /api/sign-out", member, s.handleSignOut)
	s.route(mux, "POST /api/sign-out-everywhere", member, s.handleSignOutEverywhere)
	s.route(mux, "POST /api/password", member, s.handlePassword)
	s.route(mux, "GET /api/invite/{token}", open, s.handleInviteInfo)
	s.route(mux, "POST /api/invite/{token}", open, s.handleInviteAccept)
	s.route(mux, "DELETE /api/people/{id}/login", member, s.handleRemoveLogin)
	s.route(mux, "POST /api/people/{id}/invite", parents, s.handleInvite)

	s.route(mux, "GET /api/c/{name}", member, s.handleList)
	s.route(mux, "POST /api/c/{name}", member, s.handleCreate)
	s.route(mux, "PATCH /api/c/{name}/{id}", member, s.handleChange)
	s.route(mux, "DELETE /api/c/{name}/{id}", member, s.handleRemove)

	s.route(mux, "GET /api/calendar", member, s.handleCalendar)
	s.route(mux, "POST /api/events/{id}/dates/{date}", member, s.handleChangeOne)
	s.route(mux, "POST /api/calendar/import", member, s.handleImportFile)
	s.route(mux, "GET /api/calendar/link", member, s.handleLink)
	s.route(mux, "POST /api/calendar/link", parents, s.handleNewLink)
	s.route(mux, "POST /api/calendar/refresh", parents, s.handleRefresh)
	s.route(mux, "GET /calendar-link/{token}", open, s.handleCalendarFile)

	s.route(mux, "POST /api/shopping/{id}/clear", member, s.handleClearBought)
	s.route(mux, "POST /api/shopping/{id}/copy", member, s.handleCopyList)
	s.route(mux, "GET /api/money", member, s.handleMoney)

	s.route(mux, "POST /api/pictures", member, s.handlePictureIn)
	s.route(mux, "GET /api/pictures/{id}", member, s.handlePictureOut)

	s.route(mux, "GET /api/notifications", member, s.handleNotifications)
	s.route(mux, "POST /api/notifications", member, s.handleNotificationsOn)
	s.route(mux, "PATCH /api/notifications", member, s.handleNotificationsWants)
	s.route(mux, "DELETE /api/notifications", member, s.handleNotificationsOff)
	s.route(mux, "POST /api/notifications/test", member, s.handleNotificationsTest)

	s.route(mux, "PATCH /api/family", parents, s.handleFamily)
	s.route(mux, "PATCH /api/me", member, s.handleMe)
	s.route(mux, "POST /api/requests", open, s.handleAskToJoin)
	s.route(mux, "POST /api/requests/withdraw", open, s.handleWithdraw)
	s.route(mux, "GET /api/requests", parents, s.handleRequests)
	s.route(mux, "POST /api/requests/{id}", parents, s.handleAnswerRequest)
	s.route(mux, "POST /api/forgot", open, s.handleForgot)
	s.route(mux, "GET /api/news", member, s.handleNews)
	s.route(mux, "POST /api/news", member, s.handleNewsRead)
	s.route(mux, "POST /api/tasks/{id}/review", parents, s.handleReview)
	s.route(mux, "POST /api/points", parents, s.handlePoints)
	s.route(mux, "POST /api/goals/{id}/reached", parents, s.handleGoalReached)
	s.route(mux, "POST /api/posts/{id}/seen", member, s.handleSeen)
	s.route(mux, "POST /api/events/{id}/cost", parents, s.handleCost)
	s.route(mux, "POST /api/money/{kind}/{id}/event", parents, s.handleMoneyEvent)
	s.route(mux, "POST /api/recipes/fetch", member, s.handleRecipeFetch)
	s.route(mux, "GET /api/barcode/{code}", member, s.handleBarcode)
	s.route(mux, "POST /api/import", parents, s.handleImport)
	s.route(mux, "GET /api/export", parents, s.handleExport)
	s.route(mux, "GET /api/backup", parents, s.handleBackupFile)
	s.route(mux, "GET /api/live", member, s.handleLive)
	s.route(mux, "/api/", open, func(http.ResponseWriter, *http.Request, *person) error { return errGone })
	s.route(mux, "GET /api/connections", parents, s.handleConnections)
	s.route(mux, "POST /api/connections/{kind}", parents, s.handleConnect)
	s.route(mux, "DELETE /api/connections/{kind}", parents, s.handleDisconnect)
	s.route(mux, "GET /api/connections/{kind}/choices", parents, s.handleChoices)
	s.route(mux, "POST /api/connections/{kind}/sync", parents, s.handleSync)
	s.route(mux, "POST /api/google/start", parents, s.handleGoogleStart)
	s.route(mux, "GET /api/google/back", open, s.handleGoogleBack)
	s.route(mux, "GET /api/inventory", member, s.handleBoxSearch)
	s.route(mux, "POST /api/inventory", member, s.handleBoxAdd)
	s.route(mux, "GET /api/photos", member, s.handlePhotos)
	s.route(mux, "GET /api/photos/{id}", member, s.handlePhoto)
	s.route(mux, "GET /api/weather", member, s.handleWeather)
	s.route(mux, "GET /api/weather/places", member, s.handlePlaces)

	s.route(mux, "GET /api/helper", parents, s.handleHelper)
	s.route(mux, "POST /api/helper", parents, s.handleHelperSave)
	s.route(mux, "POST /api/helper/ask", member, s.handleHelperAsk)
	s.route(mux, "POST /api/helper/recipe", member, s.handleHelperRecipe)
	s.route(mux, "POST /api/helper/meals", member, s.handleHelperMeals)

	s.route(mux, "GET /api/programs", parents, s.handlePrograms)
	s.route(mux, "POST /api/programs", parents, s.handleNewProgram)
	s.route(mux, "DELETE /api/programs/{id}", parents, s.handleRemoveFrom("programs"))
	s.route(mux, "GET /api/hooks", parents, s.handleHooks)
	s.route(mux, "POST /api/hooks", parents, s.handleNewHook)
	s.route(mux, "PATCH /api/hooks/{id}", parents, s.handleHook)
	s.route(mux, "DELETE /api/hooks/{id}", parents, s.handleRemoveFrom("hooks"))
	s.route(mux, "GET /api/screens", parents, s.handleScreens)
	s.route(mux, "POST /api/screens", parents, s.handleNewScreen)
	s.route(mux, "DELETE /api/screens/{id}", parents, s.handleRemoveFrom("screens"))
	s.route(mux, "GET /show/{token}", open, s.handleShow)
	s.programRoutes(mux)

	s.route(mux, "GET /api/outside/start", open, s.handleOutsideStart)
	s.route(mux, "GET /api/outside/back", open, s.handleOutsideBack)
	s.route(mux, "DELETE /api/outside", member, s.handleUnlink)

	s.route(mux, "GET /api/phone", member, s.handlePhone)
	s.route(mux, "GET /api/phone/pass", member, s.handlePhonePass)
	s.route(mux, "POST /api/phone/sign-in", open, s.handlePhoneSignIn)

	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		if err := s.db.PingContext(r.Context()); err != nil {
			http.Error(w, "database", 503)
			return
		}
		fmt.Fprintln(w, "ok", appVersion)
	})
	mux.HandleFunc("/", s.handlePage)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "same-origin")
		h.Set("X-Robots-Tag", "noindex, nofollow")
		h.Set("Content-Security-Policy", "default-src 'self'; img-src 'self' blob: data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
		if r.URL.Path != "/api/live" && r.URL.Path != "/api/v1/live" {
			most := int64(8 << 20)
			switch r.URL.Path {
			case "/api/import":
				most = 200 << 20
			case "/api/calendar/import":
				most = maxCalendarFile + 1
			}
			r.Body = http.MaxBytesReader(w, r.Body, most)
		}
		mux.ServeHTTP(w, r)
	})
}

// ---- Pages ----

// loadPages prepares all files of the app once. /calendar is the same app
// with its own name, icon and start view, so that it can sit on the Home
// Screen next to the full one.
func (s *server) loadPages() error {
	s.pages = map[string]page{}
	sum := sha256.New()
	var names []string
	err := fs.WalkDir(webFiles, "web", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := webFiles.ReadFile(p)
		if err != nil {
			return err
		}
		name := strings.TrimPrefix(p, "web")
		fmt.Fprintf(sum, "%s %d\n", name, len(b))
		sum.Write(b)
		kind := mime.TypeByExtension(path.Ext(p))
		switch path.Ext(p) {
		case ".webmanifest":
			kind = "application/manifest+json"
		case ".woff2":
			kind = "font/woff2"
		case ".js":
			kind = "text/javascript; charset=utf-8"
		}
		s.pages[name] = page{kind, b}
		// Pictures of food are kept on the phone once they were shown, not all at once.
		if name != "/index.html" && name != "/sw.js" && !strings.HasPrefix(name, "/food/") {
			names = append(names, name)
		}
		return nil
	})
	if err != nil {
		return err
	}
	s.version = hex.EncodeToString(sum.Sum(nil))[:12]
	index := string(s.pages["/index.html"].body)
	fill := func(app, title, icon, manifest, color string) page {
		return page{"text/html; charset=utf-8", []byte(strings.NewReplacer("{{app}}", app, "{{title}}", title, "{{icon}}", icon, "{{manifest}}", manifest, "{{color}}", color).Replace(index))}
	}
	delete(s.pages, "/index.html")
	s.pages["/"] = fill("family", "VA Family", "/icons/family-180.png", "/family.webmanifest", "#E8476A")
	s.pages["/calendar"] = fill("calendar", "Our Calendar", "/icons/calendar-180.png", "/calendar.webmanifest", "#6B40C8")
	shell, _ := json.Marshal(append(names, "/", "/calendar"))
	sw := bytes.ReplaceAll(s.pages["/sw.js"].body, []byte("{{version}}"), []byte(s.version))
	s.pages["/sw.js"] = page{"text/javascript; charset=utf-8", bytes.ReplaceAll(sw, []byte("[/*files*/]"), shell)}
	return nil
}

func (s *server) handlePage(w http.ResponseWriter, r *http.Request) {
	name := r.URL.Path
	if name == "/calendar/" || strings.HasPrefix(name, "/invite/") {
		// Invite links open the app, which reads the link itself.
		if name = "/"; r.URL.Path == "/calendar/" {
			name = "/calendar"
		}
	}
	p, ok := s.pages[name]
	ok = ok && (r.Method == "GET" || r.Method == "HEAD")
	if !ok {
		http.NotFound(w, r)
		return
	}
	tag := `"` + s.version + `"`
	w.Header().Set("Content-Type", p.kind)
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("ETag", tag)
	if r.Header.Get("If-None-Match") == tag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Write(p.body)
}

// ---- Live updates ----

// hub tells every open phone which part changed. The phone then asks for that
// part again, so nothing private travels in the message itself.
type hub struct {
	sync.Mutex
	open map[chan string]bool
}

func (s *server) changed(names ...string) {
	s.tellPrograms(names)
	s.live.Lock()
	defer s.live.Unlock()
	for ch := range s.live.open {
		for _, n := range names {
			select {
			case ch <- n:
			default: // a phone that fell behind reloads everything when it reconnects
				delete(s.live.open, ch)
				close(ch)
			}
			if !s.live.open[ch] {
				break
			}
		}
	}
}

func (s *server) handleLive(w http.ResponseWriter, r *http.Request, me *person) error {
	flush := http.NewResponseController(w)
	ch := make(chan string, 64)
	s.live.Lock()
	if s.live.open == nil {
		s.live.open = map[chan string]bool{}
	}
	if len(s.live.open) > 200 {
		s.live.Unlock()
		return &userError{503, "Too many open connections."}
	}
	s.live.open[ch] = true
	s.live.Unlock()
	defer func() {
		s.live.Lock()
		delete(s.live.open, ch)
		s.live.Unlock()
	}()
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	fmt.Fprintf(w, "event: version\ndata: %s\n\n", s.version)
	flush.Flush()
	beat := time.NewTicker(25 * time.Second)
	defer beat.Stop()
	for {
		select {
		case <-r.Context().Done():
			return nil
		case n, ok := <-ch:
			if !ok {
				return nil
			}
			if me.program {
				if n = kindOf[n]; n == "" {
					continue
				}
			}
			fmt.Fprintf(w, "data: %s\n\n", n)
		case <-beat.C:
			// Someone who was signed out must not go on listening.
			still, err := s.whoIs(nil, r)
			if me.program {
				still, _, err = s.program(r)
			}
			if err != nil || still == nil || still.ID != me.ID {
				return nil
			}
			fmt.Fprint(w, ": still here\n\n")
		}
		if err := flush.Flush(); err != nil {
			return nil
		}
	}
}

// ---- Shopping ----

func (s *server) handleClearBought(w http.ResponseWriter, r *http.Request, _ *person) error {
	if _, err := s.db.Exec("DELETE FROM shopping_items WHERE list=? AND done=1", r.PathValue("id")); err != nil {
		return err
	}
	s.changed("shopping_items")
	return reply(w, map[string]any{"ok": true})
}

// handleCopyList puts the items of one list on another: a saved list on the
// current one, or the current one into a new saved list.
func (s *server) handleCopyList(w http.ResponseWriter, r *http.Request, me *person) error {
	var in struct {
		To    string   `json:"to"`
		Items []string `json:"items"` // only these; empty = all
		Name  string   `json:"name"`  // makes a new saved list when "to" is empty
	}
	if err := readJSON(r, &in); err != nil {
		return err
	}
	added := 0
	err := s.inTx(func(tx *sql.Tx) error {
		from, err := getRow(tx, collections["shopping_lists"], r.PathValue("id"))
		if err != nil {
			return err
		}
		if in.To == "" {
			made, err := s.save(tx, collections["shopping_lists"], "", map[string]any{"name": in.Name, "saved": true}, me)
			if err != nil {
				return err
			}
			in.To = str(made["id"])
		}
		items := collections["shopping_items"]
		there, err := readRows(tx, items, "WHERE list=? AND done=0", in.To)
		if err != nil {
			return err
		}
		have := map[string]bool{}
		for _, i := range there {
			have[strings.ToLower(str(i["name"]))] = true
		}
		all, err := readRows(tx, items, "WHERE list=?", from["id"])
		if err != nil {
			return err
		}
		only := map[string]bool{}
		for _, i := range in.Items {
			only[i] = true
		}
		for _, i := range all {
			if len(only) > 0 && !only[str(i["id"])] {
				continue
			}
			if have[strings.ToLower(str(i["name"]))] {
				continue
			}
			if _, err := s.save(tx, items, "", map[string]any{"list": in.To, "name": i["name"], "amount": i["amount"], "aisle": i["aisle"], "price": i["price"], "notes": i["notes"]}, me); err != nil {
				return err
			}
			added++
		}
		return nil
	})
	if err != nil {
		return err
	}
	s.changed("shopping_lists", "shopping_items")
	return reply(w, map[string]any{"added": added, "list": in.To})
}

// ---- Pictures ----

func (s *server) handlePictureIn(w http.ResponseWriter, r *http.Request, _ *person) error {
	b, err := io.ReadAll(io.LimitReader(r.Body, 3<<20+1))
	if err != nil || len(b) > 3<<20 {
		return bad("The picture is too large.")
	}
	id, err := s.keepPicture(b)
	if err != nil {
		return err
	}
	return reply(w, map[string]string{"id": id})
}

func (s *server) keepPicture(b []byte) (string, error) {
	kind := http.DetectContentType(b)
	if kind != "image/jpeg" && kind != "image/png" && kind != "image/webp" {
		return "", bad("Use a JPEG, PNG or WebP picture.")
	}
	id := newID()
	_, err := s.db.Exec("INSERT INTO pictures(id,type,data,created_at) VALUES(?,?,?,?)", id, kind, b, s.now().UnixMilli())
	return id, err
}

func (s *server) handlePictureOut(w http.ResponseWriter, r *http.Request, _ *person) error {
	var kind string
	var b []byte
	err := s.db.QueryRow("SELECT type,data FROM pictures WHERE id=?", r.PathValue("id")).Scan(&kind, &b)
	if errors.Is(err, sql.ErrNoRows) {
		return errGone
	} else if err != nil {
		return err
	}
	w.Header().Set("Content-Type", kind)
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	_, err = w.Write(b)
	return err
}

// ---- Settings ----

func (s *server) setting(name string) string {
	var v string
	_ = s.db.QueryRow("SELECT value FROM settings WHERE name=?", name).Scan(&v)
	return v
}

func setSetting(q interface {
	Exec(string, ...any) (sql.Result, error)
}, name, value string) error {
	_, err := q.Exec("INSERT INTO settings(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value", name, value)
	return err
}

// handleExport gives the family everything in one readable file, without
// passwords, sign-ins or keys.
func (s *server) handleExport(w http.ResponseWriter, _ *http.Request, _ *person) error {
	out := map[string]any{"app": "VA Family Tracker", "version": appVersion, "exported_at": s.now().In(s.home()).Format(time.RFC3339), "family_name": s.setting("family_name"), "settings": s.familySettings()}
	for name, c := range collections {
		rows, err := readRows(s.db, c, "")
		if err != nil {
			return err
		}
		out[name] = rows
	}
	rows, err := s.db.Query("SELECT id,type,data FROM pictures")
	if err != nil {
		return err
	}
	defer rows.Close()
	pictures := []map[string]any{}
	for rows.Next() {
		var id, kind string
		var data []byte
		if err := rows.Scan(&id, &kind, &data); err != nil {
			return err
		}
		pictures = append(pictures, map[string]any{"id": id, "type": kind, "data": data})
	}
	out["pictures"] = pictures
	w.Header().Set("Content-Disposition", `attachment; filename="va-family-`+s.today()+`.json"`)
	return reply(w, out)
}

// ---- Asking other servers ----

// outsideClient fetches calendars and sends notifications. It refuses private
// addresses, so nobody can use the app to look around inside the server.
func outsideClient(allowLocal bool) *http.Client {
	d := &net.Dialer{Timeout: 10 * time.Second}
	d.Control = func(_, address string, _ syscall.RawConn) error {
		host, _, err := net.SplitHostPort(address)
		if err != nil {
			return err
		}
		if ip := net.ParseIP(host); !allowLocal && (ip == nil || !publicIP(ip)) {
			return fmt.Errorf("%s is not a public address", host)
		}
		return nil
	}
	return &http.Client{Timeout: 25 * time.Second, Transport: &http.Transport{DialContext: d.DialContext, TLSHandshakeTimeout: 10 * time.Second, MaxIdleConns: 4, IdleConnTimeout: 30 * time.Second, ForceAttemptHTTP2: true}}
}

func publicIP(ip net.IP) bool {
	if ip.IsPrivate() || ip.IsLoopback() || ip.IsUnspecified() || ip.IsLinkLocalUnicast() || ip.IsMulticast() || ip.IsInterfaceLocalMulticast() {
		return false
	}
	if v4 := ip.To4(); v4 != nil {
		return v4[0] != 0 && v4[0] < 224 && !(v4[0] == 100 && v4[1]&0xc0 == 64) && !(v4[0] == 192 && v4[1] == 0 && v4[2] == 0) && !(v4[0] == 198 && v4[1]&0xfe == 18)
	}
	// Ranges that wrap an IPv4 address could hide a private one.
	return !(ip[0] == 0 && ip[1] == 0x64) && !(ip[0] == 0x20 && ip[1] == 0x02) && !(ip[0] == 0x20 && ip[1] == 0x01 && ip[2] == 0 && ip[3] == 0)
}

func origin(raw string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.Scheme != "https" && u.Scheme != "http" {
		return "", fmt.Errorf("the address %q must look like https://name.example", raw)
	}
	return u.Scheme + "://" + u.Host, nil
}
