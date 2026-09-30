# Linux server setup: Asterisk + the Spreadsheet app on one server

This guide sets up **everything on one Ubuntu 24.04 server (192.168.3.36)**:

- **The Spreadsheet app** (Node.js + PostgreSQL), served over **HTTPS** directly by Node (no web server needed).
- **Asterisk 20**, the phone server. Agents talk to customers **through the browser**
  (headset, two-way audio over WebRTC). Customers are called on their mobiles through the **GOIP** GSM gateways.

Follow the steps in order. Every step ends with a **✔ Check** so you know it worked
before moving on. Run commands on the server over SSH unless a step says
**On your Windows PC**.

> Replace `192.168.3.36` everywhere if your server has a different IP.
> Replace `192.168.3.50` with your GOIP's IP (add one line per GOIP where noted).

---

## 0. The final picture

```
 Agent PC (Chrome/Edge + headset)
   │  https://192.168.3.36          ← the app (Node, port 443)
   │  wss://192.168.3.36:8089/ws    ← the browser phone (Asterisk)
   │  UDP 10000–20000               ← call audio, both directions
   ▼
 Ubuntu 24.04  192.168.3.36
   Node app :443 (HTTPS) ──► PostgreSQL :5432              (5432 local only)
                      │ ARI http://127.0.0.1:8088          (local only)
                      ▼
                  Asterisk ── SIP UDP 5060 + RTP ──► GOIP ──► GSM ──► customer's 09… mobile
```

| Port | Protocol | Who uses it | Open in firewall? |
|---|---|---|---|
| 22 | TCP | SSH (you) | yes |
| 443 | TCP | Agents' browsers → app | yes |
| 8089 | TCP | Agents' browsers → phone server (secure WebSocket) | yes |
| 10000–20000 | UDP | Call audio (browsers and GOIPs) | yes |
| 5060 | UDP | GOIP gateways → Asterisk | only from the GOIP IPs |
| 5432, 8088 | TCP | Database, ARI | **no** (local only) |

**What you need:**
- SSH access to 192.168.3.36 with a `sudo` user.
- The project pushed to a **private** GitHub repository (`D:\WEBSITES\Spreadsheet` is already a git repo).
- Each GOIP's IP address and web login.
- A headset for each agent. Agents use **Chrome or Edge**.

---

## 1. Prepare Ubuntu

```bash
sudo apt update && sudo apt upgrade -y
sudo timedatectl set-timezone Asia/Manila
sudo apt install -y curl ca-certificates openssl ufw git
```

