import React, { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { downloadSheetAsExcel } from '../../lib/excelExport';
import Skeleton from '../Skeleton';

const COLUMNS = [
  ['campaign', 'Campaign'], ['spreadsheet', 'Spreadsheet'], ['sheet', 'Sheet'], ['agent', 'Agent'],
  ['sim_number', 'Sent from (SIM number)'], ['blasts', 'Blasts'], ['total', 'Total'], ['sent', 'Sent'], ['failed', 'Failed'],
];
// The sending SIM's series, each its own table: good and bad are on the admin's lists, unknown was approved that day.
const SERIES = [['good', 'Good series'], ['bad', 'Bad series'], ['unknown', 'Unknown series (approved)']];
const seriesLabel = (key) => (SERIES.find(([k]) => k === key) || [, key])[1];

// Reports → SMS stats: sent / failed / total per series, campaign, sheet, agent and sending number, as lists and .xlsx.
export default function SmsReport({ headers }) {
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
    fetch(`/api/reports/sms?${qs}`, { headers })
      .then((r) => r.json().then((d) => { if (!r.ok) throw new Error(d.error); return d; }))
      .then((d) => { if (live) setRows(d.rows); })
      .catch((err) => { if (live) setError(err.message || 'Could not load the SMS report.'); })
      .finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [headers, campaignId, from, to]);

  const exportFile = () => {
    const name = `SMS stats${from ? ` from ${from}` : ''}${to ? ` to ${to}` : ''}`;
    downloadSheetAsExcel([['Series', ...COLUMNS.map(([, label]) => label)], ...rows.map((r) => [seriesLabel(r.series), ...COLUMNS.map(([key]) => r[key])])], 'SMS stats', name);
  };

  const sum = (list, key) => list.reduce((n, r) => n + (r[key] || 0), 0);
  return (
    <section className="admin-section sms-report">
      <h2>SMS stats</h2>
      <p className="page-subtitle">Texts sent per campaign and sheet (the sheet open in the agent's softphone when they sent), with the SIM number they sent from, kept apart by that SIM's series.</p>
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
        <Skeleton kind="table" rows={8} />
      ) : rows && rows.length === 0 ? (
        <div className="goip-updated">No SMS sent in this range.</div>
      ) : rows && SERIES.map(([kind, label]) => {
        const list = rows.filter((r) => r.series === kind);
        if (!list.length) return null;
        return (
          <div key={kind} className="sms-report-series">
            <h3 className={`sms-series-title ${kind}`}>{label}</h3>
            <div className="admin-table-wrap">
              <table className="file-table">
                <thead><tr>{COLUMNS.map(([key, l]) => <th key={key}>{l}</th>)}</tr></thead>
                <tbody>
                  {list.map((r, i) => (
                    <tr key={i}>{COLUMNS.map(([key]) => <td key={key} className={key === 'sim_number' ? 'mono' : undefined}>{r[key] === '' ? '—' : r[key]}</td>)}</tr>
                  ))}
                  <tr className="sms-report-total">
                    <td colSpan={5}><b>Total</b></td>
                    {['blasts', 'total', 'sent', 'failed'].map((k) => <td key={k}><b>{sum(list, k)}</b></td>)}
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        );
      })}
    </section>
  );
}
