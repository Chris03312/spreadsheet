import React, { useCallback, useEffect, useState } from 'react';
import { Activity, Loader2, RefreshCw, PhoneIncoming, PhoneOutgoing } from 'lucide-react';
import { formatDuration } from '../../lib/format';

const STATUS = {
  idle: { label: 'Idle', cls: 'idle' },
  dialing: { label: 'Dialing', cls: 'ringing' },
  ringing: { label: 'Dialing', cls: 'ringing' },
  answered: { label: 'On call', cls: 'answered' },
};

// Live floor: who is on a call right now, plus today's per-agent totals.
export default function LiveFloor({ headers }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const res = await fetch('/api/reports/live', { headers });
      if (!res.ok) throw new Error();
      setData(await res.json());
    } catch {
      setError('Could not load the live floor.');
    } finally {
      setLoading(false);
    }
  }, [headers]);

  useEffect(() => {
    load();
    const id = setInterval(load, 10000);
    return () => clearInterval(id);
  }, [load]);

  const agents = (data && data.agents) || [];
  const active = agents.filter((a) => a.status !== 'idle');
  const callsToday = agents.reduce((sum, a) => sum + (a.calls_today || 0), 0);
  const talkToday = agents.reduce((sum, a) => sum + (a.talk_time_today || 0), 0);

  return (
    <div className="admin-tab-body">
      <div className="live-floor-head">
        <div>
          <h2>Live Floor</h2>
          <p className="page-subtitle">Updates every 10 seconds. Times are from this server.</p>
        </div>
        <button className="btn btn-sm btn-secondary" onClick={load} disabled={loading}>
          <RefreshCw size={13} className={loading ? 'spin' : ''} /> Refresh
        </button>
      </div>

      {error && <div className="error-msg">{error}</div>}

      <div className="live-summary">
        <div className="live-stat"><span className="live-stat-value">{active.length}</span><span className="live-stat-label">On call now</span></div>
        <div className="live-stat"><span className="live-stat-value">{agents.length}</span><span className="live-stat-label">Agents</span></div>
        <div className="live-stat"><span className="live-stat-value">{callsToday}</span><span className="live-stat-label">Calls today</span></div>
        <div className="live-stat"><span className="live-stat-value">{formatDuration(talkToday)}</span><span className="live-stat-label">Talk today</span></div>
      </div>

      {loading && !data ? (
        <div className="goip-status-loading"><Loader2 size={18} className="spin" /> Loading floor…</div>
      ) : agents.length === 0 ? (
        <div className="goip-updated">No agent accounts yet.</div>
      ) : (
        <table className="analytics-table live-table">
          <thead>
            <tr>
              <th>Agent</th>
              <th>Status</th>
              <th>Current call</th>
              <th>Calls today</th>
              <th>Completed</th>
              <th>Talk today</th>
              <th>Last call</th>
            </tr>
          </thead>
          <tbody>
            {agents.map((a) => {
              const st = STATUS[a.status] || STATUS.idle;
              const call = a.active_call;
              return (
                <tr key={a.user_id} className={a.status !== 'idle' ? 'is-active' : ''}>
                  <td>
                    <span className="live-agent-name">{a.full_name || a.username}</span>
                    {a.full_name && <span className="live-agent-user">@{a.username}</span>}
                  </td>
                  <td><span className={`live-status ${st.cls}`}><span className="live-status-dot" />{st.label}</span></td>
                  <td>
                    {call ? (
                      <span className="live-call">
                        {call.direction === 'inbound' ? <PhoneIncoming size={12} /> : <PhoneOutgoing size={12} />}
                        {call.phoneNumber || 'Unknown'} · {formatDuration(call.seconds)}
                      </span>
                    ) : '—'}
                  </td>
                  <td>{a.calls_today || 0}</td>
                  <td>{a.completed_today || 0}</td>
                  <td>{formatDuration(a.talk_time_today || 0)}</td>
                  <td>{a.last_call ? new Date(a.last_call).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
