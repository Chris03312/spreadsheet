import React, { useState, useEffect, useCallback } from 'react';
import { Users, Download, Loader2 } from 'lucide-react';
import { saveBlob } from '../lib/format';

function fmtDuration(sec) {
  if (!sec) return '0m';
  return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
}

export default function AgentReports({ headers }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const load = useCallback(async (f = from, t = to) => {
    setLoading(true);
    setError('');
    try {
      const q = new URLSearchParams();
      if (f) q.set('from', f);
      if (t) q.set('to', t);
      const res = await fetch(`/api/reports/agents?${q.toString()}`, { headers });
      if (!res.ok) throw new Error('Failed to load report');
      const data = await res.json();
      setRows(Array.isArray(data) ? data : []);
    } catch (err) {
      setError('Failed to load agent report');
    } finally {
      setLoading(false);
    }
  }, [from, to, headers]);

  useEffect(() => { load(); }, []);

  const applyFilters = () => { load(from, to); };

  const downloadCsv = async () => {
    const q = new URLSearchParams();
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    try {
      const res = await fetch(`/api/reports/agents/csv?${q.toString()}`, { headers });
      if (!res.ok) throw new Error();
      saveBlob(await res.blob(), 'agent-report.csv');
    } catch (err) {
      setError('Failed to download CSV');
    }
  };

  return (
    <div className="asterisk-block">
      <div className="asterisk-block-header">
        <h4 className="asterisk-block-title"><Users size={14} /> Agent Report</h4>
        <div className="agent-report-toolbar">
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          <button className="btn btn-sm btn-secondary" onClick={applyFilters}>Filter</button>
          <button className="btn btn-sm btn-primary" onClick={downloadCsv} title="Download CSV">
            <Download size={13} /> CSV
          </button>
        </div>
      </div>

      {error && <div className="goip-status-error">⚠ {error}</div>}

      {loading ? (
        <div className="goip-status-loading"><Loader2 size={18} className="spin" /> Loading report…</div>
      ) : rows.length === 0 ? (
        <div className="goip-updated">No call data in range.</div>
      ) : (
        <table className="analytics-table">
          <thead>
            <tr>
              <th>Agent</th>
              <th>Calls</th>
              <th>Out</th>
              <th>In</th>
              <th>Done</th>
              <th>Missed</th>
              <th>Talk time</th>
              <th>Last call</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.user_id || r.username}>
                <td>{r.username}</td>
                <td>{r.total_calls}</td>
                <td>{r.outbound}</td>
                <td>{r.inbound}</td>
                <td>{r.completed}</td>
                <td>{r.missed}</td>
                <td>{fmtDuration(r.talk_time_sec)}</td>
                <td>{r.last_call ? new Date(r.last_call).toLocaleDateString() : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}