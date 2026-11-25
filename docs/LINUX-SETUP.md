# Linux server setup: the Spreadsheet app

This guide sets up the app on **one Ubuntu 24.04 server**:

- **Node.js + PostgreSQL**, served over **HTTPS** directly by Node (no web server needed).
- The Node server serves the **built React client** from `client/build`.
- Calls are placed by each agent's **CallGate phone**; no telephony software runs on this server.

Follow the steps in order. Run commands on the server over SSH unless a step says
**On your Windows PC**.

> Replace `192.168.3.36` everywhere if your server has a different IP.

---

## 0. The final picture

```
 Agent PC (Chrome/Edge)
   │  https://192.168.3.36        ← the app (Node, port 443)
   ▼
 Ubuntu 24.04  192.168.3.36
   Node app :443 (HTTPS) ──► PostgreSQL :5432 (local only)
   │
   └── HTTP :8084 ──► each agent's CallGate phone (same LAN)
```

| Port | Protocol | Who uses it | Open in firewall? |
|---|---|---|---|
| 22 | TCP | SSH (you) | yes |
| 443 | TCP | Agents' browsers → app | yes |
| 5432 | TCP | Database | **no** (local only) |
| 8084 | TCP | The server → CallGate phones (outbound) | no inbound rule needed |

**What you need:**
- SSH access to the server with a `sudo` user.
- The project in a **private** GitHub repository.
- Each agent's CallGate phone reachable from the server on the same LAN (or VPN).

---

## 1. Prepare Ubuntu

```bash
sudo apt update && sudo apt upgrade -y
sudo timedatectl set-timezone Asia/Manila
sudo apt install -y curl ca-certificates openssl ufw git
```

**IP address.** Give the server a **DHCP reservation** in the router so its IP never changes.

**Create a user for the app** (it runs as this user, not root):

```bash
sudo adduser --system --group --home /var/lib/spreadsheet spreadsheet
sudo mkdir -p /var/lib/spreadsheet && sudo chown spreadsheet:spreadsheet /var/lib/spreadsheet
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

The code lives in a **private** GitHub repository. `node_modules`, builds, and `.env` files are never
committed (see `.gitignore`); the server gets its own `.env` below.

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
CLIENT_URL=https://192.168.3.36
EOF
sudo chmod 600 /opt/spreadsheet/.env
```

(`JWT_SECRET` is generated for you. Use the same DB password you set in step 2.)

✔ **Check:** `ls /opt/spreadsheet/client/build/index.html` exists; `sudo cat /opt/spreadsheet/.env` shows a long `JWT_SECRET`.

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
1. **On your Windows PC**, dump the database and copy the dump to the server:

   ```powershell
   & "C:\Program Files\PostgreSQL\17\bin\pg_dump.exe" -U postgres -Fc -f D:\spreadsheet.dump spreadsheet_db
   scp D:\spreadsheet.dump YOUR-SSH-USER@192.168.3.36:/tmp/
   ```

2. **On the server**, restore it, then run the migrations:

   ```bash
   pg_restore -h 127.0.0.1 -U spreadsheet -d spreadsheet_db --no-owner --no-acl /tmp/spreadsheet.dump
   cd /opt/spreadsheet && sudo -u spreadsheet npm run db:setup
   ```

✔ **Check:** `db:setup` prints `Database schema created successfully!`.

---

## 6. HTTPS certificate (self-signed)

Browsers only allow the **microphone** (used for local recordings) and the File System Access API on
HTTPS pages, so the app must be served over HTTPS. Node serves it directly with this certificate.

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
- `journalctl -u spreadsheet -n 5` shows `Server running on https port 443`.
- On your PC, open `https://192.168.3.36`, accept the warning (**Advanced → Proceed to 192.168.3.36**), and log in.

The Node server serves the built client. If `client/build` is missing, the page shows a build
reminder — run `npm run build` and restart the service.

Live logs: `journalctl -u spreadsheet -f` (Ctrl+C to stop).

---

## 8. Firewall

