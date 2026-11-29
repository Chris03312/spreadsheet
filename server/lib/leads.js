// The calling queue of a sheet, built on the server so the browser never has
// to hold every row (big tabs are 100k+ rows). Only the columns the queue uses
// are read: phone, name, outcome and assignee, picked by their header text the
// same way the sheet screen always did (Admin → Call Settings, with fallbacks).

// Column names are compared without regard to capitals or spacing.
const headerKey = (v) => String(v ?? '').replace(/[\s ]+/g, ' ').trim().toLowerCase();

const FALLBACK = {
  phone: ['phone', 'mobile', 'cell', 'number'],
  outcome: ['call result', 'call status', 'outcome'],
};
const NAME = ['name', 'lead', 'customer', 'contact'];
const ASSIGNEE = ['agent', 'assigned', 'assignee', 'owner', 'rep'];

/**
 * Which columns play which role, from the header row.
 * @param {Object<number,string>} headers col -> header text (row 0)
 * @param {Object} callColumns the call_columns setting ({ phone: [...], outcome: [...] })
 * @returns {{ phone:number[], outcome:number[], name:number[], assignee:number[] }}
 */
function leadColumns(headers, callColumns = {}) {
  const entries = Object.entries(headers).map(([col, text]) => [Number(col), headerKey(text)]);
  const match = (fragments) => entries
    .filter(([, h]) => h && fragments.some((f) => f && h.includes(f)))
    .map(([col]) => col)
    .sort((a, b) => a - b);
  const listOr = (field) => (Array.isArray(callColumns[field]) && callColumns[field].length ? callColumns[field] : FALLBACK[field]);
  return {
    phone: match(listOr('phone')),
    outcome: match(listOr('outcome')),
    name: match(NAME),
    assignee: match(ASSIGNEE),
  };
}

/**
 * Leads from the role columns' cells. `cells` are { row_index, col_index, value }
 * for rows >= 1, in row order. Column 0 is the name fallback, as before.
 * Returns [{ row, phone, name, outcome, owner }]; rows with none of these are skipped.
 */
function buildLeads(cells, columns) {
  const leads = [];
  const pick = (values, cols) => {
    for (const c of cols) {
      const v = String(values.get(c) ?? '').trim();
      if (v) return v;
    }
    return '';
  };
  const flush = (row, values) => {
    if (row === null) return;
    const lead = {
      row,
      phone: pick(values, columns.phone),
      name: pick(values, columns.name) || String(values.get(0) ?? '').trim(),
      outcome: pick(values, columns.outcome),
      owner: pick(values, columns.assignee).toLowerCase(),
    };
    if (lead.phone || lead.name || lead.outcome || lead.owner) leads.push(lead);
  };
  let row = null;
  let values = new Map();
  for (const c of cells) {
    if (c.row_index !== row) {
      flush(row, values);
      row = c.row_index;
      values = new Map();
    }
    values.set(c.col_index, c.value);
  }
  flush(row, values);
  return leads;
}

/** The row belongs to the signed-in agent (full name or username in the assignee column). */
function isMine(owner, user) {
  if (!owner) return false;
  return [user && user.full_name, user && user.username]
    .map((n) => String(n || '').trim().toLowerCase())
    .filter(Boolean)
    .some((n) => owner.includes(n));
}

// Columns the softphone fills: the mapped call columns (times, rounds, outcome)
// and the end-of-call form's columns, matched to `headers` the way the
// softphone does. Agents without Edit cells may change only these.
const SOFTPHONE_FIELDS = ['dialingTime', 'ringTime', 'pickupTime', 'talkStartTime', 'endTime', 'dialingRounds', 'outcome', 'timeShortcut'];
function softphoneColumns(headers, callColumns = {}) {
  const cols = new Set();
  const entries = Object.entries(headers).map(([col, text]) => [Number(col), headerKey(text)]).filter(([, h]) => h);
  const fragments = SOFTPHONE_FIELDS.flatMap((f) => (Array.isArray(callColumns[f]) ? callColumns[f] : [])).filter(Boolean);
  entries.forEach(([col, h]) => { if (fragments.some((f) => h.includes(f))) cols.add(col); });
  (Array.isArray(callColumns.wrapUp) ? callColumns.wrapUp : []).forEach((name) => {
    const key = headerKey(name);
    if (!key) return;
    const hit = entries.find(([, h]) => h === key) || entries.find(([, h]) => h.includes(key) || key.includes(h));
    if (hit) cols.add(hit[0]);
  });
  return cols;
}

module.exports = { headerKey, leadColumns, buildLeads, isMine, softphoneColumns };
