const { Client } = require('pg');
const pool = require('./pool');

const schema = `
  CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    username VARCHAR(50) UNIQUE NOT NULL,
    email VARCHAR(100) UNIQUE NOT NULL,
    password VARCHAR(255) NOT NULL,
    role VARCHAR(20) NOT NULL DEFAULT 'agent',
    created_at TIMESTAMP DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS spreadsheets (
    id SERIAL PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    description TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS sheets (
    id SERIAL PRIMARY KEY,
    spreadsheet_id INTEGER REFERENCES spreadsheets(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL DEFAULT 'Sheet1',
    position INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS cells (
    id SERIAL PRIMARY KEY,
    spreadsheet_id INTEGER REFERENCES spreadsheets(id) ON DELETE CASCADE,
    sheet_id INTEGER REFERENCES sheets(id) ON DELETE CASCADE,
    row_index INTEGER NOT NULL,
    col_index INTEGER NOT NULL,
    value TEXT,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TIMESTAMP DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS cell_comments (
    id SERIAL PRIMARY KEY,
    spreadsheet_id INTEGER REFERENCES spreadsheets(id) ON DELETE CASCADE,
    row_index INTEGER NOT NULL,
    col_index INTEGER NOT NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    comment TEXT NOT NULL,
    created_at TIMESTAMP DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS cell_styles (
    id SERIAL PRIMARY KEY,
    spreadsheet_id INTEGER REFERENCES spreadsheets(id) ON DELETE CASCADE,
    sheet_id INTEGER REFERENCES sheets(id) ON DELETE CASCADE,
    row_index INTEGER NOT NULL,
    col_index INTEGER NOT NULL,
    bold BOOLEAN DEFAULT false,
    italic BOOLEAN DEFAULT false,
    color TEXT,
    background TEXT,
    updated_at TIMESTAMP DEFAULT NOW(),
    UNIQUE (spreadsheet_id, sheet_id, row_index, col_index)
  );

  -- Dropdown options keyed by column header name (admin-configured).
  -- Any spreadsheet column whose header matches gets a strict dropdown.
  CREATE TABLE IF NOT EXISTS column_dropdowns (
    id SERIAL PRIMARY KEY,
    column_header VARCHAR(255) NOT NULL,
    option_value TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT NOW(),
    UNIQUE (column_header, option_value)
  );

  CREATE TABLE IF NOT EXISTS activity_log (
    id SERIAL PRIMARY KEY,
    spreadsheet_id INTEGER REFERENCES spreadsheets(id) ON DELETE CASCADE,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    action VARCHAR(50) NOT NULL,
    detail TEXT,
    created_at TIMESTAMP DEFAULT NOW()
  );

  -- Legacy: agents used SIP extensions with the removed Asterisk phone server.
  -- Kept so existing databases migrate cleanly; the app no longer uses it.
  ALTER TABLE users ADD COLUMN IF NOT EXISTS sip_extension VARCHAR(20) UNIQUE;

  -- Migration: email is optional (users are created with just a username)
  ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
  -- New accounts and admin password resets: the user picks their own password at next sign-in.
  ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false;
  -- Agents' passwords, encrypted (lib/crypto.js), so the System Administrator can show them.
  -- Filled whenever an agent's password is set; older accounts have none until then.
  ALTER TABLE users ADD COLUMN IF NOT EXISTS password_enc TEXT;
  -- The System Administrator: the first admin account, the highest in the system.
  -- Other admins can't change, demote or delete it. At most one.
  ALTER TABLE users ADD COLUMN IF NOT EXISTS is_system_admin BOOLEAN NOT NULL DEFAULT false;
  -- Privileges the System Administrator switched on/off for this user (lib/privileges.js).
  ALTER TABLE users ADD COLUMN IF NOT EXISTS privileges JSONB NOT NULL DEFAULT '{}'::jsonb;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_one_system_admin ON users ((true)) WHERE is_system_admin;
  UPDATE users SET is_system_admin = true
   WHERE id = (SELECT id FROM users WHERE role = 'admin' ORDER BY created_at, id LIMIT 1)
     AND NOT EXISTS (SELECT 1 FROM users WHERE is_system_admin);
  -- The System Administrator never has to change the password at sign-in.
  UPDATE users SET must_change_password = false WHERE is_system_admin AND must_change_password;

  -- Agent-centric access: two roles (admin, agent). Old editor/commenter/viewer
  -- accounts become agents; per-spreadsheet sharing is gone.
  ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
  UPDATE users SET role = 'agent' WHERE role NOT IN ('admin', 'agent');
  ALTER TABLE users ALTER COLUMN role SET DEFAULT 'agent';
  ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'agent'));
  ALTER TABLE users ADD COLUMN IF NOT EXISTS full_name VARCHAR(100);
  -- Legacy: SIP password for the removed browser phone.
  ALTER TABLE users ADD COLUMN IF NOT EXISTS sip_secret VARCHAR(64) DEFAULT replace(gen_random_uuid()::text, '-', '');
  UPDATE users SET sip_secret = replace(gen_random_uuid()::text, '-', '') WHERE sip_secret IS NULL;
  -- The agent's own CallGate Android phone (github.com/call-gate-app/android-app),
  -- set by the agent in the softphone; calls go out through it.
  ALTER TABLE users ADD COLUMN IF NOT EXISTS callgate_url VARCHAR(200);
  ALTER TABLE users ADD COLUMN IF NOT EXISTS callgate_user VARCHAR(100);
  ALTER TABLE users ADD COLUMN IF NOT EXISTS callgate_password VARCHAR(200);
  -- Secret in the URL the agent's phone posts call events to (routes/callgate-webhook.js).
  ALTER TABLE users ADD COLUMN IF NOT EXISTS callgate_hook_token VARCHAR(64) DEFAULT replace(gen_random_uuid()::text, '-', '');
  UPDATE users SET callgate_hook_token = replace(gen_random_uuid()::text, '-', '') WHERE callgate_hook_token IS NULL;
  -- The SMS login of the agent's Call Gateway phone (its SMS page: own port and
  -- password, so the call login can't send texts). Set in the softphone's SMS setup.
  ALTER TABLE users ADD COLUMN IF NOT EXISTS sms_url VARCHAR(200);
  ALTER TABLE users ADD COLUMN IF NOT EXISTS sms_user VARCHAR(100);
  ALTER TABLE users ADD COLUMN IF NOT EXISTS sms_password VARCHAR(200);
  DROP TABLE IF EXISTS spreadsheet_access;
  ALTER TABLE spreadsheets DROP COLUMN IF EXISTS is_public;

  -- Migration: mark the compiled "All User Uploads" spreadsheet (no-op on fresh installs)
  ALTER TABLE spreadsheets ADD COLUMN IF NOT EXISTS is_compiled BOOLEAN DEFAULT false;

  -- Trash: deleted spreadsheets keep their data until they are restored.
  ALTER TABLE spreadsheets ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP;
  CREATE INDEX IF NOT EXISTS idx_spreadsheets_deleted ON spreadsheets(deleted_at);

  -- Campaigns: every uploaded spreadsheet belongs to one. Dropdown options are
  -- universal (campaign_id NULL) or per campaign; a campaign's list for a column
  -- replaces the universal list for that column.
  CREATE TABLE IF NOT EXISTS campaigns (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100) UNIQUE NOT NULL,
    created_at TIMESTAMP DEFAULT NOW()
  );
  -- Nightly cleanup (server/retention.js) skips the spreadsheets and recordings of campaigns with this off.
  ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS auto_cleanup BOOLEAN NOT NULL DEFAULT true;
  -- RESTRICT: a campaign that spreadsheets still use can't be deleted.
  ALTER TABLE spreadsheets ADD COLUMN IF NOT EXISTS campaign_id INTEGER REFERENCES campaigns(id) ON DELETE RESTRICT;
  CREATE INDEX IF NOT EXISTS idx_spreadsheets_campaign ON spreadsheets(campaign_id);
  -- Compiled "All Uploads" sheets are retired (existing ones stay as normal sheets).
  DROP INDEX IF EXISTS idx_one_compiled_per_campaign;
  -- Which agents work each campaign: they see the admin's spreadsheets in it.
  CREATE TABLE IF NOT EXISTS campaign_agents (
    campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (campaign_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_campaign_agents_user ON campaign_agents(user_id);
  -- Only agents are assigned to campaigns; admins see every campaign.
  DELETE FROM campaign_agents ca USING users u WHERE u.id = ca.user_id AND u.role <> 'agent';
  -- SMS templates agents insert in the softphone's SMS tab; each belongs to one campaign.
  CREATE TABLE IF NOT EXISTS sms_templates (
    id SERIAL PRIMARY KEY,
    campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    body TEXT NOT NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_sms_templates_campaign ON sms_templates(campaign_id);
  -- One row per SMS blast, for Live Floor. sent/failed follow the phone's progress.
  CREATE TABLE IF NOT EXISTS sms_logs (
    id SERIAL PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    message TEXT NOT NULL,
    total INTEGER NOT NULL,
    sent INTEGER NOT NULL DEFAULT 0,
    failed INTEGER NOT NULL DEFAULT 0,
    skipped_dnc INTEGER NOT NULL DEFAULT 0,
    skipped_invalid INTEGER NOT NULL DEFAULT 0,
    stopped BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMP DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_sms_logs_created ON sms_logs(created_at);
  -- Where each blast came from (the sheet open in the softphone) and the SIM number it sent from.
  ALTER TABLE sms_logs ADD COLUMN IF NOT EXISTS campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL;
  ALTER TABLE sms_logs ADD COLUMN IF NOT EXISTS spreadsheet_id INTEGER REFERENCES spreadsheets(id) ON DELETE SET NULL;
  ALTER TABLE sms_logs ADD COLUMN IF NOT EXISTS sheet_id INTEGER REFERENCES sheets(id) ON DELETE SET NULL;
  ALTER TABLE sms_logs ADD COLUMN IF NOT EXISTS sim_number VARCHAR(20);
  -- The sending SIM's series when it was sent: good | bad | unknown (approved that day). Older rows: none.
  ALTER TABLE sms_logs ADD COLUMN IF NOT EXISTS series_kind VARCHAR(7);
  -- The agent's own SIM numbers (phones often can't read them), both optional.
  ALTER TABLE users ADD COLUMN IF NOT EXISTS sms_sim1 VARCHAR(20);
  ALTER TABLE users ADD COLUMN IF NOT EXISTS sms_sim2 VARCHAR(20);
  -- SIM series (first 4 digits, e.g. 0917) allowed to send SMS: good sends freely,
  -- bad needs an admin-approved request for that SIM for the day; unlisted can't send.
  CREATE TABLE IF NOT EXISTS sms_series (
    prefix VARCHAR(4) PRIMARY KEY,
    kind VARCHAR(4) NOT NULL CHECK (kind IN ('good', 'bad'))
  );
  CREATE TABLE IF NOT EXISTS sms_requests (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sim_number VARCHAR(20) NOT NULL,
    reason TEXT,
    status VARCHAR(10) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    day DATE NOT NULL DEFAULT CURRENT_DATE,
    decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    decided_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_sms_requests_day ON sms_requests(day, user_id);
  -- One request covers both SIMs of a phone: approving it approves both.
  ALTER TABLE sms_requests ADD COLUMN IF NOT EXISTS sim_number2 VARCHAR(20);
  -- revoked: an admin took back an approval; the agent can ask again.
  ALTER TABLE sms_requests DROP CONSTRAINT IF EXISTS sms_requests_status_check;
  ALTER TABLE sms_requests ADD CONSTRAINT sms_requests_status_check CHECK (status IN ('pending', 'approved', 'rejected', 'revoked'));
  -- An agent's SMS phones (several: each softphone tab picks one, so two phones can send at once).
  CREATE TABLE IF NOT EXISTS sms_devices (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    url VARCHAR(200) NOT NULL,
    username VARCHAR(100),
    password TEXT,
    sim1 VARCHAR(20),
    sim2 VARCHAR(20),
    created_at TIMESTAMP DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_sms_devices_user ON sms_devices(user_id);
  ALTER TABLE sms_logs ADD COLUMN IF NOT EXISTS device_id INTEGER REFERENCES sms_devices(id) ON DELETE SET NULL;
  -- Migration: the one SMS setup on users becomes the user's first phone (then cleared so it isn't copied again).
  INSERT INTO sms_devices (user_id, url, username, password, sim1, sim2)
    SELECT id, sms_url, sms_user, sms_password, sms_sim1, sms_sim2 FROM users WHERE sms_url IS NOT NULL;
  UPDATE users SET sms_url = NULL, sms_user = NULL, sms_password = NULL, sms_sim1 = NULL, sms_sim2 = NULL WHERE sms_url IS NOT NULL;
  ALTER TABLE column_dropdowns ADD COLUMN IF NOT EXISTS campaign_id INTEGER REFERENCES campaigns(id) ON DELETE CASCADE;
  ALTER TABLE column_dropdowns DROP CONSTRAINT IF EXISTS column_dropdowns_column_header_option_value_key;
  ALTER TABLE column_dropdowns DROP CONSTRAINT IF EXISTS column_dropdowns_scope_option_key;
  ALTER TABLE column_dropdowns ADD CONSTRAINT column_dropdowns_scope_option_key
    UNIQUE NULLS NOT DISTINCT (campaign_id, column_header, option_value);

  -- Migration: "done" highlight flag + user-picked color on cell styles (no-op on fresh installs)
  ALTER TABLE cell_styles ADD COLUMN IF NOT EXISTS highlighted BOOLEAN DEFAULT false;
  ALTER TABLE cell_styles ADD COLUMN IF NOT EXISTS highlight_color TEXT;

  -- Migration: add sheet_id to existing cells tables (no-op on fresh installs)
  ALTER TABLE cells ADD COLUMN IF NOT EXISTS sheet_id INTEGER REFERENCES sheets(id) ON DELETE CASCADE;
  ALTER TABLE cell_comments ADD COLUMN IF NOT EXISTS sheet_id INTEGER REFERENCES sheets(id) ON DELETE CASCADE;
  -- Formula stored alongside the computed value (the grid re-evaluates on load)
  ALTER TABLE cells ADD COLUMN IF NOT EXISTS formula TEXT;

  -- Replace the old uniqueness constraint with the sheet-aware one (idempotent)
  ALTER TABLE cells DROP CONSTRAINT IF EXISTS cells_spreadsheet_id_row_index_col_index_key;
  ALTER TABLE cells DROP CONSTRAINT IF EXISTS cells_spreadsheet_id_sheet_id_row_index_col_index_key;
  ALTER TABLE cells ADD CONSTRAINT cells_spreadsheet_id_sheet_id_row_index_col_index_key UNIQUE (spreadsheet_id, sheet_id, row_index, col_index);

  -- Ensure every spreadsheet has at least one sheet
  INSERT INTO sheets (spreadsheet_id, name, position)
  SELECT s.id, 'Sheet1', 0
  FROM spreadsheets s
  WHERE NOT EXISTS (SELECT 1 FROM sheets sh WHERE sh.spreadsheet_id = s.id);

  -- Backfill existing cells into the default sheet
  UPDATE cells c
  SET sheet_id = (SELECT id FROM sheets sh WHERE sh.spreadsheet_id = c.spreadsheet_id LIMIT 1)
  WHERE c.sheet_id IS NULL;

  CREATE INDEX IF NOT EXISTS idx_cells_sheet ON cells(sheet_id);

  -- Row order (lib/rowOrder.js): row_index in cells and friends is a permanent
  -- row id; a row's position on screen is its rank by ord. Inserting a row adds
  -- one entry here instead of renumbering every cell below it.
  CREATE TABLE IF NOT EXISTS sheet_rows (
    sheet_id INTEGER NOT NULL REFERENCES sheets(id) ON DELETE CASCADE,
    rid INTEGER NOT NULL,
    ord DOUBLE PRECISION NOT NULL,
    PRIMARY KEY (sheet_id, rid)
  );
  CREATE INDEX IF NOT EXISTS idx_sheet_rows_ord ON sheet_rows(sheet_id, ord);
  -- Existing sheets: their row numbers become row ids, in the same order (no cell is rewritten).
  INSERT INTO sheet_rows (sheet_id, rid, ord)
  SELECT s.id, g, g * 1024
  FROM sheets s
  CROSS JOIN LATERAL generate_series(0, GREATEST(
    (SELECT max(row_index) FROM cells c WHERE c.sheet_id = s.id),
    (SELECT max(row_index) FROM cell_styles cs WHERE cs.sheet_id = s.id),
    (SELECT max(row_index) FROM cell_comments cc WHERE cc.sheet_id = s.id))) g
  WHERE NOT EXISTS (SELECT 1 FROM sheet_rows r WHERE r.sheet_id = s.id);
  -- The unique (spreadsheet_id, sheet_id, row_index, col_index) index already
  -- serves these; the copies only slowed every cell write (imports most).
  DROP INDEX IF EXISTS idx_cells_spreadsheet;
  DROP INDEX IF EXISTS idx_cells_position;
  DROP INDEX IF EXISTS idx_cells_agent_lookup; -- was for per-agent row lookups (removed)
  CREATE INDEX IF NOT EXISTS idx_comments_spreadsheet ON cell_comments(spreadsheet_id);
  CREATE INDEX IF NOT EXISTS idx_styles_sheet ON cell_styles(spreadsheet_id, sheet_id);
  CREATE INDEX IF NOT EXISTS idx_dropdowns_header ON column_dropdowns(column_header);
  CREATE INDEX IF NOT EXISTS idx_activity_spreadsheet ON activity_log(spreadsheet_id);
  CREATE INDEX IF NOT EXISTS idx_sheets_spreadsheet ON sheets(spreadsheet_id);
  -- Tab colour and hidden tabs (right-click menu on a tab).
  ALTER TABLE sheets ADD COLUMN IF NOT EXISTS color VARCHAR(20);
  ALTER TABLE sheets ADD COLUMN IF NOT EXISTS hidden BOOLEAN NOT NULL DEFAULT false;

  -- Persisted column widths and row heights per spreadsheet + sheet
  CREATE TABLE IF NOT EXISTS spreadsheet_layouts (
    id SERIAL PRIMARY KEY,
    spreadsheet_id INTEGER REFERENCES spreadsheets(id) ON DELETE CASCADE,
    sheet_id INTEGER REFERENCES sheets(id) ON DELETE CASCADE,
    layout_type VARCHAR(20) NOT NULL CHECK (layout_type IN ('col_width', 'row_height')),
    index INTEGER NOT NULL,
    size INTEGER NOT NULL,
    updated_at TIMESTAMP DEFAULT NOW(),
    UNIQUE (spreadsheet_id, sheet_id, layout_type, index)
  );
  CREATE INDEX IF NOT EXISTS idx_layouts_sheet ON spreadsheet_layouts(spreadsheet_id, sheet_id);

  -- Formatting set on a whole column (column letter selected): applies to every
  -- row below the header, including rows added later. style: { bold, italic, color, background, extra }.
  CREATE TABLE IF NOT EXISTS column_styles (
    spreadsheet_id INTEGER REFERENCES spreadsheets(id) ON DELETE CASCADE,
    sheet_id INTEGER REFERENCES sheets(id) ON DELETE CASCADE,
    col_index INTEGER NOT NULL,
    style JSONB NOT NULL,
    PRIMARY KEY (spreadsheet_id, sheet_id, col_index)
  );

  -- ============================================
  -- Softphone: call logs & notes
  -- ============================================
  CREATE TABLE IF NOT EXISTS call_logs (
    id SERIAL PRIMARY KEY,
    spreadsheet_id INTEGER REFERENCES spreadsheets(id) ON DELETE CASCADE,
    sheet_id INTEGER REFERENCES sheets(id) ON DELETE CASCADE,
    row_index INTEGER NOT NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    direction VARCHAR(10) NOT NULL CHECK (direction IN ('outbound', 'inbound')),
    phone_number VARCHAR(50),
    call_state VARCHAR(30) NOT NULL DEFAULT 'completed' CHECK (call_state IN ('completed', 'no_answer', 'busy', 'failed', 'voicemail')),
    ring_duration INTEGER DEFAULT 0,
    talk_duration INTEGER DEFAULT 0,
    recording_url TEXT,
    notes TEXT,
    started_at TIMESTAMP NOT NULL,
    answered_at TIMESTAMP,
    ended_at TIMESTAMP NOT NULL,
    created_at TIMESTAMP DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_call_logs_spreadsheet ON call_logs(spreadsheet_id);
  CREATE INDEX IF NOT EXISTS idx_call_logs_sheet ON call_logs(sheet_id);
  CREATE INDEX IF NOT EXISTS idx_call_logs_row ON call_logs(spreadsheet_id, sheet_id, row_index);
  CREATE INDEX IF NOT EXISTS idx_call_logs_recording ON call_logs(recording_url) WHERE recording_url IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_call_logs_user_date ON call_logs(user_id, ended_at);

  -- Formatting beyond bold/italic/colors (font, size, underline, strikethrough,
  -- alignment, wrap, rotation, number format), as FortuneSheet cell attributes:
  -- { ff, fs, un, cl, ht, vt, tb, tr, ct, v }.
  ALTER TABLE cell_styles ADD COLUMN IF NOT EXISTS extra JSONB;

  -- Sheet-level layout: merged cells, borders, freeze panes, hidden rows and
  -- columns, conditional formatting. One JSON document per sheet.
  CREATE TABLE IF NOT EXISTS sheet_config (
    sheet_id INTEGER PRIMARY KEY REFERENCES sheets(id) ON DELETE CASCADE,
    spreadsheet_id INTEGER REFERENCES spreadsheets(id) ON DELETE CASCADE,
    config JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW()
  );

  -- Edit history of each cell ("Show edit history"): previous value, new value,
  -- who and when. Written by the cell save route; rows/columns inserted or
  -- deleted shift these like the cells themselves (lib/cells.js).
  CREATE TABLE IF NOT EXISTS cell_history (
    id BIGSERIAL PRIMARY KEY,
    spreadsheet_id INTEGER REFERENCES spreadsheets(id) ON DELETE CASCADE,
    sheet_id INTEGER REFERENCES sheets(id) ON DELETE CASCADE,
    row_index INTEGER NOT NULL,
    col_index INTEGER NOT NULL,
    old_value TEXT,
    new_value TEXT,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_cell_history_cell ON cell_history(sheet_id, row_index, col_index, created_at DESC);
  -- Set when an edit was refused and put back (e.g. a Dialing Time outside the
  -- allowed window): new_value is what was tried, old_value what was kept.
  ALTER TABLE cell_history ADD COLUMN IF NOT EXISTS note TEXT;
  -- How the edit was made (typed, paste, cut, fill, undo, softphone…): Admin → Activity.
  ALTER TABLE cell_history ADD COLUMN IF NOT EXISTS source TEXT;
  -- Admin Activity feed: newest first across all spreadsheets.
  CREATE INDEX IF NOT EXISTS idx_cell_history_created ON cell_history(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_activity_log_created ON activity_log(created_at DESC);
  -- Per-person / per-spreadsheet lookups by time: Activity filters, Live Floor, the SMS report and the softphone's today totals.
  CREATE INDEX IF NOT EXISTS idx_cell_history_user ON cell_history(user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_cell_history_spreadsheet ON cell_history(spreadsheet_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_activity_log_user ON activity_log(user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_activity_log_spreadsheet ON activity_log(spreadsheet_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_call_logs_created ON call_logs(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_call_logs_user_created ON call_logs(user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_call_logs_spreadsheet_created ON call_logs(spreadsheet_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_sms_logs_user_created ON sms_logs(user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_sms_logs_spreadsheet_created ON sms_logs(spreadsheet_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_sms_logs_campaign_created ON sms_logs(campaign_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_sms_logs_device ON sms_logs(user_id, device_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_sms_requests_user ON sms_requests(user_id, day, id DESC);
  -- Every call event and recording the phones post looks the agent up by this token.
  CREATE INDEX IF NOT EXISTS idx_users_callgate_hook_token ON users(callgate_hook_token);

  -- Call recordings uploaded by the agents' gateway phones (gateway-app/).
  -- Each is linked to its call log (call_logs.recording_url) by agent, number
  -- and time; whichever of the two arrives second makes the link.
  CREATE TABLE IF NOT EXISTS call_recordings (
    id SERIAL PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    phone_number VARCHAR(50),
    direction VARCHAR(10),
    started_at TIMESTAMPTZ,
    duration_sec INTEGER DEFAULT 0,
    file_name TEXT NOT NULL UNIQUE,
    call_log_id INTEGER REFERENCES call_logs(id) ON DELETE SET NULL,
    created_at TIMESTAMP DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_call_recordings_unlinked ON call_recordings(user_id, started_at) WHERE call_log_id IS NULL;
  CREATE INDEX IF NOT EXISTS idx_comments_sheet ON cell_comments(spreadsheet_id, sheet_id);

  CREATE TABLE IF NOT EXISTS scheduled_calls (
    id SERIAL PRIMARY KEY,
    spreadsheet_id INTEGER REFERENCES spreadsheets(id) ON DELETE CASCADE,
    sheet_id INTEGER REFERENCES sheets(id) ON DELETE CASCADE,
    row_index INTEGER,
    phone_number VARCHAR(50) NOT NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    sip_extension VARCHAR(20),
    call_at TIMESTAMP NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'in_progress', 'completed', 'no_answer', 'failed', 'cancelled')),
    notes TEXT,
    created_at TIMESTAMP DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_scheduled_calls_due ON scheduled_calls(status, call_at);
  CREATE INDEX IF NOT EXISTS idx_scheduled_calls_spreadsheet ON scheduled_calls(spreadsheet_id, sheet_id, row_index);

  -- Numbers agents must never dial. Added by an admin; checked before every
  -- CallGate dial so a stale lead list cannot bypass it.
  CREATE TABLE IF NOT EXISTS do_not_call (
    id SERIAL PRIMARY KEY,
    phone VARCHAR(20) UNIQUE NOT NULL,
    reason TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMP DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_do_not_call_phone ON do_not_call(phone);

  -- Long-lived refresh tokens (hashed). Access tokens are short-lived; the
  -- browser exchanges a refresh token for a new pair when it expires.
  CREATE TABLE IF NOT EXISTS refresh_tokens (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash VARCHAR(128) UNIQUE NOT NULL,
    expires_at TIMESTAMP NOT NULL,
    created_at TIMESTAMP DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens(user_id);
  -- The role and name a session signed in with; kept until the next sign-in.
  ALTER TABLE refresh_tokens ADD COLUMN IF NOT EXISTS profile JSONB;

  -- App settings (softphone column mapping), one JSON value per key.
  CREATE TABLE IF NOT EXISTS settings (
    key VARCHAR(50) PRIMARY KEY,
    value JSONB NOT NULL,
    updated_at TIMESTAMP DEFAULT NOW()
  );

  -- Agent distribution presets (Admin → Spreadsheets): a named group of agents,
  -- usable on any spreadsheet.
  CREATE TABLE IF NOT EXISTS agent_presets (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL UNIQUE,
    user_ids INTEGER[] NOT NULL DEFAULT '{}',
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW()
  );

  -- Starting column mapping for the softphone; admins edit it in Call Settings.
  -- Each list holds header fragments matched case-insensitively.
  INSERT INTO settings (key, value) VALUES ('call_columns', '{
    "phone": ["phone", "mobile", "cell", "number", "telephone"],
    "dialingTime": ["dialing time"],
    "talkStartTime": ["talk start time"],
    "endTime": ["end time"],
    "outcome": ["call result", "call status", "outcome"],
    "timeShortcut": ["dialing time", "ring time", "customer pickup time", "talk start time", "end time"]
  }') ON CONFLICT (key) DO NOTHING;
  -- Migration: agents see every row now; the Agent column setting is gone.
  UPDATE settings SET value = value - 'agent' WHERE key = 'call_columns' AND value ? 'agent';

  -- Migration: databases whose tables predate their spreadsheet link lack it, so
  -- deleting a spreadsheet forever left its tabs (and their rows, formatting,
  -- widths, call logs) behind. Remove those leftovers, then add the missing link
  -- so a delete cascades to everything under the spreadsheet.
  DELETE FROM sheets WHERE spreadsheet_id IS NULL;
  DO $$
  DECLARE t text;
  BEGIN
    FOREACH t IN ARRAY ARRAY['sheets', 'cell_styles', 'spreadsheet_layouts', 'call_logs', 'scheduled_calls'] LOOP
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = t::regclass AND contype = 'f' AND confrelid = 'spreadsheets'::regclass) THEN
        EXECUTE format('DELETE FROM %I x WHERE x.spreadsheet_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM spreadsheets p WHERE p.id = x.spreadsheet_id)', t);
        EXECUTE format('ALTER TABLE %I ADD FOREIGN KEY (spreadsheet_id) REFERENCES spreadsheets(id) ON DELETE CASCADE', t);
      END IF;
    END LOOP;
  END $$;
`;

// Creates DB_NAME if it doesn't exist, connecting to the built-in "postgres"
// database with the same login (which must be allowed to create databases).
async function ensureDatabase() {
  const name = process.env.DB_NAME;
  if (!name) throw new Error('DB_NAME is not set in .env.');
  const client = new Client({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: 'postgres',
  });
  await client.connect();
  try {
    const { rows } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (rows.length) return;
    await client.query(`CREATE DATABASE ${client.escapeIdentifier(name)}`);
    console.log(`Created database "${name}".`);
  } finally {
    await client.end();
  }
}

async function setup() {
  try {
    await ensureDatabase();
    console.log('Setting up database schema...');
    await pool.query(schema);
    console.log('Database schema created successfully!');
  } catch (err) {
    console.error('Error setting up database:', err.message);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  setup();
}

module.exports = { setup, schema };
