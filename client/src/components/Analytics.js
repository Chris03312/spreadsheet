import React, { useState, useEffect, useCallback } from 'react';
import { BarChart3, X, RefreshCw, AlertTriangle, CheckCircle2, PhoneMissed } from 'lucide-react';

const OVERDUE_DAYS = 7;

function fmtDuration(sec) {
  if (!sec || sec < 0) return '0m';
  return `${Math.floor(sec / 60)}m ${sec % 60}s`;
}

export default function Analytics({ spreadsheetId, sheetId, token, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(
        `/api/spreadsheets/${spreadsheetId}/analytics?sheet_id=${sheetId}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!res.ok) throw new Error('Failed to load analytics');
      setData(await res.json());
    } catch (err) {
      setError('Failed to load analytics');
    } finally {
      setLoading(false);
    }
  }, [spreadsheetId, sheetId, token]);

  useEffect(() => { load(); }, [load]);

  const overdueCutoff = new Date();
  overdueCutoff.setDate(overdueCutoff.getDate() - OVERDUE_DAYS);

  const overall = data?.overall || {};
  const perRow = data?.perRow || [];
  const completedPct = overall.total_calls
    ? Math.round((overall.completed / overall.total_calls) * 100)
    : 0;
  const overdueRows = perRow.filter((r) => {
    if (!r.last_call_at) return true; // never called
    return new Date(r.last_call_at) < overdueCutoff && !(r.completed > 0);
  });

  return (
    <div className="analytics-panel">
      <div className="scheduled-panel-header">
          <h3><BarChart3 size={15} /> Call Analytics</h3>
          <div style={{ display: 'flex', gap: 4 }}>
            <button className="scheduled-close" onClick={load} title="Refresh">
              <RefreshCw size={14} />
            </button>
            <button className="scheduled-close" onClick={onClose} title="Close">
              <X size={16} />
            </button>
          </div>
        </div>

        {error && <div className="scheduled-message" style={{ background: 'rgba(211,47,47,.1)', color: '#c62828' }}>{error}</div>}

        <div className="analytics-body">
          {loading ? (
            <div className="analytics-loading">Loading…</div>
          ) : (
            <>
              <div className="analytics-cards">
                <div className="analytics-card">
                  <div className="analytics-card-icon"><PhoneMissed size={15} /></div>
                  <div className="analytics-card-label">Total calls</div>
                  <div className="analytics-card-value">{overall.total_calls || 0}</div>
                </div>
                <div className="analytics-card green">
                  <div className="analytics-card-icon"><CheckCircle2 size={15} /></div>
                  <div className="analytics-card-label">Completed</div>
                  <div className="analytics-card-value">{overall.completed || 0}</div>
                </div>
                <div className="analytics-card amber">
                  <div className="analytics-card-icon"><PhoneMissed size={15} /></div>
                  <div className="analytics-card-label">Missed</div>
                  <div className="analytics-card-value">{overall.missed || 0}</div>
                </div>
                <div className="analytics-card blue">
                  <div className="analytics-card-icon"><BarChart3 size={15} /></div>
                  <div className="analytics-card-label">Rate</div>
                  <div className="analytics-card-value">{completedPct}%</div>
                </div>
              </div>

              <div className="analytics-section">
                <div className="scheduled-section-title">
                  Overdue follow-ups (no completed call in last {OVERDUE_DAYS}d)
                </div>
                {overdueRows.length === 0 ? (
                  <div className="analytics-ok">No overdue rows — great follow-up cadence.</div>
                ) : (
                  <ul className="analytics-overdue-list">
                    {overdueRows.slice(0, 50).map((r) => (
                      <li key={`${r.sheet_id}-${r.row_index}`}>
                        <AlertTriangle size={13} />
                        <span>Row {r.row_index + 1}</span>
                        <span className="analytics-overdue-meta">{r.total_calls} call(s), last {r.last_call_at ? new Date(r.last_call_at).toLocaleDateString() : 'never'}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="analytics-section">
                <div className="scheduled-section-title">Per-row breakdown</div>
                {perRow.length === 0 ? (
                  <div className="analytics-ok">No call logs yet in this sheet.</div>
                ) : (
                  <div className="analytics-table-wrap">
                    <table className="analytics-table">
                      <thead>
                        <tr>
                          <th>Row</th>
                          <th>Calls</th>
                          <th>Done</th>
                          <th>Missed</th>
                          <th>Talk time</th>
                          <th>Last call</th>
                        </tr>
                      </thead>
                      <tbody>
                        {perRow.slice(0, 200).map((r) => (
                          <tr key={`${r.sheet_id}-${r.row_index}`}>
                            <td>{r.row_index + 1}</td>
                            <td>{r.total_calls}</td>
                            <td>{r.completed}</td>
                            <td>{r.missed}</td>
                            <td>{fmtDuration(r.talk_time)}</td>
                            <td>{r.last_call_at ? new Date(r.last_call_at).toLocaleDateString() : '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
  );
}