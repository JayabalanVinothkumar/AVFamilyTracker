# VA Family Tracker: our family's server

This is the official [OpenFamily](https://github.com/NexaFlowFrance/OpenFamily) (AGPL-3.0) under our own name and icon, with all its sections, plus the server setup in `deploy/`. The licence and copyright notices stay as they are.

The server downloads the official ready-made images, so nothing is built on it.

The settings are made for our server: Ubuntu 24.04 on an x86 Oracle VM with 1 GB of memory and 1 GB of swap, which already runs Caddy and a few other sites. OpenFamily is added next to them:

- Your existing Caddy also serves OpenFamily. Its current sites are not changed.
- OpenFamily uses the local port 3080. Ports 8081, 8082, 8083 and 8095 belong to the other sites.
- The memory limits in `deploy/docker-compose.yml` add up to 496 MB.

## What is where

| Place on the server | What it is |
|---|---|
| `~/openfamily` | This repository |
| `~/openfamily/deploy/docker-compose.yml` | The three containers: the app, the API, the database |
| `~/openfamily/deploy/.env` | Settings and secrets. Never share it. Git ignores it |
| `~/openfamily/deploy/scripts/` | The commands used below |
| `/etc/caddy/Caddyfile` | The server's own Caddy, shared by all sites. OpenFamily is one block at the end |
| `~/openfamily-backups/` | Backups, and a copy of the secrets |

Only Caddy can be reached from the internet. The app listens on this server alone, and the API and the database are on private Docker networks of their own.

## Before you start (by hand)

1. **DuckDNS:** at [duckdns.org](https://www.duckdns.org), create a name for OpenFamily. DuckDNS fills in the address of the device you are using, which is **not** the server. Replace it with the server's public IP address and press **update ip**. This command on the server shows the address:

   ```bash
   curl -4 https://checkip.amazonaws.com
   ```

2. **Ports:** nothing to do if your other sites on this server open from the internet, because OpenFamily uses the same ports 80 and 443. Do not open 3080, 3001 or 5432 anywhere.

## Install

Run these on the server, over SSH.

**1. Get this repository.**

```bash
git clone https://github.com/JayabalanVinothkumar/AVFamilyTracker.git ~/openfamily
cd ~/openfamily/deploy
```

**2. Install Docker.** The script keeps the 1 GB of swap this server already has (on a server without swap it adds 2 GB). Your other sites keep running. Do not use the `snap` or `apt` commands Ubuntu suggests for Docker.

```bash
sudo scripts/setup-server.sh
```

Log out and in again if it says so, then `cd ~/openfamily/deploy`.

**3. Create the settings and secrets.** This makes the database password, the sign-in secret and the push notification keys, and saves them in `.env` without showing them.

```bash
scripts/init-env.sh your-name.duckdns.org you@example.com
```

**4. Start it.** The first start can take ten minutes or so on this small server. OpenFamily then runs, but only inside the server.

```bash
scripts/start.sh
```

**5. Add OpenFamily to Caddy.** The script first checks that your DuckDNS name leads to this server. It then shows what it will add and asks before changing anything. It tests the new file, keeps a copy of the old one, and reloads Caddy without stopping it. Caddy then gets the HTTPS certificate by itself.

```bash
sudo scripts/add-to-caddy.sh
```

Open your other sites once to see that they still work. If anything is wrong, the script's last line is the command that undoes the change.

**6. Create your family.** Open `https://your-name.duckdns.org`. Choose your language on the sign-in page first, because new accounts otherwise start in French. Create your account, then add the family profiles under **Family**. Your spouse can join through an invite link from the same page.

**7. Close sign-ups.** People you invite can still join afterwards.

```bash
scripts/registration.sh close
```

**8. Turn on the nightly backup, and try a restore once.** The test uses a temporary database and does not touch your data.

```bash
scripts/install-cron.sh
scripts/backup.sh
scripts/test-restore.sh
```

**9. Check everything.** This also shows the real memory use. In the `free -h` table, look at **available**: below about 100 MB, the server is short of memory.

```bash
scripts/check.sh
```

From another computer, this must fail or time out, because the database is not reachable: `nc -vz -w 5 your-name.duckdns.org 5432`

Do the same with port 3080. It must fail too.

## Put it on the phones

**iPhone** (iOS 16.4 or later)
1. Open the address in **Safari**.
2. Tap **Share**, then **Add to Home Screen**, then **Add**. If there is an **Open as Web App** switch, leave it on.
3. Open the app **from the new icon** and sign in.
4. Go to **Settings**, **Push notifications**, **Enable notifications**, then **Allow**.

On an iPhone, notifications only work in the app opened from the Home Screen, not in a Safari tab.

**Android**
1. Open the address in **Chrome**.
2. Tap the **⋮** menu, then **Add to Home screen**, then **Install**.
3. Open it from the icon, sign in, and enable notifications in the same place.

**Test a notification:** create an appointment that starts in 35 minutes, with a reminder 30 minutes before. It should arrive on every signed-in phone about 5 minutes later.

**Test live updates:** open **Tasks** on two phones and add a task on one. It should appear on the other within seconds.

## The app icon

The pictures are in `deploy/icons` and replace the ones that come with OpenFamily, also after updates. To use another picture, replace the PNG files (same names and sizes, no transparent corners), raise the number in `deploy/nginx/01-family-icon.conf`, then run `scripts/start.sh && docker restart openfamily-client`.

A phone keeps the icon it got when the app was added. Delete the app from the Home Screen and add it again to see the new one. The family's data is on the server and stays, but you sign in and enable notifications again.

## The app name

The family sees **VA Family Tracker**, and **VA Family** under the Home Screen icon, where long names are cut off. The name is put in each time the containers start, by the two files in `deploy/branding`, so it also stays after updates. The logo inside the app is `deploy/icons/app-logo.png`.

To change the name, edit the two lines under `x-name` in `deploy/docker-compose.yml` (letters, digits and spaces only) and the name in `deploy/nginx/01-family-icon.conf`, then run `scripts/start.sh && docker restart openfamily-client`.

OpenFamily still appears in the Settings card about supporting that project. The authors' copyright line is there too, instead of on the sign-in page: the AGPL licence asks to keep it. On the server, the containers, the database, the folders and the backups also keep that name. If the old name shows up in a new place after an update, nothing is broken: that text is new or has changed.

A phone keeps the name it got when the app was added. Delete the app and add it again to see the new one, or on iPhone type the name when you add it.

## The calendar as its own app

`https://your-name.duckdns.org/calendar` can be added to the Home Screen next to the main app. It has its own icon and opens straight on the calendar.

1. In **Safari**, type or paste that address. Don't get there by tapping **Calendar** inside the app, or the phone takes the main icon.
2. Tap **Share**, then **Add to Home Screen**, then **Add**. You can change the name there.
3. Open it from the new icon and sign in if it asks. The iPhone keeps the two apps apart.

On **Android**, Chrome may only offer the main app when that is installed already. Then add the calendar first and the main app after it.

Enable notifications in the main app only, or each one arrives twice.

## Update

```bash
cd ~/openfamily/deploy && scripts/update.sh
```

It downloads the latest official release, makes a backup, restarts and checks the app. If the check fails, it goes back to the old version and the data from just before the update. To choose a version: `scripts/update.sh 2.6.0`.

About once a month, also update the database software (this stays on PostgreSQL 16):

```bash
scripts/backup.sh && docker compose pull postgres && scripts/start.sh
```

## Back up and restore

A backup runs every night at 03:15 server time and the last 14 are kept. Its log is `~/openfamily-backups/backup.log`.

These backups are on the same server. Now and then, copy them to your own computer (run this there, not on the server):

```bash
scp -r ubuntu@your-name.duckdns.org:openfamily-backups .
```

To put a backup back, which **replaces all current data**:

```bash
ls ~/openfamily-backups
scripts/restore.sh ~/openfamily-backups/openfamily-nightly-DATE.dump
```

It asks you to type `RESTORE`, and saves the current data first.

On a new server, do install steps 1 and 2, copy `openfamily-secrets.env` from the backups to `~/openfamily/deploy/.env`, run `scripts/start.sh`, restore, then do step 5. If that server has no Caddy yet, install it first with `sudo apt install caddy`, and open ports 80 and 443 in its firewalls.

## If something goes wrong

| Problem | What to do |
|---|---|
| The address does not open | Check the IP address at DuckDNS, then `scripts/check.sh`. If the other sites do not open either, look at `systemctl status caddy` |
| Certificate warning | Wait two minutes, then `sudo journalctl -u caddy -n 50 --no-pager` |
| The app shows an error | `docker logs --tail 100 openfamily-server` |
| Someone forgot their password | `docker exec -it openfamily-server node server/dist/scripts/authAdmin.js set-password --email them@example.com` |
| The app is in French | **Settings** (or **Plus**, **Paramètres**), then choose the language. Each person chooses their own |
| You want another address | Change `DOMAIN` in `deploy/.env`, run `scripts/start.sh`, delete the OpenFamily block at the end of `/etc/caddy/Caddyfile`, then do step 5 again. Phones need the new address added again |
| Changed something in `.env` | `scripts/start.sh` applies it |

## Other apps on this server

OpenFamily has its own folder, database and Docker networks, and does not touch the other apps. They do share the memory. If `scripts/check.sh` shows less than about 100 MB **available**, stop an app you do not need, or move OpenFamily to a bigger server.
