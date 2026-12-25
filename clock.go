package main

import (
	"fmt"
	"log"
	"time"
)

// What the server does by itself: reminders, regular payments, refreshing
// outside calendars, the nightly backup and tidying up.

const grace = 2 * time.Hour // after a restart, reminders this late are still sent

func (s *server) runClock(stop <-chan struct{}) {
	tick := time.NewTicker(20 * time.Second)
	defer tick.Stop()
	var lastDay string
	var lastRefresh time.Time
	for {
		if err := s.remind(); err != nil {
			log.Printf("reminders: %v", err)
		}
		now := s.now()
		if res, err := s.db.Exec("DELETE FROM notes WHERE until>0 AND until<=?", now.UnixMilli()); err == nil {
			if n, _ := res.RowsAffected(); n > 0 {
				s.changed("notes")
			}
		}
		if d := s.today(); d != lastDay {
			if err := s.bookRegular(); err != nil {
				log.Printf("regular payments: %v", err)
			} else {
				lastDay = d
			}
			s.tidy()
		}
		if now.Sub(lastRefresh) > 30*time.Minute {
			lastRefresh = now
			go s.refreshAll()
		}
		s.syncDue()
		s.backupIfDue()
		select {
		case <-stop:
			return
		case <-tick.C:
		}
	}
}

func (s *server) tidy() {
	old := s.now().Add(-60 * 24 * time.Hour).UnixMilli()
	for _, q := range []string{
		"DELETE FROM sent WHERE at<?",
		"DELETE FROM news WHERE at<?",
		"DELETE FROM requests WHERE refused=1 AND at<?",
		"DELETE FROM sessions WHERE seen_at<?-29376000000", // not used for 400 days
		"DELETE FROM pictures WHERE created_at<?+5097600000 AND id NOT IN (SELECT picture FROM people UNION SELECT picture FROM recipes UNION SELECT picture FROM posts)", // unused for a day
	} {
		if _, err := s.db.Exec(q, old); err != nil {
			log.Printf("tidy up: %v", err)
		}
	}
}

// reached tells whether a reminder's moment has come and is still worth sending.
func reached(now, at time.Time, changedAt int64) bool {
	return !at.After(now) && now.Sub(at) < grace && at.UnixMilli() >= changedAt-60_000
}

func (s *server) remind() error {
	now := s.now()
	events, err := s.loadEvents()
	if err != nil {
		return err
	}
	outside, err := s.outsideEvents(true)
	if err != nil {
		return err
	}
	events = append(events, outside...)
	for _, e := range events {
		if len(e.reminders) == 0 {
			continue
		}
		most, least := 0, 0
		for _, m := range e.reminders {
			most, least = max(most, m), min(least, m)
		}
		// All-day reminders count from midnight; a negative number is later that day.
		from, to := now.Add(-grace+time.Duration(least)*time.Minute), now.Add(time.Duration(most)*time.Minute+25*time.Hour)
		for _, o := range e.between(from.AddDate(0, 0, -1), to, s.home()) {
			for _, m := range e.reminders {
				at := o.start.Add(-time.Duration(m) * time.Minute)
				if e.allDay {
					// On the clock, so that 9:00 stays 9:00 when the clocks change.
					at = time.Date(o.start.Year(), o.start.Month(), o.start.Day(), 0, -m, 0, 0, s.home())
				}
				if !reached(now, at, e.updated) {
					continue
				}
				who := s.concerned(e.people)
				s.notifyOnce(fmt.Sprintf("event/%s/%s/%d", e.id, o.start.UTC().Format(stampForm), m),
					note{Title: asIs(e.title), Body: s.whenText(now, o, e.allDay, e.place), Open: "/#/calendar/" + o.start.In(s.home()).Format(dateForm), Tag: "event/" + e.id}, "events", who)
			}
		}
	}
	tasks, err := readRows(s.db, collections["tasks"], "WHERE done=0 AND remind=1 AND due<>'' AND due>=? AND due<=?", now.AddDate(0, 0, -2).Format(dateForm), now.AddDate(0, 0, 2).Format(dateForm))
	if err != nil {
		return err
	}
	for _, t := range tasks {
		clock, body := str(t["due_time"]), said("Due today")
		if clock == "" {
			clock = "09:00"
		} else {
			body = said("Due now, {time}", "time", clock)
		}
		at, err := time.ParseInLocation(stampForm, str(t["due"])+"T"+clock, s.home())
		if err != nil || !reached(now, at, num(t["updated_at"])) {
			continue
		}
		who := s.concerned(strs(t["people"]))
		s.notifyOnce("task/"+str(t["id"])+"/"+at.UTC().Format(stampForm), note{Title: asIs(str(t["title"])), Body: body, Open: "/#/tasks", Tag: "task/" + str(t["id"])}, "tasks", who)
	}
	births, err := s.birthdays()
	if err != nil {
		return err
	}
	local := now.In(s.home())
	for _, b := range births {
		for ahead, words := range map[int]string{0: "{name}’s birthday is today", 7: "{name}’s birthday is in one week"} {
			day := local.AddDate(0, 0, ahead)
			at := time.Date(local.Year(), local.Month(), local.Day(), 8, 0, 0, 0, s.home())
			if !b.inYear(day.Year()).Equal(civil(day.Year(), day.Month(), day.Day())) || !reached(now, at, 0) {
				continue
			}
			var who []string
			for _, p := range s.everyone() {
				if p != b.id {
					who = append(who, p)
				}
			}
			age := day.Year() - b.born.Year()
			if age < 1 {
				continue
			}
			s.notifyOnce(fmt.Sprintf("birthday/%s/%s/%d", b.id, day.Format(dateForm), ahead), note{Title: said(words, "name", b.name), Body: said("{name} turns {n}.", "name", b.name, "n", itoa(int64(age))), Open: "/#/calendar/" + day.Format(dateForm)}, "birthdays", who)
		}
	}
	return nil
}

