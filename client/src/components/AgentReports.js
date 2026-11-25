import React, { useState, useEffect, useCallback } from 'react';
import { Users, Download, Loader2, Megaphone } from 'lucide-react';
import { saveBlob } from '../lib/format';

function fmtDuration(sec) {
  if (!sec) return '0m';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
}

function callsPerHour(row) {
  if (!row.first_call || !row.last_call || row.total_calls < 2) return null;
  const hours = (new Date(row.last_call) - new Date(row.first_call)) / 3600000;
  if (hours < 1 / 60) return null; // less than a minute: too noisy
  return Math.round(row.total_calls / hours);
}

const answerRate = (row) => (row.total_calls ? Math.round((row.completed / row.total_calls) * 100) : 0);

// Admin reporting: per-agent and per-campaign call totals, answer rates and
// talk time, with CSV export. All figures come from saved call logs.
export default function AgentReports({ headers }) {
  const [agents, setAgents] = useState([]);
  const [campaigns, setCampaigns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const query = useCallback((f = from, t = to) => {
    const q = new URLSearchParams();
    if (f) q.set('from', f);
    if (t) q.set('to', t);
    return q.toString();
  }, [from, to]);

  const load = useCallback(async (f = from, t = to) => {
    setLoading(true);
    setError('');
    try {
      const q = query(f, t);
      const [agentRes, campaignRes] = await Promise.all([
        fetch(`/api/reports/agents?${q}`, { headers }),
        fetch(`/api/reports/campaigns?${q}`, { headers }),
      ]);
      if (!agentRes.ok || !campaignRes.ok) throw new Error();
      setAgents(await agentRes.json());
      setCampaigns(await campaignRes.json());
    } catch {
      setError('Failed to load call reports.');
    } finally {
      setLoading(false);
    }
  }, [from, to, headers, query]);

  useEffect(() => { load(); }, []); // eslint-disable-line

  const downloadCsv = async (path, fileName) => {
    try {
      const res = await fetch(`${path}?${query()}`, { headers });
      if (!res.ok) throw new Error();
      saveBlob(await res.blob(), fileName);
    } catch {
      setError('Failed to download CSV');
    }
  };

  return (
    <div className="reports-wrap">
      <div className="reports-toolbar">
        <div className="agent-report-toolbar">
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From date" />
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To date" />
          <button className="btn btn-sm btn-secondary" onClick={() => load(from, to)}>Filter</button>
        </div>
      </div>

      {error && <div className="goip-status-error">⚠ {error}</div>}

      <div className="asterisk-block">
        <div className="asterisk-block-header">
          <h4 className="asterisk-block-title"><Users size={14} /> Agent Report</h4>
          <button className="btn btn-sm btn-primary" onClick={() => downloadCsv('/api/reports/agents/csv', 'agent-report.csv')} title="Download agent CSV">
            <Download size={13} /> CSV
          </button>
        </div>

        {loading ? (
          <div className="goip-status-loading"><Loader2 size={18} className="spin" /> Loading report…</div>
        ) : agents.length === 0 ? (
          <div className="goip-updated">No call data in range.</div>
        ) : (
          <div className="reports-table-scroll">
            <table className="analytics-table">
              <thead>
                <tr>
                  <th>Agent</th>
                  <th>Calls</th>
                  <th>Out</th>
                  <th>In</th>
                  <th>Done</th>
                  <th>Missed</th>
                  <th>Answer %</th>
                  <th>Avg talk</th>
                  <th>Calls/hr</th>
                </tr>
              </thead>
              <tbody>
                {agents.map((r) => {
                  const cph = callsPerHour(r);
                  return (
                    <tr key={r.user_id || r.username}>
                      <td>{r.username}</td>
                      <td>{r.total_calls}</td>
                      <td>{r.outbound}</td>
                      <td>{r.inbound}</td>
                      <td>{r.completed}</td>
                      <td>{r.missed}</td>
                      <td>{answerRate(r)}%</td>
                      <td>{fmtDuration(r.avg_talk_sec)}</td>
                      <td>{cph === null ? '—' : cph}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="asterisk-block">
        <div className="asterisk-block-header">
          <h4 className="asterisk-block-title"><Megaphone size={14} /> Campaign Report</h4>
          <button className="btn btn-sm btn-primary" onClick={() => downloadCsv('/api/reports/campaigns/csv', 'campaign-report.csv')} title="Download campaign CSV">
            <Download size={13} /> CSV
          </button>
        </div>

        {loading ? (
          <div className="goip-status-loading"><Loader2 size={18} className="spin" /> Loading report…</div>
        ) : campaigns.length === 0 ? (
          <div className="goip-updated">No campaign calls in range.</div>
        ) : (
          <div className="reports-table-scroll">
            <table className="analytics-table">
              <thead>
                <tr>
                  <th>Campaign</th>
                  <th>Agents</th>
                  <th>Calls</th>
                  <th>Done</th>
                  <th>Missed</th>
                  <th>Talk time</th>
                  <th>Last call</th>
                </tr>
              </thead>
              <tbody>
                {campaigns.map((r) => (
                  <tr key={r.campaign_id || r.campaign_name}>
                    <td>{r.campaign_name}</td>
                    <td>{r.agents}</td>
                    <td>{r.total_calls}</td>
                    <td>{r.completed}</td>
                    <td>{r.missed}</td>
                    <td>{fmtDuration(r.talk_time_sec)}</td>
                    <td>{r.last_call ? new Date(r.last_call).toLocaleDateString() : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
