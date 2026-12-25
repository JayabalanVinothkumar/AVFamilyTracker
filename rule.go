package main

import (
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Repeating dates. A rule only decides on which days something happens; the
// time of day is added later, in the event's own time zone. That keeps "every
// Monday at 18:00" at 18:00 on both sides of a clock change.
//
// Rules are stored in the notation calendar files use (RFC 5545), so imported
// and exported events need no translation.

type dayPick struct {
	nth int // 0 = every such weekday, 2 = second in the month, -1 = last
	day time.Weekday
}

type rule struct {
	freq     string // DAILY, WEEKLY, MONTHLY, YEARLY
	interval int
	count    int
	until    time.Time // last possible day, zero = no end
	untilRaw string
	byDay    []dayPick
	byMDay   []int
	byMonth  []int
	bySetPos []int
}

var dayCodes = map[string]time.Weekday{"SU": 0, "MO": 1, "TU": 2, "WE": 3, "TH": 4, "FR": 5, "SA": 6}

var errRule = errors.New("this kind of repeat is not supported")

func parseRule(s string) (*rule, error) {
	s = strings.TrimPrefix(strings.ToUpper(strings.TrimSpace(s)), "RRULE:")
	if s == "" {
		return nil, nil
	}
	r := &rule{interval: 1}
	for _, part := range strings.Split(s, ";") {
		if part == "" {
			continue
		}
		key, val, ok := strings.Cut(part, "=")
		if !ok {
			return nil, errRule
		}
		var err error
		switch key {
		case "FREQ":
			r.freq = val
		case "INTERVAL":
			r.interval, err = strconv.Atoi(val)
			if err == nil && (r.interval < 1 || r.interval > 1000) {
				err = errRule
			}
		case "COUNT":
			r.count, err = strconv.Atoi(val)
			if err == nil && (r.count < 1 || r.count > 10000) {
				err = errRule
			}
		case "UNTIL":
			r.untilRaw = val
			if len(val) < 8 {
				return nil, errRule
			}
			r.until, err = time.Parse("20060102", val[:8])
		case "BYDAY":
			for _, d := range strings.Split(val, ",") {
				if len(d) < 2 {
					return nil, errRule
				}
				wd, ok := dayCodes[d[len(d)-2:]]
				if !ok {
					return nil, errRule
				}
				n := 0
				if len(d) > 2 {
					if n, err = strconv.Atoi(d[:len(d)-2]); err != nil || n == 0 || n < -5 || n > 5 {
						return nil, errRule
					}
				}
				r.byDay = append(r.byDay, dayPick{n, wd})
			}
		case "BYMONTHDAY":
			r.byMDay, err = numberList(val, 31)
		case "BYMONTH":
			r.byMonth, err = numberList(val, 12)
		case "BYSETPOS":
			r.bySetPos, err = numberList(val, 366)
		case "WKST":
			// Weeks start on Monday here. It only matters for "every second
			// week" rules that span a Sunday, written by other calendars.
		default:
			return nil, errRule
		}
		if err != nil {
			return nil, errRule
		}
	}
	switch r.freq {
	case "DAILY", "WEEKLY", "MONTHLY":
	case "YEARLY":
		if len(r.byDay) > 0 && len(r.byMonth) == 0 {
			return nil, errRule
		}
	default:
		return nil, errRule
	}
	if r.bySetPos != nil && r.freq != "MONTHLY" {
		return nil, errRule
	}
	return r, nil
}

func numberList(s string, max int) ([]int, error) {
	var out []int
	for _, p := range strings.Split(s, ",") {
		n, err := strconv.Atoi(p)
		if err != nil || n == 0 || n > max || n < -max {
			return nil, errRule
		}
		out = append(out, n)
	}
	return out, nil
}

func hasInt(list []int, n int) bool {
	for _, v := range list {
		if v == n {
			return true
		}
	}
	return false
}

func civil(y int, m time.Month, d int) time.Time { return time.Date(y, m, d, 0, 0, 0, 0, time.UTC) }

func daysIn(y int, m time.Month) int { return civil(y, m+1, 0).Day() }

// each calls fn for every date of the rule in order, beginning with start
// itself, until fn returns false, the rule ends or the date passes limit.
func (r *rule) each(start, limit time.Time, fn func(time.Time) bool) {
	if !r.until.IsZero() && r.until.Before(limit) {
		limit = r.until
	}
	n := 0
	emit := func(d time.Time) bool {
		if d.After(limit) || (r.count > 0 && n >= r.count) {
			return false
		}
		n++
		return fn(d)
	}
	if !emit(start) {
		return
	}
	for step := 0; ; step++ {
		set, periodStart := r.period(start, step)
		if periodStart.After(limit) {
			return
		}
		for _, d := range set {
			if d.After(start) && !emit(d) {
				return
			}
		}
	}
}

// period returns the matching dates of the step-th day, week, month or year.
func (r *rule) period(start time.Time, step int) ([]time.Time, time.Time) {
	k := step * r.interval
	switch r.freq {
	case "DAILY":
		d := start.AddDate(0, 0, k)
		if r.monthOK(d) && r.mdayOK(d) && (len(r.byDay) == 0 || r.weekdayPicked(d.Weekday())) {
			return []time.Time{d}, d
		}
		return nil, d
	case "WEEKLY":
		monday := start.AddDate(0, 0, -(int(start.Weekday())+6)%7+7*k)
		var out []time.Time
		for i := 0; i < 7; i++ {
			d := monday.AddDate(0, 0, i)
			if len(r.byDay) == 0 && d.Weekday() != start.Weekday() || len(r.byDay) > 0 && !r.weekdayPicked(d.Weekday()) {
				continue
			}
			if r.monthOK(d) {
				out = append(out, d)
			}
		}
		return out, monday
	case "MONTHLY":
		first := civil(start.Year(), start.Month()+time.Month(k), 1)
		if !r.monthOK(first) {
			return nil, first
		}
		return r.inMonth(first, start.Day()), first
	}
	year := start.Year() + k
	months := r.byMonth
	if len(months) == 0 {
		months = []int{int(start.Month())}
	}
	var out []time.Time
	for _, m := range months {
		out = append(out, r.inMonth(civil(year, time.Month(m), 1), start.Day())...)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Before(out[j]) })
	return out, civil(year, 1, 1)
}