// concerned gives who hears a reminder: everyone if nobody is named, and the
// parents too if someone is named who has no sign-in, such as a small child.
func (s *server) concerned(people []string) []string {
	all := s.everyone()
	if len(people) == 0 {
		return all
	}
	in := func(list []string, p string) bool {
		for _, x := range list {
			if x == p {
				return true
			}
		}
		return false
	}
	out := []string{}
	alone := false
	for _, p := range people {
		if in(all, p) {
			out = append(out, p)
		} else {
			alone = true
		}
	}
	if alone {
		for _, p := range s.parents() {
			if !in(out, p) {
				out = append(out, p)
			}
		}
	}
	return out
}

func (s *server) whenText(now time.Time, o occurrence, allDay bool, place string) line {
	today := now.In(s.home())
	start := o.start.In(s.home())
	return func(lang string) string {
		day := dayText(lang, start)
		switch start.Format(dateForm) {
		case today.Format(dateForm):
			day = say(lang, "Today")
		case today.AddDate(0, 0, 1).Format(dateForm):
			day = say(lang, "Tomorrow")
		}
		if !allDay {
			day = say(lang, "{day} at {time}", "day", day, "time", start.Format("15:04"))
		}
		return joined(day, place)
	}
}

// newcomers lists who was added to something, without the one who did it.
func newcomers(old, row map[string]any, me *person) []string {
	had := map[string]bool{}
	if old != nil {
		for _, p := range strs(old["people"]) {
			had[p] = true
		}
	}
	var out []string
	for _, p := range strs(row["people"]) {
		if !had[p] && me != nil && p != me.ID {
			out = append(out, p)
		}
	}
	return out
}

func taskChanged(s *server, old, row map[string]any, me *person) {
	if row["done"] == true {
		if row["review"] == true && me != nil {
			s.notify(note{Title: asIs(str(row["title"])), Body: said("{name} did this. Have a look and give the points.", "name", me.Name), Open: "/#/pocket", Tag: "task/" + str(row["id"])}, "tasks", s.parents())
		}
		return
	}
	who := newcomers(old, row, me)
	if len(who) == 0 {
		return
	}
	body := said("New task from {name}", "name", me.Name)
	if d, err := time.Parse(dateForm, str(row["due"])); err == nil {
		body = func(lang string) string {
			return say(lang, "New task from {name}, due {day}", "name", me.Name, "day", dayText(lang, d))
		}
	}
	s.notify(note{Title: asIs(str(row["title"])), Body: body, Open: "/#/tasks", Tag: "task/" + str(row["id"])}, "tasks", who)
}

func eventChanged(s *server, old, row map[string]any, me *person) {
	if old != nil {
		s.syncCost(row)
	}
	who := newcomers(old, row, me)
	if len(who) == 0 {
		return
	}
	now := s.now()
	next := planOf(row).between(now, now.AddDate(2, 0, 0), s.home())
	if len(next) == 0 {
		return // in the past
	}
	when := s.whenText(now, next[0], row["all_day"] == true, str(row["place"]))
	body := func(lang string) string {
		return say(lang, "{name} added you: {when}", "name", me.Name, "when", when(lang))
	}
	s.notify(note{Title: asIs(str(row["title"])), Body: body, Open: "/#/calendar/" + next[0].start.In(s.home()).Format(dateForm), Tag: "event/" + str(row["id"])}, "events", who)
}

func outsideChanged(s *server, old, row map[string]any, _ *person) {
	if old == nil || old["updated_at"] != row["updated_at"] {
		go s.refreshOne(str(row["id"]))
	}
}
