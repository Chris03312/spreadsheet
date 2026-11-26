import React, { useCallback, useEffect, useState } from 'react';
import { ExternalLink, FolderOpen, Loader2, RefreshCw } from 'lucide-react';
import { cellRef } from '../../lib/format';

const TYPES = [['', 'All'], ['edit', 'Edits'], ['reverted', 'Reverted'], ['sheet', 'Sheet changes']];
// activity_log actions → tag text.
const EVENT_TAGS = {
  insert: 'Rows/cols', delete: 'Rows/cols', restore: 'Restore', add_sheet: 'Tab', rename_sheet: 'Tab', delete_sheet: 'Tab',
  format: 'Format', highlight: 'Format', comment: 'Comment', comment_deleted: 'Comment', create: 'Created', duplicate: 'Created',
};
// One save of many cells (a paste, a fill) becomes one line: neighbouring
// edits by the same person, in the same tab, saved at the same moment.
function groupEdits(rows) {
  const out = [];
  for (const r of rows) {
    const prev = out[out.length - 1];
    const same = prev && r.kind === 'cell' && !r.note && prev.kind === 'cell' && !prev.note
      && prev.username === r.username && prev.spreadsheet_id === r.spreadsheet_id && prev.tab === r.tab
      && prev.created_at === r.created_at;
    if (same) {
      if (!prev.cells) out[out.length - 1] = { ...prev, cells: [prev] };
      out[out.length - 1].cells.push(r);
    } else {
      out.push(r);
    }
  }
  return out;
}

// "M3–M100": top-left to bottom-right of the cells in a group.
const rangeOf = (cells) => {
  const rows = cells.map((c) => c.row_index);
  const cols = cells.map((c) => c.col_index);
  return `${cellRef(Math.min(...rows), Math.min(...cols))}–${cellRef(Math.max(...rows), Math.max(...cols))}`;
};

const shown = (v) => (v === null || v === undefined || v === '' ? '(blank)' : String(v).slice(0, 60));

// Every saved cell change across all spreadsheets, newest first, with
// filters. Refreshes itself when a live edit arrives (entries = socket feed).
export default function ActivityTab({ entries, spreadsheets, users, headers, onOpen }) {
  const [userId, setUserId] = useState('');
  const [spreadsheetId, setSpreadsheetId] = useState('');
  const [type, setType] = useState('');
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async (before) => {
    setLoading(true);
    setError('');
    const q = new URLSearchParams();
    if (userId) q.set('user_id', userId);
    if (spreadsheetId) q.set('spreadsheet_id', spreadsheetId);
    if (type) q.set('type', type);
    if (before) q.set('before', before);
    try {
      const res = await fetch(`/api/reports/activity?${q}`, { headers });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load activity.');
      setRows((prev) => (before ? [...prev, ...data] : data));
      setMore(data.length === 100);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [headers, userId, spreadsheetId, type]);

  useEffect(() => { load(); }, [load]);
  // A live edit came in: pull the newest page again (debounced).
  const newest = entries[0] && entries[0].id;
  useEffect(() => {
    if (!newest) return undefined;
    const t = setTimeout(() => load(), 1500);
    return () => clearTimeout(t);
  }, [newest, load]);

  return (
    <div className="admin-tab-body">
      <div className="admin-page-head">
        <div>
          <h2>Activity</h2>
          <p className="page-subtitle">Cell edits, refused Dialing Times, row/column and tab changes, restores, formatting and comments, newest first. Agents never see this page.</p>
        </div>
        <button className="btn btn-sm btn-secondary" onClick={() => load()} disabled={loading}>
          <RefreshCw size={13} className={loading ? 'spin' : ''} /> Refresh
        </button>
      </div>

      <div className="admin-filters">
        <select value={userId} onChange={(e) => setUserId(e.target.value)} aria-label="Person">
          <option value="">Everyone</option>
          {users.map((u) => <option key={u.id} value={u.id}>{u.full_name || u.username}</option>)}
        </select>
        <select value={spreadsheetId} onChange={(e) => setSpreadsheetId(e.target.value)} aria-label="Spreadsheet">
          <option value="">All spreadsheets</option>
          {spreadsheets.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <div className="segmented" role="group" aria-label="Type">
          {TYPES.map(([v, l]) => (
            <button key={v} className={type === v ? 'active' : ''} aria-pressed={type === v} onClick={() => setType(v)}>{l}</button>
          ))}
        </div>
      </div>

      {error && <div className="error-msg">{error}</div>}
      {!loading && rows.length === 0 ? (
        <div className="admin-empty-state">
          <FolderOpen size={36} strokeWidth={1.2} />
          <p>Nothing here yet.</p>
        </div>
      ) : (
        <ol className="activity-feed">
          {groupEdits(rows).map((h) => (
            <li key={`${h.kind}-${h.id}`} className={h.note ? 'reverted' : ''}>
              <span className="activity-feed-time">
                {new Date(h.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })}
              </span>
              <span className={`activity-tag${h.note ? ' reverted' : h.kind === 'event' ? ' event' : ''}`}>
                {h.kind === 'event' ? EVENT_TAGS[h.action] || 'Sheet' : h.note ? 'Reverted' : 'Edit'}
              </span>
              <span className="activity-feed-text">
                <strong>{h.full_name || h.username || 'Unknown'}</strong>{' '}
                {h.kind === 'event'
                  ? <>{h.detail || h.action.replace(/_/g, ' ')}</>
                  : h.note
                    ? <>tried <b>{shown(h.new_value)}</b> in {cellRef(h.row_index, h.col_index)}, kept {shown(h.old_value)}</>
                    : h.cells
                      ? (
                        <details className="activity-group">
                          <summary>changed {h.cells.length} cells ({rangeOf(h.cells)})</summary>
                          <ul>
                            {h.cells.map((c) => (
                              <li key={c.id}>{cellRef(c.row_index, c.col_index)}: {shown(c.old_value)} → <b>{shown(c.new_value)}</b></li>
                            ))}
                          </ul>
                        </details>
                      )
                      : <>changed {cellRef(h.row_index, h.col_index)}: {shown(h.old_value)} → <b>{shown(h.new_value)}</b></>}
                <span className="muted"> · {h.spreadsheet}{h.tab ? ` › ${h.tab}` : ''}</span>
              </span>
              <button className="btn btn-sm btn-secondary" onClick={(e) => onOpen(h.spreadsheet_id, e)} onAuxClick={(e) => { if (e.button === 1) onOpen(h.spreadsheet_id, e); }} title="Open this spreadsheet (Ctrl+click: new tab)">
                Open <ExternalLink size={12} />
              </button>
            </li>
          ))}
        </ol>
      )}
      {loading && <div className="goip-status-loading"><Loader2 size={16} className="spin" /> Loading…</div>}
      {more && !loading && (
        <button className="btn btn-secondary" onClick={() => load(rows[rows.length - 1].created_at)}>Show older</button>
      )}
    </div>
  );
}
