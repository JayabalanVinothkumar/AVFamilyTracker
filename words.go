package main

import (
	"encoding/json"
	"path"
	"strings"
	"time"
)

// The few texts that the server writes itself (display links, notifications,
// e-mails) come from the same language files as the screens.

var serverWords = map[string]map[string]string{} // by language, then by the English text

func loadWords() error {
	files, err := webFiles.ReadDir("web/server-lang")
	if err != nil {
		return err
	}
	for _, f := range files {
		b, err := webFiles.ReadFile("web/server-lang/" + f.Name())
		if err != nil {
			return err
		}
		words := map[string]string{}
		if err := json.Unmarshal(b, &words); err != nil {
			return err
		}
		serverWords[strings.TrimSuffix(f.Name(), path.Ext(f.Name()))] = words
	}
	return nil
}

func pickLanguage(l string) string {
	if _, ok := serverWords[l]; ok {
		return l
	}
	return "en"
}

// say translates a text and fills in {name} from pairs of name and value.
func say(lang, text string, pairs ...string) string {
	if t := serverWords[lang][text]; t != "" {
		text = t
	}
	for i := 0; i+1 < len(pairs); i += 2 {
		text = strings.ReplaceAll(text, "{"+pairs[i]+"}", pairs[i+1])
	}
	return text
}

func dayText(lang string, d time.Time) string {
	return say(lang, "{weekday}, {day} {month}", "weekday", say(lang, d.Weekday().String()), "day", itoa(int64(d.Day())), "month", say(lang, d.Month().String()))
}

func dayShort(lang string, d time.Time) string {
	return say(lang, "{day} {month}", "day", itoa(int64(d.Day())), "month", say(lang, d.Month().String()))
}

// line is a text that is written later, in the language of whoever reads it.
type line func(lang string) string

func asIs(text string) line { return func(string) string { return text } }

func said(text string, pairs ...string) line {
	return func(lang string) string { return say(lang, text, pairs...) }
}

func (s *server) languageOf(person string) string {
	return pickLanguage(str(s.prefs(person)["language"]))
}
