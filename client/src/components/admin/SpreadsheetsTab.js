import React, { useState } from 'react';
import { usePaged } from './Pager';
import { ExternalLink } from 'lucide-react';

// Every spreadsheet with who's editing it right now.
export default function SpreadsheetsTab({ spreadsheets, campaigns, onChangeCampaign, activeEditors, lastActivity, onOpen }) {
  // Bulk edit: tick spreadsheets, pick a campaign, move them all.
  const [picked, setPicked] = useState(() => new Set());
  const { pageItems, pager } = usePaged(spreadsheets);
  const [target, setTarget] = useState('');
  const [moving, setMoving] = useState(false);
  const movable = spreadsheets.filter((s) => !s.is_compiled); // compiled sheets stay in their campaign
  const togglePick = (id) => setPicked((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const allPicked = movable.length > 0 && movable.every((s) => picked.has(s.id));
  const moveAll = async () => {
    setMoving(true);
    // shortcut: one request per spreadsheet (fine for tens); add a bulk route if admins move hundreds at once.
    for (const s of movable.filter((x) => picked.has(x.id))) await onChangeCampaign(s, target);
    setMoving(false);
    setPicked(new Set());
  };

  return (
    <div className="admin-tab-body">
      <section className="admin-section">
        <div className="admin-section-header">
          <h2>Spreadsheets <span className="admin-count">{spreadsheets.length}</span></h2>
        </div>
        <p className="page-subtitle">Every spreadsheet and who is in it now. Tick several to move them to a campaign at once.</p>
        {picked.size > 0 && (
          <div className="bulk-bar" role="region" aria-label="Bulk edit">
            <strong>{picked.size} selected</strong>
            <label>
              Move to
              <select value={target} onChange={(e) => setTarget(e.target.value)} aria-label="Campaign to move the selected spreadsheets to">
                <option value="">No campaign</option>
                {campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
            <button className="btn btn-sm btn-primary" onClick={moveAll} disabled={moving}>{moving ? 'Moving…' : 'Apply'}</button>
            <button className="btn btn-sm btn-secondary" onClick={() => setPicked(new Set())} disabled={moving}>Clear</button>
          </div>
        )}

        {spreadsheets.length === 0 ? (
          <p className="admin-empty">No spreadsheets yet.</p>
        ) : (
          <div className="admin-table-wrap">
            <table>
              <thead>
                <tr><th><input type="checkbox" checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(movable.map((s) => s.id)))} aria-label="Select all spreadsheets" /></th><th>Name</th><th>Campaign</th><th>Created by</th><th>Last updated</th><th>Status</th><th>Actions</th></tr>
              </thead>
              <tbody>
                {pageItems.map((s) => {
                  const editors = activeEditors(s.id);
                  const last = lastActivity(s.id);
                  return (
                    <tr key={s.id}>
                      <td>{!s.is_compiled && <input type="checkbox" checked={picked.has(s.id)} onChange={() => togglePick(s.id)} aria-label={`Select ${s.name}`} />}</td>
                      <td>
                        <strong>{s.name}</strong>
                        {s.is_compiled && <span className="compiled-badge">compiled</span>}
                      </td>
                      <td>
                        {s.is_compiled ? (
                          // A compiled sheet belongs to its campaign for good.
                          <span className="admin-cell-muted">{s.campaign_name || '—'}</span>
                        ) : (
                          <select
                            value={s.campaign_id || ''}
                            onChange={(e) => onChangeCampaign(s, e.target.value)}
                            aria-label={`Campaign for ${s.name}`}
                          >
                            <option value="">No campaign</option>
                            {campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                          </select>
                        )}
                      </td>
                      <td>{s.creator_name || '—'}</td>
                      <td className="admin-cell-muted">{new Date(s.updated_at).toLocaleString()}</td>
                      <td>
                        {editors.length > 0 ? (
                          <span className="admin-live-badge"><span className="online-dot" />{editors.join(', ')}</span>
                        ) : last ? (
                          <span className="admin-cell-muted">
                            {last.user} edited {last.cellRef || 'cells'} · {new Date(last.timestamp).toLocaleTimeString()}
                          </span>
                        ) : (
                          <span className="admin-cell-muted">Idle</span>
                        )}
                      </td>
                      <td>
                        <button className="btn btn-sm btn-primary" onClick={(e) => onOpen(s.id, e)} onAuxClick={(e) => { if (e.button === 1) onOpen(s.id, e); }} title="Open spreadsheet (Ctrl+click: new tab)">
                          <ExternalLink size={13} /> Open
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {pager}
          </div>
        )}
      </section>
    </div>
  );
}