```bash
sudo ufw allow OpenSSH
sudo ufw allow 443/tcp      # the app
sudo ufw enable
sudo ufw status numbered
```

Do **not** open 5432. It is only used inside the server. Outbound traffic to the CallGate phones
(port 8084) is allowed by default.

✔ **Check:** `sudo ufw status` lists the rules above; `https://192.168.3.36` still loads.

---

## 9. Each agent's PC (once)

1. Open **`https://192.168.3.36`** in Chrome or Edge and accept the certificate warning
   (**Advanced → Proceed**).
2. Log in and open a spreadsheet. Click **Allow** when the browser asks for the microphone
   (needed for local call recordings).
3. In the softphone **⚙ Settings**, enter the agent's CallGate **Device IP**, **Port**, username, and
   password, click **Check device**, then **Save**.
4. Optionally pick a **recordings folder** under **⚙ → Recordings**. Recordings are stored on this PC
   (IndexedDB), and copied to that folder when one is chosen. Chrome/Edge only for the folder picker.

Each agent should use **one browser tab** for calls. A newer tab takes the phone over from an older one.

✔ **Check:** **Check device** says the phone can be reached, and the softphone shows **Ready to dial**.

---

## 10. First real call

1. Log in as an agent and open a spreadsheet from their campaign.
2. Select a row with a customer number and click **Call**.
3. The phone dials; the softphone shows **In Call** when the call connects and fills the dialing,
   talk start, and end times into the row.
4. Click **End Call**, add notes if needed, and **Save**.
5. Open the row's **Call History** to see the call. Its recording (agent microphone only) is in the
   softphone's **Recordings** list on that PC.

---

## 11. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| *Cannot reach the phone* | Wrong IP/port, CallGate not started, or the server can't reach the phone | Start CallGate (**Offline** mode); confirm the server can `curl http://PHONE-IP:8084/`; re-enter the settings |
| *CallGate login failed* | Wrong username/password | Copy them from CallGate → **Settings → Server** |
| *Enter a mobile number starting with 09…* | The number isn't a PH mobile | Use `09XXXXXXXXX` or `+639XXXXXXXXX` |
| Recording is silent | Mic blocked or the wrong input device | Click the lock icon in the address bar → **Microphone → Allow**; check Windows sound settings |
| *Recording folder* picker missing | Browser doesn't support the File System Access API | Use Chrome or Edge; without a folder, recordings still stay in the browser |
| The app shows a build reminder | `client/build` is missing on the server | `cd /opt/spreadsheet && npm run build`, then restart the service |
| Blank page after an update | Old cached bundle | Hard-reload (Ctrl+F5) |

Logs:

```bash
journalctl -u spreadsheet -f      # server logs (HTTP, CallGate, errors)
```

---

## 12. Updating the app later

**On your Windows PC**, commit and push your changes:

```powershell
cd D:\WEBSITES\Spreadsheet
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

Your server's `.env` is kept (git ignores it).

### Nightly backups

```bash
sudo mkdir -p /var/backups/spreadsheet && sudo chown postgres /var/backups/spreadsheet
sudo tee /etc/cron.d/spreadsheet-backup > /dev/null << 'EOF'
# Database every night at 02:00, kept 14 days
0 2 * * * postgres pg_dump -Fc spreadsheet_db > /var/backups/spreadsheet/db-$(date +\%F).dump && find /var/backups/spreadsheet -name 'db-*.dump' -mtime +14 -delete
EOF
```

Alternatively, from a checkout with `pg_dump` installed, `npm run db:backup` writes a gzipped dump to
`backups/` and keeps 14 days (it reads `DB_*` from `.env`).

Set `ALERT_WEBHOOK_URL` in `.env` to a Slack-compatible webhook to be notified if the database
health check starts failing. The monitor runs inside the Node server; no extra service is needed.

Copy `/var/backups/spreadsheet/` off the server now and then. Call recordings live on each agent's
PC, not on the server, so back them up per PC if they matter.

To restore a dump:

```bash
sudo -u postgres pg_restore -d spreadsheet_db --clean /var/backups/spreadsheet/db-YYYY-MM-DD.dump
```
