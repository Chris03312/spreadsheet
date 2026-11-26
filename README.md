# Call-Center Spreadsheets

A real-time collaborative spreadsheet app for call-center campaigns, with a softphone
that dials through each agent's own CallGate phone built in. Admins upload lead lists into
campaigns; agents work only the rows assigned to them.

## How access works

- **Two roles: admin and agent.**
- **Campaigns:** an admin creates a campaign, uploads its spreadsheets, and assigns agents
  to it (Admin → Campaigns). Agents see the admin's spreadsheets in their campaigns.
- **Agents see every row** of the spreadsheets in their campaigns.
- **Agents can edit cells**, format them and comment on them. They can't change the header
  row, insert/delete rows or columns, or manage tabs.
- **Own files:** anyone can create or upload a file of their own. An agent's own files are
  private to them — admins see every agent's files (Dashboard → Agent files).
- Admins can do everything, everywhere.

## Features

- **Real-time collaboration** — live cell updates and cursors, filtered so agents never
  receive other agents' rows
- **Google-Sheets-style grid** (Glide Data Grid; rows load as you scroll, so 100k+ row tabs stay fast) with tabs, formatting, highlights, comments, dropdown columns, and undo/redo
- **Upload .xlsx/.xls/.csv** — each worksheet becomes a tab; **export** any sheet to .xlsx
- **Dropdown columns** — universal or per campaign (a campaign's list replaces the universal one)
- **Softphone** — dial from a row through a CallGate phone, auto-fill dialing/talk/end times
  and call outcome, and a call log for every call
- **Calling queue** — Uncalled / Callbacks / All filters, search, progress, and auto-advance to the
  next lead once the configured outcome column is filled
- **Callbacks** — schedule, list, cancel, and dial follow-ups from the spreadsheet
- **Do Not Call list** — admin-managed numbers the server refuses to dial
- **Live Floor** — admin view of who is on a call right now plus today's per-agent totals
- **Agent and campaign reports** (CSV export), **Find** (`Ctrl+F`), incoming-call notifications
- **Activity log**, **duplicate**, multi-account sessions with rotating refresh tokens

## How to Run

**Production (Ubuntu server, HTTPS):** follow [docs/LINUX-SETUP.md](docs/LINUX-SETUP.md).
Using the softphone: [SETUP.md](SETUP.md).
In production the Node server serves the built client and HTTPS itself (`SSL_CERT` / `SSL_KEY` in `.env`).
The steps below run the app on a development PC with the React dev server.

### Prerequisites
- Node.js 18+
- PostgreSQL 14+

### 1. Create the database

Optional: `npm run db:setup` (step 4) creates `DB_NAME` if it doesn't exist, when
`DB_USER` may create databases (the `postgres` user can). To create it by hand:

```bash
psql -U postgres -c "CREATE DATABASE spreadsheet_db;"
```

### 2. Configure the environment

Create a `.env` file in the project root (edit with your PostgreSQL credentials):

```
DB_HOST=localhost
DB_PORT=5432
DB_NAME=spreadsheet_db
DB_USER=postgres
DB_PASSWORD=your-password
JWT_SECRET=your-secret-key
```

Optional variables:
- `PORT` — backend port (default `5000`)
- `CLIENT_URL` — CORS origin / WebSocket origin (default `http://localhost:3000`)
- `REACT_APP_WS_URL` — WebSocket URL used by the client (default `http://localhost:5000`)
- `CALLGATE_WEBHOOK_URL` — public HTTPS base URL phones post call events to (required for
  ringing/answered/ended detection; without it the softphone assumes a call is answered when dialed)
- `ALERT_WEBHOOK_URL` — Slack-compatible webhook that receives database health alerts

### 3. Install dependencies

```bash
npm install
cd client && npm install && cd ..
```

### 4. Create the database tables

```bash
npm run db:setup
```


### 5. Start the app

Development (React dev server + backend):

```bash
npm run dev
```

Production-style (build the client once, then let the Node server serve it):

```bash
npm run serve
```

The app is then at http://localhost:5000.

This starts both the backend and the frontend with the correct ports pinned by the scripts:
- Backend: http://localhost:5000
- Frontend: http://localhost:3000

To run them separately:
```bash
npm run server   # backend only (port 5000)
npm run client   # frontend only (port 3000)
```

The scripts set `PORT=5000` / `PORT=3000` explicitly (via `cross-env`), so a `PORT` variable exported in your shell won't make the frontend collide with the backend.

### 6. Create the first admin

Create the first admin (or promote an existing account):

```bash
npm run db:create-admin -- <username> <password>
npm run db:create-admin -- <existing-username>
```

Everything else — users, spreadsheet access, dropdowns, CallGate settings, the softphone's column mapping and agent reports — is managed in the Admin Panel and stored in the database. `.env` only holds what's needed to reach the database (DB_*), `JWT_SECRET`, `PORT` and `CLIENT_URL`.

## Using the Admin Panel

Open **Admin Panel** from the Dashboard (admin users only):

1. **Users** — create agents and admins (username, **full name**, password); edit role and
   full name on each card.
2. **Campaigns** — create campaigns and tick which agents work each one.
3. **Spreadsheets** — every spreadsheet, who's editing it live, and its campaign.
4. **Dropdowns** — dropdown options, universal or per campaign.
5. **Call Settings** — softphone column mapping and the Do Not Call list.
6. **Reports** — per-agent answer rate, average talk time, calls per hour, campaign breakdown, CSV export.
7. **Live Floor** — agents currently dialing or on a call, refreshed every 10 seconds.
8. **Activity** — live feed of edits.

## Project Structure

```
Spreadsheet/
├── .env
├── package.json
├── server/
│   ├── index.js          # Express + Socket.io server
│   ├── db/
│   │   ├── pool.js       # PostgreSQL connection
│   │   └── setup.js      # Schema creation
│   ├── middleware/
│   │   └── auth.js       # JWT auth + role middleware
│   └── routes/
│       ├── auth.js        # Login/register/user management
│       └── spreadsheets.js # Spreadsheet CRUD + access control
└── client/
    ├── package.json
    ├── public/index.html
    └── src/
        ├── App.js
        ├── App.css
        ├── AuthContext.js
        └── pages/
            ├── Login.js
            ├── Register.js
            ├── Dashboard.js
            ├── SpreadsheetView.js
            └── AdminPanel.js
```

## API Endpoints

### Auth
- `POST /api/auth/register` - Register new user
- `POST /api/auth/login` - Login
- `POST /api/auth/refresh` - Exchange a rotating refresh token for a new token pair
- `POST /api/auth/logout` - Revoke a refresh token
- `GET /api/auth/me` - Get current user
- `GET /api/auth/users` - List all users (admin)
- `POST /api/auth/admin/create-user` - Create user (admin)
- `PUT /api/auth/users/:id/role` - Update user role (admin)
- `DELETE /api/auth/users/:id` - Delete user (admin)

### Spreadsheets
- `GET /api/spreadsheets` - List accessible spreadsheets
- `POST /api/spreadsheets` - Create spreadsheet
- `GET /api/spreadsheets/:id` - Get spreadsheet
- `PUT /api/spreadsheets/:id` - Update spreadsheet
- `DELETE /api/spreadsheets/:id` - Delete spreadsheet
- `GET /api/spreadsheets/:id/sheets` - List sheets (tabs)
- `POST /api/spreadsheets/:id/sheets` - Add a sheet
- `PUT /api/spreadsheets/:id/sheets/:sheetId` - Rename a sheet
- `DELETE /api/spreadsheets/:id/sheets/:sheetId` - Delete a sheet
- `GET /api/spreadsheets/:id/sheets/:sheetId/cells` - Load a sheet's cells
- `PUT /api/spreadsheets/:id/sheets/:sheetId/cells` - Batch update a sheet's cells
- `GET /api/spreadsheets/:id/cells` - Load cells (default sheet, legacy)
- `PUT /api/spreadsheets/:id/cells` - Batch update cells (default sheet, legacy)
- `POST /api/spreadsheets/:id/access` - Grant access
- `GET /api/spreadsheets/:id/access` - List access
- `DELETE /api/spreadsheets/:id/access/:userId` - Revoke access

### Admin (all require admin role)
- `GET /api/dnc` / `POST /api/dnc` / `DELETE /api/dnc/:id` - Do Not Call list
- `GET /api/reports/agents` / `GET /api/reports/campaigns` / `GET /api/reports/live` - Reports
- `GET /api/spreadsheets/admin/all` - List all spreadsheets
- `POST /api/spreadsheets/admin/assign` - Assign spreadsheet to user
- `DELETE /api/spreadsheets/admin/unassign` - Unassign spreadsheet from user
- `GET /api/spreadsheets/admin/user-assignments/:userId` - List a user's assignments

### WebSocket Events
- `join-spreadsheet` - Join a spreadsheet room
- `cell-update` / `cells-batch-update` - Real-time cell edits
- `cursor-move` - Cursor position broadcast
- `users-update` - Online users list
