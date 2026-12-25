package main

import (
	"compress/gzip"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const keepDays = 30

func (s *server) backupDir() string { return filepath.Join(s.dataDir, "backups") }

// backup writes a complete, checked and compressed copy of the database while
// the app keeps running.
func (s *server) backup(name string) (string, error) {
	if err := os.MkdirAll(s.backupDir(), 0o700); err != nil {
		return "", err
	}
	raw := filepath.Join(s.backupDir(), ".work.db")
	_ = os.Remove(raw)
	defer os.Remove(raw)
	if _, err := s.db.Exec("VACUUM INTO ?", raw); err != nil {
		return "", err
	}
	if _, err := checkDatabase(raw); err != nil {
		return "", err
	}
	path := filepath.Join(s.backupDir(), name)
	if err := pack(raw, path+".part"); err != nil {
		_ = os.Remove(path + ".part")
		return "", err
	}
	return path, os.Rename(path+".part", path)
}

func pack(from, to string) error {
	in, err := os.Open(from)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(to, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer out.Close()
	z := gzip.NewWriter(out)
	if _, err := io.Copy(z, in); err != nil {
		return err
	}
	if err := z.Close(); err != nil {
		return err
	}
	if err := out.Sync(); err != nil {
		return err
	}
	return out.Close()
}

func unpack(from, to string) error {
	in, err := os.Open(from)
	if err != nil {
		return err
	}
	defer in.Close()
	z, err := gzip.NewReader(in)
	if err != nil {
		return err
	}
	out, err := os.OpenFile(to, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer out.Close()
	if _, err := io.Copy(out, z); err != nil {
		return err
	}
	return out.Close()
}

// checkDatabase makes sure a copy is whole, and counts what is in it.
func checkDatabase(path string) (string, error) {
	db, err := sql.Open("sqlite", "file:"+path+"?mode=ro")
	if err != nil {
		return "", err
	}
	defer db.Close()
	var ok string
	if err := db.QueryRow("PRAGMA integrity_check").Scan(&ok); err != nil {
		return "", err
	}
	if ok != "ok" {
		return "", errors.New("the copy is damaged: " + ok)
	}
	var out []string
	for _, t := range []string{"people", "events", "tasks", "shopping_items", "transactions", "recipes"} {
		var n int
		if err := db.QueryRow("SELECT count(*) FROM " + t).Scan(&n); err != nil {
			return "", err
		}
		out = append(out, fmt.Sprintf("%s %d", strings.ReplaceAll(t, "_", " "), n))
	}
	return strings.Join(out, ", "), nil
}

func (s *server) nightly() []string {
	list, _ := filepath.Glob(filepath.Join(s.backupDir(), "family-????-??-??.db.gz"))
	sort.Strings(list)
	return list
}

// backupIfDue runs the backup of the night after 03:15, or as soon as the
// server is back if it was off at that time.
func (s *server) backupIfDue() {
	now := s.now().In(s.home())
	if now.Format("15:04") < "03:15" {
		now = now.AddDate(0, 0, -1)
	}
	name := "family-" + now.Format(dateForm) + ".db.gz"
	if _, err := os.Stat(filepath.Join(s.backupDir(), name)); err == nil {
		return
	}
	var people int
	if err := s.db.QueryRow("SELECT count(*) FROM logins").Scan(&people); err != nil || people == 0 {
		return
	}
	s.backups.Lock()
	defer s.backups.Unlock()
	if s.now().Sub(s.backups.failed) < 10*time.Minute {
		return
	}
	_, err := s.backup(name)
	if err != nil {
		if s.backups.problem == "" {
			log.Printf("backup: %v", err)
		}
		s.backups.failed = s.now()
		s.backups.problem = "The last backup did not work. The log on the server says why."
		return
	}
	s.backups.problem = ""
	log.Printf("backup written: %s", name)
	// Old ones go only after a new one worked.
	oldest := now.AddDate(0, 0, -keepDays+1).Format(dateForm)
	byHand, _ := filepath.Glob(filepath.Join(s.backupDir(), "manual-????-??-??-*.db.gz"))
	for _, p := range append(s.nightly(), byHand...) {
		_, date, _ := strings.Cut(filepath.Base(p), "-")
		if date < oldest {
			if err := os.Remove(p); err != nil {
				log.Printf("backup: %v", err)
			}
		}
	}
}

func (s *server) backupState() map[string]any {
	s.backups.Lock()
	defer s.backups.Unlock()
	list := s.nightly()
	out := map[string]any{"count": len(list), "problem": s.backups.problem}
	if len(list) > 0 {
		out["last"] = strings.TrimSuffix(strings.TrimPrefix(filepath.Base(list[len(list)-1]), "family-"), ".db.gz")
	}
	return out
}

// handleBackupFile lets a parent keep a fresh copy somewhere else. Sign-ins
// and keys are part of it, so that a restore brings everything back.
func (s *server) handleBackupFile(w http.ResponseWriter, r *http.Request, _ *person) error {
	s.backups.Lock()
	defer s.backups.Unlock()
	path, err := s.backup("download.db.gz")
	if err != nil {
		return err
	}
	defer os.Remove(path)
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	w.Header().Set("Content-Type", "application/gzip")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Disposition", `attachment; filename="va-family-backup-`+s.today()+`.db.gz"`)
	_, err = io.Copy(w, f)
	return err
}

// restore puts a backup in place of the database. The app must be stopped.
// What was there before is kept next to it.
func restore(dataDir, file string) error {
	target := filepath.Join(dataDir, "family.db")
	fresh := target + ".restore"
	defer os.Remove(fresh)
	if err := unpack(file, fresh); err != nil {
		return fmt.Errorf("the file can't be unpacked: %w", err)
	}
	what, err := checkDatabase(fresh)
	if err != nil {
		return err
	}
	if _, err := os.Stat(target); err == nil {
		db, err := sql.Open("sqlite", "file:"+target)
		if err != nil {
			return err
		}
		_, err = db.Exec("PRAGMA wal_checkpoint(TRUNCATE)")
		db.Close()
		if err != nil {
			return err
		}
		aside := target + ".before-restore-" + time.Now().Format("2006-01-02-150405")
		if err := os.Rename(target, aside); err != nil {
			return err
		}
		fmt.Println("The earlier data was kept in", aside)
	}
	_ = os.Remove(target + "-wal")
	_ = os.Remove(target + "-shm")
	if err := os.Rename(fresh, target); err != nil {
		return err
	}
	fmt.Println("Restored:", what)
	return nil
}
