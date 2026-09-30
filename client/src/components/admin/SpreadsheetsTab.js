import React from 'react';
import { ExternalLink } from 'lucide-react';

// Every spreadsheet with who's editing it right now.
export default function SpreadsheetsTab({ spreadsheets, campaigns, onChangeCampaign, activeEditors, lastActivity, onOpen }) {
  return (
    <div className="admin-tab-body">
      <section className="admin-section">
        <div className="admin-section-header">
          <h2>All Spreadsheets <span className="admin-count">{spreadsheets.length}</span></h2>
        </div>
        <p className="page-subtitle">Click "Open" to view a spreadsheet with real-time sync — user edits appear instantly.</p>

        {spreadsheets.length === 0 ? (
          <p className="admin-empty">No spreadsheets yet.</p>
        ) : (
          <div className="admin-table-wrap">
            <table>
              <thead>
                <tr><th>Name</th><th>Campaign</th><th>Created by</th><th>Last updated</th><th>Status</th><th>Actions</th></tr>
              </thead>
              <tbody>
                {spreadsheets.map((s) => {
                  const editors = activeEditors(s.id);
                  const last = lastActivity(s.id);
                  return (
                    <tr key={s.id}>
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
                        <button className="btn btn-sm btn-primary" onClick={() => onOpen(s.id)} title="Open spreadsheet with live sync">
                          <ExternalLink size={13} /> Open
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
