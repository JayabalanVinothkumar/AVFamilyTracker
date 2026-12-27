# VA Family Tracker

A private app for one family: calendar, tasks, shopping, budget, meals, recipes, pantry, week plan, notes, contacts and health notes. It runs as one small program with one database file (about 60 MB of memory).

Written from scratch. It shares no code with any other family app, and this branch has its own history. The libraries it uses are listed in [THIRD-PARTY.md](THIRD-PARTY.md).

## Parts

| File | What it does |
|---|---|
| `store.go` | What the family keeps: every field of every part, and who may change it |
| `auth.go` | Passwords, sign-ins, invite links |
| `events.go`, `rule.go`, `ics.go` | Calendar, repeating dates, calendar files |
| `money.go`, `cost.go` | Budget, in whole cents, and what an event costs |
| `movein.go` | Moving in from the family's earlier app, with a preview |
| `phone.go` | What the Android app asks for: news, the reminders of the next two days, outside sign-in |
| `android/` | The Android app: a window for the server, with its own reminders. Built by `tools/android.sh` |
| `family.go` | Family settings, points, labels, posts, requests to join, import and export |
| `fetch.go` | Recipes from a web page, names of scanned barcodes |
| `mail.go`, `secret.go` | E-mails for invites and forgotten passwords, encrypted settings |
| `connect.go`, `connectors.go`, `google.go` | Connections to other apps |
| `programs.go` | Access keys, the interface at `/api/v1`, calls to other programs |
| `screens.go`, `words.go` | Display links, weather, texts the server writes |
| `helper.go`, `outside.go` | AI helper, sign-in with one's own identity provider |
| `clock.go`, `push.go` | Reminders and notifications |
| `backup.go` | Nightly backups (30 days) and restore |
| `web/` | The screens. All texts go through `t()`, see `web/app/texts.js` |
| `web/app/planner.js`, `dishes.js` | The meal planner of one day: dish ideas, daily total, shopping, cooking. Pictures in `web/food/` |
| `web/app/motion.js`, `pal.js` | Movement that shows what happened, and the little house. Each part of the app is a room with its own colours, see the start of `style.css` |
| `deploy/` | Installer, update with automatic way back, Caddy |

## Try it

    go run . serve            # http://localhost:3090
    go run . setup-code       # the code for the first account

## Tests

    go test ./...
    node tools/e2e.cjs <address> <setup code>   # an empty app, needs Playwright

## Pack it for a server

    tools/build.sh            # dist/va-family-<version>.tar.gz

## The Android app

    tools/android.sh <framework.jar> <key folder>     # dist/va-family-<version>.apk

The script's first lines say what it needs. The key in the key folder signs the app. It never belongs in this repository, and phones only accept updates signed with the same one. An iPhone needs no such app: add the page to the Home Screen.

The app asks for the address of the server. Reminders come to the minute, because the phone gets those of the next two days in advance. Everything else comes about every 15 minutes, without any service of Google in between.

## Languages

`node tools/texts.mjs` lists what a language lacks. The texts are in `web/app/lang/` (screens) and `web/server-lang/` (notifications, e-mails), with the English text as the key.

## Moving in

Settings, "Import a file" takes the export of the earlier app too. It first shows what would come over and asks who is who. The same file, or a newer one, can be imported again without doubles.

## On the server

    sudo ./install.sh name.example.org    # first time
    sudo ./add-to-caddy.sh                # adds one site, keeps the others
    sudo ./install.sh                     # update, goes back by itself if it fails
    sudo vafamily setup-code              # first account
    sudo vafamily reset-password <e-mail>
    sudo vafamily detach <e-mail>         # remove someone's outside sign-in
    sudo vafamily backup

Backups are in `/var/lib/vafamily/backups`. To put one back:

    sudo systemctl stop vafamily
    sudo vafamily restore /var/lib/vafamily/backups/family-<date>.db.gz
    sudo systemctl start vafamily

Ready packages are in `packages/`, each with its checksum.

## Settings in /etc/vafamily.env

All are optional. Restart with `sudo systemctl restart vafamily` afterwards.

| Setting | Meaning |
|---|---|
| `VA_SMTP_HOST`, `VA_SMTP_PORT`, `VA_SMTP_USER`, `VA_SMTP_PASSWORD`, `VA_SMTP_FROM` | Sending e-mails, see `mail.go` |
| `VA_JOIN=0` | Strangers can't ask to join; invites still work |
| `VA_PRIVATE_NETWORK=1` | Connections and the AI helper may call apps at home or on this server |
| `VA_OIDC_ISSUER`, `VA_OIDC_ID`, `VA_OIDC_SECRET`, `VA_OIDC_NAME` | Sign-in with your own identity provider. Its return address is `<this app>/api/outside/back` |
| `VA_OIDC_JOIN=1` | Strangers may ask to join that way |
| `VA_PASSWORDS=0` | Only that sign-in, no passwords |
