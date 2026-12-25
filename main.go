// VA Family Tracker: one small program with one database file.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"
	_ "time/tzdata" // time zones, also on a server without them
)

var (
	appVersion = "dev"                              // set when building
	allowLocal = os.Getenv("VA_ALLOW_LOCAL") == "1" // for tests only
)

func env(name, other string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return other
}

func newServer(dataDir, base, zone string) (*server, error) {
	home, err := time.LoadLocation(zone)
	if err != nil {
		return nil, err
	}
	if base, err = origin(base); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, err
	}
	db, err := openStore(filepath.Join(dataDir, "family.db"))
	if err != nil {
		return nil, fmt.Errorf("database: %w", err)
	}
	s := &server{foodFacts: foodFacts, db: db, baseURL: base, dataDir: dataDir, now: time.Now, hashing: make(chan struct{}, 2)}
	if s.key, err = secretKey(dataDir); err != nil {
		return nil, err
	}
	s.place.Store(home)
	if z := s.familySettings().Zone; z != "" {
		if l, err := time.LoadLocation(z); err == nil {
			s.place.Store(l)
		}
	}
	if err := loadWords(); err != nil {
		return nil, err
	}
	return s, s.loadPages()
}

func main() {
	log.SetFlags(0) // the system log adds the time
	flag.Usage = func() {
		fmt.Fprint(os.Stderr, `Usage: vafamily <command>

  serve                    run the app
  setup-code               show the code for creating the first account
  reset-password <e-mail>  make a link for choosing a new password
  detach <e-mail>          remove the outside sign-in of someone, and sign them out
  backup                   write a backup now
  check-backup <file>      test that a backup can be read, and count what is in it
  restore <file>           put a backup back (stop the app first)
  version

Settings (environment): VA_URL, VA_DATA, VA_LISTEN, VA_ZONE
`)
	}
	flag.Parse()
	if err := run(flag.Arg(0), flag.Arg(1)); err != nil {
		log.Fatal("Error: ", err)
	}
}

func run(command, arg string) error {
	dataDir := env("VA_DATA", "data")
	switch command {
	case "version":
		fmt.Println(appVersion)
		return nil
	case "check-backup":
		tmp, err := os.MkdirTemp("", "vafamily")
		if err != nil {
			return err
		}
		defer os.RemoveAll(tmp)
		if err := unpack(arg, filepath.Join(tmp, "check.db")); err != nil {
			return err
		}
		what, err := checkDatabase(filepath.Join(tmp, "check.db"))
		if err == nil {
			fmt.Println("OK:", what)
		}
		return err
	case "restore":
		if arg == "" {
			return errors.New("name the backup file")
		}
		return restore(dataDir, arg)
	case "serve", "setup-code", "reset-password", "detach", "backup":
	default:
		flag.Usage()
		os.Exit(2)
	}
	s, err := newServer(dataDir, env("VA_URL", "http://localhost:3090"), env("VA_ZONE", "Europe/Berlin"))
	if err != nil {
		return err
	}
	defer s.db.Close()
	switch command {
	case "setup-code":
		var n int
		if err := s.db.QueryRow("SELECT count(*) FROM logins").Scan(&n); err != nil {
			return err
		}
		if n > 0 {
			return errors.New("the first account exists already")
		}
		c, err := s.setupCode()
		if err == nil {
			fmt.Println(c)
		}
		return err
	case "reset-password":
		link, err := s.resetLink(arg)
		if err == nil {
			fmt.Println("Open this link within 7 days. It works once:")
			fmt.Println(link)
		}
		return err
	case "detach":
		return s.detach(arg)
	case "backup":
		p, err := s.backup("manual-" + s.now().In(s.home()).Format("2006-01-02-150405") + ".db.gz")
		if err == nil {
			fmt.Println("Backup written:", p)
		}
		return err
	}
	return s.serve(env("VA_LISTEN", "127.0.0.1:3090"))
}

func (s *server) serve(address string) error {
	if err := s.startPush(allowLocal); err != nil {
		return err
	}
	stop := make(chan struct{})
	go s.runClock(stop)
	h := &http.Server{Addr: address, Handler: s.handler(), ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 2 * time.Minute}
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer cancel()
	go func() {
		<-ctx.Done()
		close(stop)
		end, done := context.WithTimeout(context.Background(), 2*time.Second)
		defer done()
		_ = h.Shutdown(end)
		_ = h.Close() // live connections never end by themselves
	}()
	log.Printf("VA Family Tracker %s on %s for %s", appVersion, address, s.baseURL)
	if err := h.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
