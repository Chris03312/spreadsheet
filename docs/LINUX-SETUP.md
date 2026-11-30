# Linux server setup: the Spreadsheet app

This guide sets up the app on **one Ubuntu 24.04 server**:

- **Node.js + PostgreSQL**, served over **HTTPS** directly by Node (no web server needed).
- The Node server serves the **built React client** from `client/build`.
- Calls are placed by each agent's **gateway phone**: an Android phone (7.0 or newer) with a SIM,
  running our **Call Gateway** app (`gateway-app/`). The app records every call and uploads the
  recording to this server. No telephony software runs on the server.

Follow the steps in order. Run commands on the server over SSH unless a step says
**On your Windows PC** or **On each phone**.

> Replace `192.168.3.36` everywhere if your server has a different IP, and `192.168.3.0/24` if your
> office network is different.

---

## 0. The final picture

```
 Agent PC (Chrome/Edge)
   │  https://192.168.3.36           ← the app (Node, port 443)
   ▼
 Ubuntu 24.04  192.168.3.36
   Node app :443 (HTTPS) ──► PostgreSQL :5432 (local only)
   │      ▲
   │      └── :8085 (HTTP, LAN only) ◄── phones: call events + recordings
   │
   └── HTTP :8084 ──► each agent's gateway phone (dial / hang up)

 Recordings: /var/lib/spreadsheet/recordings  →  ▶ Play in each row's Call History
```

| Port | Protocol | Who uses it | Open in firewall? |
|---|---|---|---|
| 22 | TCP | SSH (you) | yes |
| 443 | TCP | Agents' browsers → app | yes |
| 8085 | TCP | Gateway phones → server (call events, recordings) | **office network only** |
| 5432 | TCP | Database | **no** (local only) |
| 8084 | TCP | Server → gateway phones (outbound) | no inbound rule needed |

Why port 8085: the app runs on HTTPS with a self-signed certificate, which Android apps refuse.
Port 8085 is plain HTTP and serves **only** the phones' two endpoints, each protected by a secret
token per agent. It is never exposed to the internet.

**What you need:**
- SSH access to the server with a `sudo` user.
- The project in a **private** GitHub repository.
- One Android phone (7.0+) with a SIM per agent, on the same Wi-Fi/LAN as the server.

---

## 1. Prepare Ubuntu

```bash
sudo apt update && sudo apt upgrade -y
sudo timedatectl set-timezone Asia/Manila
sudo apt install -y curl ca-certificates openssl ufw git
```

**IP addresses.** In the router, give the **server and every gateway phone** a **DHCP reservation**
so their IPs never change. (The softphone stores each phone's IP; the phones store the server's.)

**Create a user for the app** (it runs as this user, not root):

```bash
sudo adduser --system --group --home /var/lib/spreadsheet spreadsheet
sudo mkdir -p /var/lib/spreadsheet/recordings
sudo chown -R spreadsheet:spreadsheet /var/lib/spreadsheet
sudo chmod 750 /var/lib/spreadsheet/recordings
```

✔ **Check:** `timedatectl` shows `Asia/Manila`; `ip -br a` shows the expected IP.

---

## 2. Install PostgreSQL 17

```bash
sudo apt install -y postgresql-common
sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
sudo apt install -y postgresql-17
```

Create the database and its own user. **Pick a strong password** and note it for step 4:

```bash
sudo -u postgres psql -c "CREATE USER spreadsheet WITH PASSWORD 'CHANGE-ME-db-password';"
sudo -u postgres psql -c "CREATE DATABASE spreadsheet_db OWNER spreadsheet;"
# Optional, makes big uploads ~2.5x faster (server/workers/importWorker.js; needs PostgreSQL 15+):
sudo -u postgres psql -c "GRANT SET ON PARAMETER session_replication_role TO spreadsheet;"
```

✔ **Check:** `psql -h 127.0.0.1 -U spreadsheet -d spreadsheet_db -c 'select 1'` asks for the password and prints `1`.

---