**IP address.** The server already gets `192.168.3.36` from DHCP. Make that a **DHCP reservation** in
the router (bind it to the server's MAC address, shown by `ip link`). The certificates, the GOIPs and
the agents' bookmarks all use this IP, and they break if it ever changes.

**Create a user for the app** (it runs as this user, not root):

```bash
sudo adduser --system --group --home /var/lib/spreadsheet spreadsheet
sudo mkdir -p /var/lib/spreadsheet && sudo chown spreadsheet:spreadsheet /var/lib/spreadsheet
```

✔ **Check:** `timedatectl` shows `Asia/Manila`; `ip -br a` shows `192.168.3.36`.

---

## 2. Install PostgreSQL 17

This uses the same major version as your PC, so an existing database can be moved over (step 5).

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

The code lives in a **private** GitHub repository. You push from your PC and the server pulls.
`node_modules`, builds, and `.env` files are never committed (see `.gitignore`); the server gets its own `.env` below.

**Give the server read-only access to the repo** with a deploy key:

```bash
sudo -u spreadsheet mkdir -p -m 700 /var/lib/spreadsheet/.ssh
sudo -u spreadsheet ssh-keygen -t ed25519 -N "" -C spreadsheet-server -f /var/lib/spreadsheet/.ssh/id_ed25519
sudo -u spreadsheet sh -c 'ssh-keyscan github.com >> /var/lib/spreadsheet/.ssh/known_hosts'
sudo cat /var/lib/spreadsheet/.ssh/id_ed25519.pub
```

Copy the printed line. On GitHub, open the repo → **Settings → Deploy keys → Add deploy key**, paste it,
leave **Allow write access** unticked, and save.

**Clone, install, and build:**

```bash
sudo mkdir -p /opt/spreadsheet && sudo chown spreadsheet:spreadsheet /opt/spreadsheet
sudo -u spreadsheet git clone git@github.com:YOUR-GITHUB-USER/YOUR-REPO.git /opt/spreadsheet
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

(Use the same DB password you set in step 2. `JWT_SECRET` is generated for you.)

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

Your users, spreadsheets, and Call Settings come along. You change the ARI URL in step 8.

✔ **Check:** `db:setup` prints `Database schema created successfully!`.

---

## 6. HTTPS certificate (self-signed)

Browsers only allow the **microphone** on HTTPS pages, so the app must be served over HTTPS.
Node serves it directly with this certificate (`SSL_CERT` / `SSL_KEY` in `.env`). No nginx is needed.

Make one certificate for the server's IP. **Asterisk reuses the same one**, so agents accept a single certificate:

```bash
sudo mkdir -p /etc/ssl/spreadsheet /etc/asterisk/keys
sudo openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
  -keyout /etc/ssl/spreadsheet/app.key -out /etc/ssl/spreadsheet/app.crt \
  -subj "/CN=192.168.3.36" -addext "subjectAltName=IP:192.168.3.36"
sudo chown -R spreadsheet:spreadsheet /etc/ssl/spreadsheet
sudo chmod 600 /etc/ssl/spreadsheet/app.key
sudo cp /etc/ssl/spreadsheet/app.crt /etc/asterisk/keys/asterisk.crt
sudo cp /etc/ssl/spreadsheet/app.key /etc/asterisk/keys/asterisk.key
```

✔ **Check:** `sudo openssl x509 -in /etc/ssl/spreadsheet/app.crt -noout -ext subjectAltName` shows `IP Address:192.168.3.36`.

---

## 7. Run the app as a service

Port 443 is normally reserved for root. `AmbientCapabilities` lets the app's own user open it without running as root.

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
- On your PC, open `https://192.168.3.36`, accept the warning (**Advanced → Proceed to 192.168.3.36**), and log in as the admin.

Live logs: `journalctl -u spreadsheet -f` (Ctrl+C to stop). `ARI` messages are expected until step 8.
Always type **https://**. Plain `http://192.168.3.36` doesn't answer.

---

## 8. Asterisk: Call Settings, extensions, deploy script

All Asterisk config is generated by the app, so you don't edit Asterisk files by hand.

1. **Give each agent an extension.** Go to **Admin → Users** and set an extension (for example `1001`, `1002`)
   on each agent's card. Each agent automatically gets a secret SIP password.
   Don't use `600`; that's the echo test.
2. **Admin → Call Settings → ARI Connection:**

   | Field | Value |
   |---|---|
   | ARI URL | `http://127.0.0.1:8088` (Asterisk is on this same server) |
   | ARI User | `softphone` |
   | ARI Password | a long random password (e.g. from `openssl rand -hex 16`) |
   | Dialplan Context | `softphone-app` |

3. **GOIP GSM Gateways:** click **Add GOIP** for each device and fill in:
   - IP address
   - Trunk name
   - Register username and password (you choose them; the same ones go into the GOIP in step 10)
   - SIM slots

   Then tick **Enabled**. Changes save by themselves.
4. Scroll down, click **Generate SSH Deploy Script**, then **Download deploy.sh**.
5. **On your Windows PC**, copy the script to the server:

   ```powershell
   scp $HOME\Downloads\deploy-asterisk.sh YOUR-SSH-USER@192.168.3.36:/tmp/
   ```

6. **On the server**, run it:

   ```bash
   sudo bash /tmp/deploy-asterisk.sh
   ```

The script:
- Installs Asterisk 20 and its sounds (first run only).
- Backs up `/etc/asterisk`.
- Writes the files below. You can preview all of them under **Config Files** in Call Settings.

| File | What it does |
|---|---|
| `ari.conf` | ARI login the app uses |
| `http.conf` | ARI on `127.0.0.1:8088` + HTTPS/WSS on `0.0.0.0:8089` for the browser phones |
| `rtp.conf` | audio ports 10000–20000, ICE on |
| `pjsip_softphone_transport.conf` | SIP over UDP 5060 (GOIPs) + WSS (browsers) |
| `pjsip_softphone.conf` | one **WebRTC** endpoint `agent-<ext>` per agent + one trunk per GOIP |
| `extensions_softphone.conf` | dialplan: `600` echo test, agent↔agent, 09/+639 mobiles through the GOIPs (one gateway at a time), recording, inbound GSM |

**The dialplan accepts** `09XXXXXXXXX` and `+639XXXXXXXXX` (also `639…` and `9XXXXXXXXX`). All of them are sent to the GOIP
as `09XXXXXXXXX`. Other numbers are refused with a "not in service" message.

**Run the script again** whenever you add or change an agent's extension, a GOIP, or the ARI settings.
It is safe to re-run.

✔ **Check:**

```bash
sudo asterisk -rx "core show version"        # Asterisk 20.x
sudo asterisk -rx "http show status"         # HTTP 127.0.0.1:8088 and HTTPS 0.0.0.0:8089 enabled
sudo asterisk -rx "pjsip show transports"    # transport-udp and transport-wss
sudo asterisk -rx "pjsip show endpoints"     # agent-1001 … and goip-trunk-1 …
journalctl -u spreadsheet -n 20              # "[ARI] Connected to Asterisk" and "Stasis app started"
```

In Call Settings, **Test Connection** says *Connected to Asterisk 20…*.

---

## 9. Firewall

```bash
sudo ufw allow OpenSSH
sudo ufw allow 443/tcp                    # the app
sudo ufw allow 8089/tcp                   # browser phones (secure WebSocket)
sudo ufw allow 10000:20000/udp            # call audio, both directions
sudo ufw allow from 192.168.3.50 to any port 5060 proto udp   # one line per GOIP
sudo ufw enable
sudo ufw status numbered
```

Do **not** open 5432 or 8088. They are only used inside the server.

✔ **Check:** `sudo ufw status` lists exactly the rules above; `https://192.168.3.36` still loads.

---

## 10. Configure each GOIP

In the GOIP's web page (`http://192.168.3.50`), under **Configurations → Call Settings**
(names vary by firmware):

| Setting | Value |
|---|---|
| Config mode | **Trunk Gateway** (Single server) |
| SIP Trunk Gateway / Registrar | `192.168.3.36`, port `5060` |
| Phone number / Authentication ID | the **Register Username** from Call Settings (e.g. `goip1`) |
| Password | the **Register Password** from Call Settings |
| Codec preference | **G.711u (PCMU)** first, then **G.711a (PCMA)**; turn the others off |
| NAT traversal / STUN | **off** (same LAN) |
| DTMF | RFC2833 |

Save and reboot the GOIP if it asks.

✔ **Check:**
- `sudo asterisk -rx "pjsip show contacts"` lists `goip1/sip:…@192.168.3.50` as **Avail**.
- The GOIP's status page shows **Registered** (`Y`) for SIP.

---

## 11. Each agent's PC (once)

1. Plug in the headset and set it as the default microphone and speaker in Windows.
2. Open **`https://192.168.3.36`** in Chrome or Edge and accept the certificate warning (**Advanced → Proceed**).
3. Log in and open a spreadsheet. The softphone asks for the **microphone**. Click **Allow**.
4. The softphone should show **Ready to dial**. If it says *Cannot reach the phone server*:
   1. Click **Open phone server** (it opens `https://192.168.3.36:8089/httpstatus`) and accept the warning there too.
   2. Close that tab, come back, and click **Retry**.

Each agent should use **one browser tab** for calls. A newer tab takes the phone over from an older one.

✔ **Check:** on the server, `sudo asterisk -rx "pjsip show contacts"` lists `agent-1001/…` as **Avail**
for each agent who is logged in.

---

## 12. Two-way audio

### How the audio travels

```
 agent's mic ─► browser ═══ WebRTC (DTLS-SRTP, UDP 10000–20000) ═══► Asterisk ─── RTP (G.711) ───► GOIP ─► GSM ─► customer
 agent's ear ◄─ browser ◄══════════════════════════════════════════ Asterisk ◄─────────────────── GOIP ◄─ GSM ◄─ customer
```

Every call has **two legs**, and both directions of each leg must work:
1. **Browser ⇄ Asterisk (WebRTC).** Audio is encrypted (DTLS-SRTP). The two sides find each other with ICE.
2. **Asterisk ⇄ GOIP (plain RTP).** Asterisk joins the two legs and records both sides.

What makes both directions work (the deploy script already sets all of this):
- **`direct_media=no`:** audio always goes through Asterisk. The browser and the GOIP can't talk to each other directly.
- **`webrtc=yes`:** turns on ICE, DTLS-SRTP, AVPF and rtcp-mux for the browser leg.
- **`rtp_symmetric=yes`, `force_rport=yes`, `rewrite_contact=yes`:** Asterisk sends audio back to the address
  it actually receives audio from, not the one written in the SIP message.
- **`rtp.conf`:** ports `10000–20000` with `icesupport=yes`. The firewall must allow this UDP range (step 9).
- **Codecs:** G.711 (ulaw/alaw) on both legs, so Asterisk never has to convert between codecs.
- **Microphone allowed in the browser.** It also lets the browser share its real LAN address instead of a hidden `.local` name.

### Test it in three stages

Each stage adds one more hop, so a failure points at the exact spot.

**a. Echo test (browser ⇄ Asterisk only).** In the softphone, type **`600`** and click **Call**.
You hear a short prompt, then **your own voice** comes back.
- Hear the prompt **and** your voice: both directions of the browser leg work.
- The panel shows *Ringing…* during the echo test. That's normal, because nobody else is being called.

**b. Agent ⇄ agent (two browsers).** On two PCs with two agents logged in, agent 1001 dials **`1002`**.
Agent 1002's softphone shows **Incoming Call**; they click **Answer**. Talk both ways.

**c. Agent ⇄ mobile (through the GOIP).** Call your own mobile: `09XXXXXXXXX`.
- Your mobile rings and you answer. Talk both ways.
- Hang up, then open **Call History** for that row and play the recording.
- **Hearing both voices in the recording** proves audio reached Asterisk from both sides.

### Watching the audio packets

```bash
sudo asterisk -rvvv
rtp set debug on        # during a call: "Got RTP packet from …" = received, "Sent RTP packet to …" = sent
rtp set debug off
exit
```

On a working call you see both **Got** and **Sent** lines for the browser's IP **and** for the GOIP's IP.
If one of the four is missing, that's the broken direction; see the table below.

---

## 13. First real call

1. Log in as an agent and open a spreadsheet from their campaign.
2. Select a row with a customer number and click **Call**.
3. The softphone shows *Ringing…*, then *In Call* when the customer answers. The dialing, talk start, and end times fill into the row.
4. Try **Mute** (the customer stops hearing you) and **Hold**, then **Hang Up**.
5. Open **Call History** for the row: the call and its recording are there.

---

## 14. Troubleshooting

### The browser phone doesn't connect

| Symptom | Cause | Fix |
|---|---|---|
| *Cannot reach the phone server* | The browser hasn't accepted the certificate on port 8089 | Click **Open phone server**, accept the warning, then **Retry** |
| Same, even after accepting the certificate | Port 8089 blocked, or Asterisk not listening | `sudo ufw status` shows 8089; `sudo asterisk -rx "http show status"` shows HTTPS enabled on 8089 |
| *Microphone is blocked* | Mic permission denied | Click the lock icon in the address bar, set **Microphone → Allow**, reload |
| *Open the app with https://* | Page opened over `http://` | Use `https://192.168.3.36` |
| *No phone extension is assigned* | The agent has no extension | Admin → Users → set an extension, then **re-run the deploy script** |
| Connects but never *Ready* | The endpoint doesn't exist in Asterisk yet (new extension) | Re-run the deploy script; check `pjsip show endpoints` |

### Audio problems

| Symptom | Likely cause | Fix |
|---|---|---|
| **Nobody hears anything** (echo test is silent) | UDP 10000–20000 blocked | `sudo ufw allow 10000:20000/udp`; also check any firewall on the agent PC |
| **Echo test works, but the customer's side is silent both ways** | GOIP audio blocked, or codec mismatch | GOIP codecs must be **G.711u/a only**; `rtp set debug on` should show packets to/from the GOIP IP |
| **Agent hears the customer, customer hears nothing** | Headset mic not selected / muted | Windows sound settings → pick the headset mic; in Chrome, `chrome://settings/content/microphone` → pick the headset |
| **Customer hears the agent, agent hears nothing** | Wrong output device, or browser audio blocked | Windows default speaker = headset; click anywhere on the page once (browsers block audio until the page is clicked) |
| **Audio stops after ~30 seconds** | ICE/DTLS failing to refresh, or an agent-PC VPN | Turn off the VPN; make sure the agent's PC reaches 192.168.3.36 directly; check `rtp set debug` |
| **One-way audio only through one GOIP** | That GOIP has NAT/STUN turned on | Turn NAT traversal/STUN **off** on the GOIP |
| **Choppy audio** | Wi-Fi / CPU | Use wired network for agent PCs; close heavy tabs |

### Calls

| Symptom | Cause | Fix |
|---|---|---|
| *Enter a mobile number starting with 09…* | The number isn't a PH mobile | Use `09XXXXXXXXX` or `+639XXXXXXXXX` |
| *Your browser phone did not answer* | The browser phone wasn't registered when you clicked Call | Wait for **Ready to dial**, then call again |
| Customer's phone never rings, "not in service" message | No GOIP enabled, or GOIP not registered | Call Settings → GOIP **Enabled**; `pjsip show contacts` shows the GOIP **Avail** |
| *ARI not connected* | Wrong ARI user/password, or Asterisk down | Call Settings → **Test Connection**; `sudo systemctl status asterisk` |
| Recording won't play | Call not answered, or folder permissions | `ls -l /var/spool/asterisk/recording/softphone/`, owned by `asterisk` |

### Where the logs are

```bash
journalctl -u spreadsheet -f                  # the app (ARI connection, call events, errors)
sudo asterisk -rvvv                           # live Asterisk console (calls, SIP, dialplan); "exit" to leave
sudo tail -f /var/log/asterisk/messages*      # Asterisk log file
```

Inside `asterisk -rvvv`, `pjsip set logger on` prints every SIP message (turn it off with `pjsip set logger off`).

---

## 15. Updating the app later

**On your Windows PC**, commit and push your changes:

```powershell
cd D:\WEBSITES\Spreadsheet
git add -A
git commit -m "Describe what changed"
git push
```

**On the server**, pull and rebuild:

```bash
cd /opt/spreadsheet
sudo -u spreadsheet git pull
sudo -u spreadsheet npm ci --omit=dev
sudo -u spreadsheet bash -c 'cd client && npm ci && npm run build'
sudo -u spreadsheet npm run db:setup          # applies any new migrations; safe to re-run
sudo systemctl restart spreadsheet
```

Your server's `.env` is kept (git ignores it). If the update changed anything about
calls, generate and re-run the deploy script (step 8).

### Nightly backups

```bash
sudo mkdir -p /var/backups/spreadsheet && sudo chown postgres /var/backups/spreadsheet
sudo tee /etc/cron.d/spreadsheet-backup > /dev/null << 'EOF'
# Database every night at 02:00, kept 14 days
0 2 * * * postgres pg_dump -Fc spreadsheet_db > /var/backups/spreadsheet/db-$(date +\%F).dump && find /var/backups/spreadsheet -name 'db-*.dump' -mtime +14 -delete
EOF
```

Also copy these off the server now and then:
- `/var/backups/spreadsheet/`: the database dumps.
- `/var/spool/asterisk/recording/softphone/`: the call recordings.

To restore a dump:

```bash
sudo -u postgres pg_restore -d spreadsheet_db --clean /var/backups/spreadsheet/db-YYYY-MM-DD.dump
```
