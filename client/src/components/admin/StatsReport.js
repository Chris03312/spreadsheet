import React, { useEffect, useState } from 'react';
import { Download, Loader2 } from 'lucide-react';
import { downloadSheetAsExcel } from '../../lib/excelExport';
import { formatDuration } from '../../lib/format';

// columns: [key, label, value(row)?]; sums: the keys added up in the Total row.
const SMS = {
  title: 'SMS stats',
  subtitle: "Texts sent per campaign and sheet (the sheet open in the agent's softphone when they sent), with the SIM number they sent from.",
  path: 'sms',
  empty: 'No SMS sent in this range.',
  columns: [
    ['campaign', 'Campaign'], ['spreadsheet', 'Spreadsheet'], ['sheet', 'Sheet'], ['agent', 'Agent'],
    ['sim_number', 'Sent from (SIM number)'], ['blasts', 'Blasts'], ['total', 'Total'], ['sent', 'Sent'], ['failed', 'Failed'],
  ],
  sums: ['blasts', 'total', 'sent', 'failed'],
};
const CALLS = {
  title: 'Call stats',
  subtitle: 'Calls per agent. Picking a campaign counts only calls made from its spreadsheets.',
  path: 'calls',
  empty: 'No calls in this range.',
  columns: [
    ['agent', 'Agent'], ['calls', 'Calls'], ['answered', 'Answered'],
    ['missed', 'Not answered', (r) => r.calls - r.answered],
    ['rate', 'Answered %', (r) => `${Math.round((r.answered / r.calls) * 100)}%`],
    ['talk', 'Talk time (min:sec)', (r) => formatDuration(r.talk)],
    ['average', 'Average talk (min:sec)', (r) => formatDuration(r.answered ? Math.round(r.talk / r.answered) : 0)],
  ],
  sums: ['calls', 'answered', 'talk'],
};
export const SmsReport = ({ headers }) => <StatsReport headers={headers} {...SMS} />;
export const CallReport = ({ headers }) => <StatsReport headers={headers} {...CALLS} />;

const cell = (row, [key, , value]) => (value ? value(row) : row[key]);

// A stats table in Reports, filtered by campaign and days, with a Total row and .xlsx export.
function StatsReport({ headers, title, subtitle, path, empty, columns, sums }) {
  const [campaigns, setCampaigns] = useState([]);
  const [campaignId, setCampaignId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [rows, setRows] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    fetch('/api/campaigns', { headers }).then((r) => r.json()).then((d) => setCampaigns(Array.isArray(d) ? d : [])).catch(() => {});
  }, [headers]);

  useEffect(() => {
    let live = true;
    setBusy(true);
    setError('');
    const qs = new URLSearchParams({ ...(campaignId ? { campaignId } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}) });
    fetch(`/api/reports/${path}?${qs}`, { headers })
      .then((r) => r.json().then((d) => { if (!r.ok) throw new Error(d.error); return d; }))
      .then((d) => { if (live) setRows(d.rows); })
      .catch((err) => { if (live) setError(err.message || 'Could not load the report.'); })
      .finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [headers, path, campaignId, from, to]);

  const exportFile = () => {
    const name = `${title}${from ? ` from ${from}` : ''}${to ? ` to ${to}` : ''}`;
    downloadSheetAsExcel([columns.map(([, label]) => label), ...rows.map((r) => columns.map((c) => cell(r, c)))], title, name);
  };

  const total = Object.fromEntries(sums.map((key) => [key, (rows || []).reduce((n, r) => n + (r[key] || 0), 0)]));
  return (
    <section className="admin-section sms-report">
      <h2>{title}</h2>
      <p className="page-subtitle">{subtitle}</p>
      <div className="admin-filters">
        <select value={campaignId} onChange={(e) => setCampaignId(e.target.value)} aria-label="Campaign">
          <option value="">All campaigns</option>
          {campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <input type="date" className="live-date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} aria-label="From" />
        <span>to</span>
        <input type="date" className="live-date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} aria-label="To" />
        <button type="button" className="btn btn-sm btn-primary live-refresh" onClick={exportFile} disabled={!rows || !rows.length}>
          <Download size={13} /> Export .xlsx
        </button>
      </div>
      {error && <div className="error-msg">{error}</div>}
      {busy && !rows ? (
        <div className="goip-status-loading"><Loader2 size={18} className="spin" /> Loading…</div>
      ) : rows && rows.length === 0 ? (
        <div className="goip-updated">{empty}</div>
      ) : rows && (
        <div className="admin-table-wrap">
          <table className="file-table">
            <thead><tr>{columns.map(([key, label]) => <th key={key}>{label}</th>)}</tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>{columns.map((c) => <td key={c[0]} className={c[0] === 'sim_number' ? 'mono' : undefined}>{cell(r, c) === '' ? '—' : cell(r, c)}</td>)}</tr>
              ))}
              <tr className="sms-report-total">
                {columns.map((c, i) => <td key={c[0]}><b>{i === 0 ? 'Total' : cell(total, c)}</b></td>)}
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