## 3. Install Node.js 22

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
```

✔ **Check:** `node -v` prints `v22.x`.

---

## 4. Get the app from GitHub

The code lives in a **private** GitHub repository. `node_modules`, builds, `.env` files and
recordings are never committed (see `.gitignore`); the server gets its own `.env` below.

**Give the server read-only access to the repo** with a deploy key:

```bash
sudo -u spreadsheet mkdir -p -m 700 /var/lib/spreadsheet/.ssh
sudo -u spreadsheet ssh-keygen -t ed25519 -N "" -C spreadsheet-server -f /var/lib/spreadsheet/.ssh/id_ed25519
sudo -u spreadsheet sh -c 'ssh-keyscan github.com >> /var/lib/spreadsheet/.ssh/known_hosts'
sudo cat /var/lib/spreadsheet/.ssh/id_ed25519.pub
```

Copy the printed line. On GitHub, open the repo → **Settings → Deploy keys → Add deploy key**, paste it,
leave **Allow write access** unticked, and save.

**Clone, install, and build the client:**

```bash
sudo mkdir -p /opt/spreadsheet && sudo chown spreadsheet:spreadsheet /opt/spreadsheet
sudo -u spreadsheet git clone -b v1 git@github.com:Chris03312/spreadsheet.git /opt/spreadsheet
cd /opt/spreadsheet
sudo -u spreadsheet npm ci --omit=dev
sudo -u spreadsheet bash -c 'cd client && npm ci && npm run build'
```

(The client build takes a few minutes and needs about 2 GB of RAM.)

Create the server's `.env`:

```bash
sudo -u spreadsheet tee /opt/spreadsheet/.env > /dev/null << EOF
PORT=443
SSL_CERT=/etc/ssl/spreadsheet/app.crt
SSL_KEY=/etc/ssl/spreadsheet/app.key
DB_HOST=127.0.0.1
DB_PORT=5432
DB_NAME=spreadsheet_db
DB_USER=spreadsheet
DB_PASSWORD=CHANGE-ME-db-password
JWT_SECRET=$(openssl rand -hex 32)
CALLGATE_SECRET=$(openssl rand -hex 32)
CLIENT_URL=https://192.168.3.36
# Gateway phones: call events + recordings (plain HTTP, office network only)
GATEWAY_HTTP_PORT=8085
CALLGATE_WEBHOOK_URL=http://192.168.3.36:8085
RECORDINGS_DIR=/var/lib/spreadsheet/recordings
EOF
sudo chmod 600 /opt/spreadsheet/.env
```

(`JWT_SECRET` and `CALLGATE_SECRET` are generated for you; keep them unchanged afterwards. Changing
`CALLGATE_SECRET` makes agents re-enter their phone passwords. Use the same DB password as in step 2.)

✔ **Check:** `ls /opt/spreadsheet/client/build/index.html` exists; `sudo cat /opt/spreadsheet/.env`
shows long `JWT_SECRET` and `CALLGATE_SECRET` values.

---

## 5. Set up the database

Choose **A** (start empty) **or** B (bring your PC's data).

**A. Start empty.** Create the tables and the first admin:

```bash
cd /opt/spreadsheet
sudo -u spreadsheet npm run db:setup
sudo -u spreadsheet npm run db:create-admin -- admin 'CHANGE-ME-admin-password'
```

**B. Move the data from your PC.**
1. **On your Windows PC**, dump the database and copy the dump (and any recordings) to the server:

   ```powershell
   & "C:\Program Files\PostgreSQL\16\bin\pg_dump.exe" -U postgres -h localhost -Fc -f D:\spreadsheet.dump spreadsheet
   scp D:\spreadsheet.dump YOUR-SSH-USER@192.168.3.36:/tmp/
   scp -r C:\Users\YOU\Desktop\WEBDEV\spreadsheet\spreadsheet\recordings YOUR-SSH-USER@192.168.3.36:/tmp/
   ```

   (Use the database name from your PC's `.env`, `DB_NAME`. Skip the second `scp` if there are no recordings.)

2. **On the server**, restore it, move the recordings in, then run the migrations:

   ```bash
   pg_restore -h 127.0.0.1 -U spreadsheet -d spreadsheet_db --no-owner --no-acl /tmp/spreadsheet.dump
   sudo cp /tmp/recordings/*.m4a /var/lib/spreadsheet/recordings/ 2>/dev/null
   sudo chown -R spreadsheet:spreadsheet /var/lib/spreadsheet/recordings
   cd /opt/spreadsheet && sudo -u spreadsheet npm run db:setup
   ```

✔ **Check:** `db:setup` prints `Database schema created successfully!`.

---

## 6. HTTPS certificate (self-signed)

Logins and customer data travel over the office network, so the app is served over HTTPS. Node
serves it directly with this certificate.

```bash
sudo mkdir -p /etc/ssl/spreadsheet
sudo openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
  -keyout /etc/ssl/spreadsheet/app.key -out /etc/ssl/spreadsheet/app.crt \
  -subj "/CN=192.168.3.36" -addext "subjectAltName=IP:192.168.3.36"
sudo chown -R spreadsheet:spreadsheet /etc/ssl/spreadsheet
sudo chmod 600 /etc/ssl/spreadsheet/app.key
```

✔ **Check:** `sudo openssl x509 -in /etc/ssl/spreadsheet/app.crt -noout -ext subjectAltName` shows `IP Address:192.168.3.36`.

---

## 7. Run the app as a service

Port 443 is normally reserved for root. `AmbientCapabilities` lets the app's own user open it without
running as root.

```bash
sudo tee /etc/systemd/system/spreadsheet.service > /dev/null << 'EOF'
[Unit]
Description=Spreadsheet app
After=network.target postgresql.service

[Service]
User=spreadsheet
WorkingDirectory=/opt/spreadsheet
Environment=NODE_ENV=production
AmbientCapabilities=CAP_NET_BIND_SERVICE
ExecStart=/usr/bin/node server/index.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now spreadsheet
```

✔ **Check:**
- `curl -sk https://127.0.0.1/api/health` prints `{"ok":true,…}`.
- `journalctl -u spreadsheet -n 5` shows `Server running on https port 443` **and**
  `Gateway phones: http port 8085 (call events and recordings only)`.
- `curl -s -o /dev/null -w '%{http_code}\n' -X POST http://127.0.0.1:8085/api/callgate/webhook/0` prints `404`
  (the phone port is up and refuses unknown tokens).
- On your PC, open `https://192.168.3.36`, accept the warning (**Advanced → Proceed to 192.168.3.36**), and log in.

The Node server serves the built client. If `client/build` is missing, the page shows a build
reminder — run `npm run build` and restart the service.

Live logs: `journalctl -u spreadsheet -f` (Ctrl+C to stop).

---

## 8. Firewall

```bash
sudo ufw allow OpenSSH
sudo ufw allow 443/tcp                                          # the app
sudo ufw allow from 192.168.3.0/24 to any port 8085 proto tcp   # gateway phones (office network only)
sudo ufw enable
sudo ufw status numbered
```

Do **not** open 5432, and never open 8085 to the internet. Outbound traffic to the phones (port 8084)
is allowed by default.

✔ **Check:** `sudo ufw status` lists the rules above; `https://192.168.3.36` still loads.

---

## 9. Each gateway phone (once)

The app is in the repository: `gateway-app/CallGateway.apk` (Android 7.0 and newer).
Details: [gateway-app/README.md](../gateway-app/README.md).

1. **On your Windows PC**, copy `CallGateway.apk` to the phone (USB cable, or send it to yourself)
   and open it on the phone. Allow installing apps from that source when asked.
2. **On the phone**, open **Call Gateway** and tap, in order:
   - **Allow phone, microphone and call log**, and allow everything.
   - **Turn on recording (Accessibility → Call Gateway)** (Android 10+): switch *Call Gateway* on.
     Without it, Android 10+ blocks recording during calls.
   - **Keep running (turn off battery saving)**.

   Every checklist line should show ✅. On Xiaomi, Oppo, Vivo, Realme and Huawei phones also allow
   **Autostart** and set battery to **No restrictions** for the app in the phone's settings.
3. Note the **address** at the top (e.g. `http://192.168.3.50:8084`) and the **username / password**.
4. **No internet needed.** If the phone says *This network has no internet access*, choose
   **Stay connected** (and *Don't ask again*). Calls use the SIM; the app talks to the server over Wi-Fi.
5. Keep the phone **plugged in** on the agent's desk. Calls go on **speaker** so the recording
   captures both sides. Pick a quiet spot.

✔ **Check:** from the server, `curl -s -u USER:PASS http://PHONE-IP:8084/api/v1/status` prints
`{"inCall":false,…,"recordingReady":true}`.

---

## 10. Each agent's PC (once)

1. Open **`https://192.168.3.36`** in Chrome or Edge and accept the certificate warning
   (**Advanced → Proceed**).
2. Log in and open a spreadsheet. Expand the softphone (toolbar) → **Set up phone** (or **⚙**).
3. Enter the gateway phone's **IP**, **port** `8084`, and the **username / password** from the
   Call Gateway app. Click **Check device**, then **Save**.

Each agent should use **one browser tab** for calls.

✔ **Check:** **Check device** says *Phone reachable… Recording is ready*; after **Save**, the
Call Gateway app shows *Linked to the PC server*, and the softphone shows **Ready to dial**.

---

## 11. First real call

1. Log in as an agent and open a spreadsheet from their campaign.
2. Select a row with a customer number and click **Call**.
3. The phone dials on speaker; the softphone shows **In Call** and fills the dialing, talk start,
   and end times into the row.
4. Click **End Call** (or hang up on the phone). The call is logged automatically.
5. Open the row's **History** (clock icon). The call shows a green mic; expand it and click
   **Play recording**. (The phone uploads it a few seconds after the call.)

---

## 12. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| *Cannot reach your phone* | Wrong IP/port, app closed, or phone on another network | Open Call Gateway on the phone; from the server, `curl -u USER:PASS http://PHONE-IP:8084/api/v1/status`; re-enter the settings |
| *Your phone rejected the username/password* | Login changed in the app | Copy username/password from the Call Gateway app screen |
| *Recording is NOT ready* on Check device | Setup checklist incomplete | Open Call Gateway, fix every ❌ (Accessibility on Android 10+) |
| App says *Not linked to the PC server* | Phone never received the server address | Re-save the phone in the softphone ⚙; check `CALLGATE_WEBHOOK_URL` and that port 8085 is open to the LAN |
| Calls work but end/answer times don't update | Phone can't reach port 8085 | From the phone's browser open `http://192.168.3.36:8085/api/callgate/webhook/0` (should show a blank page / 404, not time out); check `ufw` |
| No **Play recording** on a call | Upload still pending, or recording blocked | Wait a minute; check the app's *Recent activity*; recordings left on the phone upload automatically later |
| Recording is quiet or one-sided | Speaker off or phone far from the agent | Keep *Put calls on speaker* on in the app; keep the phone close; try another *Audio source* |
| End Call doesn't end the call | Phone didn't allow it | Grant all permissions in the app (Android 9+ needs *End calls from the PC*); hang up on the phone |
| Calls stop after a while | Phone killed the app to save battery | Battery saving off, Autostart on, phone plugged in |
| *Enter a mobile number starting with 09…* | The number isn't a PH mobile | Use `09XXXXXXXXX` or `+639XXXXXXXXX` |
| The app shows a build reminder | `client/build` is missing on the server | `cd /opt/spreadsheet && npm run build`, then restart the service |
| Blank page after an update | Old cached bundle | Hard-reload (Ctrl+F5) |

Logs:

```bash
journalctl -u spreadsheet -f      # server logs (HTTP, phones, recordings, errors)
```

---

## 13. Updating the app later

**On your Windows PC**, commit and push your changes:

```powershell
cd C:\Users\YOU\Desktop\WEBDEV\spreadsheet\spreadsheet
git add -A
git commit -m "Describe what changed"
git push
```

**On the server**, pull, rebuild, and restart:

```bash
cd /opt/spreadsheet
sudo -u spreadsheet git pull
sudo -u spreadsheet npm ci --omit=dev
sudo -u spreadsheet bash -c 'cd client && npm ci && npm run build'
sudo -u spreadsheet npm run db:setup          # applies any new migrations; safe to re-run
sudo systemctl restart spreadsheet
```

Your server's `.env` and recordings are kept (git ignores them).

**Updating the phone app:** when `gateway-app/CallGateway.apk` changes, install the new APK over
the old one on each phone. Its settings and login are kept.

### Nightly backups

```bash
sudo mkdir -p /var/backups/spreadsheet && sudo chown postgres /var/backups/spreadsheet
sudo tee /etc/cron.d/spreadsheet-backup > /dev/null << 'EOF'
# Database every night at 02:00, kept 14 days
0 2 * * * postgres pg_dump -Fc spreadsheet_db > /var/backups/spreadsheet/db-$(date +\%F).dump && find /var/backups/spreadsheet -name 'db-*.dump' -mtime +14 -delete
# Recordings: copy new files every night at 02:30 (kept until you delete them)
30 2 * * * root mkdir -p /var/backups/spreadsheet/recordings && cp -n /var/lib/spreadsheet/recordings/*.m4a /var/backups/spreadsheet/recordings/ 2>/dev/null
EOF
```

Alternatively, from a checkout with `pg_dump` installed, `npm run db:backup` writes a gzipped dump to
`backups/` and keeps 14 days (it reads `DB_*` from `.env`).

Set `ALERT_WEBHOOK_URL` in `.env` to a Slack-compatible webhook to be notified if the database
health check starts failing. The monitor runs inside the Node server; no extra service is needed.

Copy `/var/backups/spreadsheet/` off the server now and then.

**Disk space for recordings:** about **0.5 MB per minute** of talk (≈ 30 MB per hour). The app deletes recordings **7 days** after upload (nightly between 12 AM and 7 AM, `server/retention.js`); the nightly backup copy above keeps its own copies until you delete them. Check with
`du -sh /var/lib/spreadsheet/recordings`.

To restore a dump:

```bash
sudo -u postgres pg_restore -d spreadsheet_db --clean /var/backups/spreadsheet/db-YYYY-MM-DD.dump
```