func (r *rule) monthOK(d time.Time) bool {
	return len(r.byMonth) == 0 || hasInt(r.byMonth, int(d.Month()))
}

func (r *rule) mdayOK(d time.Time) bool {
	return len(r.byMDay) == 0 || hasInt(r.byMDay, d.Day()) || hasInt(r.byMDay, d.Day()-daysIn(d.Year(), d.Month())-1)
}

func (r *rule) weekdayPicked(w time.Weekday) bool {
	for _, p := range r.byDay {
		if p.day == w {
			return true
		}
	}
	return false
}

func (r *rule) inMonth(first time.Time, startDay int) []time.Time {
	last := daysIn(first.Year(), first.Month())
	var out []time.Time
	for day := 1; day <= last; day++ {
		d := civil(first.Year(), first.Month(), day)
		switch {
		case len(r.byDay) > 0:
			hit := false
			for _, p := range r.byDay {
				if p.day != d.Weekday() {
					continue
				}
				if p.nth == 0 || p.nth == (day-1)/7+1 || p.nth == -((last-day)/7+1) {
					hit = true
				}
			}
			if !hit || !r.mdayOK(d) {
				continue
			}
		case len(r.byMDay) > 0:
			if !r.mdayOK(d) {
				continue
			}
		default:
			// A month without a 31st is skipped, as other calendars do.
			if day != startDay {
				continue
			}
		}
		out = append(out, d)
	}
	if r.bySetPos == nil {
		return out
	}
	var picked []time.Time
	for i, d := range out {
		if hasInt(r.bySetPos, i+1) || hasInt(r.bySetPos, i-len(out)) {
			picked = append(picked, d)
		}
	}
	return picked
}

// advance moves a date forward for tasks and regular payments. Unlike a
// calendar rule it never skips a month: the 31st becomes the last day of a
// shorter month, and anchorDay brings it back to the 31st afterwards.
func advance(d time.Time, freq string, every, anchorDay int) (time.Time, error) {
	if every < 1 {
		every = 1
	}
	switch freq {
	case "daily":
		return d.AddDate(0, 0, every), nil
	case "weekly":
		return d.AddDate(0, 0, 7*every), nil
	case "monthly", "yearly":
		if freq == "yearly" {
			every *= 12
		}
		first := civil(d.Year(), d.Month()+time.Month(every), 1)
		if anchorDay < 1 {
			anchorDay = d.Day()
		}
		return civil(first.Year(), first.Month(), min(anchorDay, daysIn(first.Year(), first.Month()))), nil
	}
	return d, fmt.Errorf("unknown repeat %q", freq)
}
