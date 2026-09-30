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

  -- Migration: each agent's phone extension, assigned by the admin (one user per extension)
  ALTER TABLE users ADD COLUMN IF NOT EXISTS sip_extension VARCHAR(20) UNIQUE;

  -- Migration: email is optional (users are created with just a username)
  ALTER TABLE users ALTER COLUMN email DROP NOT NULL;

  -- Agent-centric access: two roles (admin, agent). Old editor/commenter/viewer
  -- accounts become agents; per-spreadsheet sharing is gone.
  ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
  UPDATE users SET role = 'agent' WHERE role NOT IN ('admin', 'agent');
  ALTER TABLE users ALTER COLUMN role SET DEFAULT 'agent';
  ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'agent'));
  -- Full name is what the "Agent" column of a spreadsheet is matched against.
  ALTER TABLE users ADD COLUMN IF NOT EXISTS full_name VARCHAR(100);
  -- Migration: SIP password for the agent's browser phone (written into Asterisk's
  -- pjsip config by the deploy script; handed only to the agent it belongs to)
  ALTER TABLE users ADD COLUMN IF NOT EXISTS sip_secret VARCHAR(64) DEFAULT replace(gen_random_uuid()::text, '-', '');
  UPDATE users SET sip_secret = replace(gen_random_uuid()::text, '-', '') WHERE sip_secret IS NULL;
  DROP TABLE IF EXISTS spreadsheet_access;
  ALTER TABLE spreadsheets DROP COLUMN IF EXISTS is_public;

  -- Migration: mark the compiled "All User Uploads" spreadsheet (no-op on fresh installs)
  ALTER TABLE spreadsheets ADD COLUMN IF NOT EXISTS is_compiled BOOLEAN DEFAULT false;

  -- Campaigns: every uploaded spreadsheet belongs to one. Dropdown options are
  -- universal (campaign_id NULL) or per campaign; a campaign's list for a column
  -- replaces the universal list for that column.
  CREATE TABLE IF NOT EXISTS campaigns (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100) UNIQUE NOT NULL,
    created_at TIMESTAMP DEFAULT NOW()
  );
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

  CREATE INDEX IF NOT EXISTS idx_cells_spreadsheet ON cells(spreadsheet_id);
  CREATE INDEX IF NOT EXISTS idx_cells_sheet ON cells(sheet_id);
  CREATE INDEX IF NOT EXISTS idx_cells_position ON cells(spreadsheet_id, sheet_id, row_index, col_index);
  -- "Which rows are agent X's?" lookups on the Agent column.
  CREATE INDEX IF NOT EXISTS idx_cells_agent_lookup ON cells(sheet_id, col_index, lower(trim(value)));
  CREATE INDEX IF NOT EXISTS idx_comments_spreadsheet ON cell_comments(spreadsheet_id);
  CREATE INDEX IF NOT EXISTS idx_styles_sheet ON cell_styles(spreadsheet_id, sheet_id);
  CREATE INDEX IF NOT EXISTS idx_dropdowns_header ON column_dropdowns(column_header);
  CREATE INDEX IF NOT EXISTS idx_activity_spreadsheet ON activity_log(spreadsheet_id);
  CREATE INDEX IF NOT EXISTS idx_sheets_spreadsheet ON sheets(spreadsheet_id);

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

  -- App settings (Asterisk/GOIP config, softphone column mapping), one JSON value per key.
  CREATE TABLE IF NOT EXISTS settings (
    key VARCHAR(50) PRIMARY KEY,
    value JSONB NOT NULL,
    updated_at TIMESTAMP DEFAULT NOW()
  );

  -- Starting column mapping for the softphone; admins edit it in Call Settings.
  -- Each list holds header fragments matched case-insensitively.
  INSERT INTO settings (key, value) VALUES ('call_columns', '{
    "phone": ["phone", "mobile", "cell", "number", "telephone"],
    "dialingTime": ["dialing time"],
    "talkStartTime": ["talk start time"],
    "endTime": ["end time"],
    "outcome": ["call result", "call status", "outcome"],
    "timeShortcut": ["dialing time", "ring time", "customer pickup time", "talk start time", "end time"],
    "agent": ["agent", "agent name"]
  }') ON CONFLICT (key) DO NOTHING;
  -- Agent column headers (exact match): agents only see rows with their full name there.
  UPDATE settings SET value = value || '{"agent": ["agent", "agent name"]}'
  WHERE key = 'call_columns' AND NOT value ? 'agent';
`;

// One-time move of the old file/.env Asterisk config into the settings table.
async function importLegacyAsteriskConfig() {
  const exists = await pool.query("SELECT 1 FROM settings WHERE key = 'asterisk'");
  if (exists.rows.length) return;
  const file = require('path').join(__dirname, '..', 'asterisk-config.json');
  let saved = {};
  try {
    saved = JSON.parse(require('fs').readFileSync(file, 'utf8'));
    console.log('Imported server/asterisk-config.json into the database — you can delete that file now.');
  } catch (err) {
    // no legacy file
  }
  const env = process.env;
  const connection = {
    ariUrl: env.ARI_URL || '',
    ariUser: env.ARI_USER || '',
    ariPassword: env.ARI_PASSWORD || '',
    ariContext: env.ARI_CONTEXT || 'softphone-app',
    ...(saved.connection || {}),
  };
  delete connection.ariExtension;
  if (!connection.ariUrl && !saved.agents && !saved.goips) return; // nothing to import
  const config = {
    connection,
    goips: saved.goips || (saved.goip ? [saved.goip] : []),
    updatedAt: new Date().toISOString(),
  };
  await pool.query('INSERT INTO settings (key, value) VALUES ($1, $2)', ['asterisk', JSON.stringify(config)]);
}

async function setup() {
  try {
    console.log('Setting up database schema...');
    await pool.query(schema);
    await importLegacyAsteriskConfig();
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
