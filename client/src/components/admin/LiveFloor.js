import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { usePaged } from './Pager';
import { Loader2, RefreshCw, PhoneIncoming, PhoneOutgoing, Search } from 'lucide-react';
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
  const [search, setSearch] = useState('');
  const [campaign, setCampaign] = useState(''); // '' = all campaigns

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

  // The tiles box ends at the bottom of the window, so only it scrolls, not the page.
  const wrapRef = useRef(null);
  const hasTiles = !!data && !error;
  useLayoutEffect(() => {
    const fit = () => {
      const el = wrapRef.current;
      if (el) el.style.maxHeight = `${Math.max(240, window.innerHeight - (el.getBoundingClientRect().top + window.scrollY) - 24)}px`;
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [hasTiles, search, campaign]); // the box remounts after a "no match" filter

  const allAgents = useMemo(() => (data && data.agents) || [], [data]);
  const campaignNames = useMemo(() => [...new Set(allAgents.flatMap((a) => a.campaigns || []))].sort(), [allAgents]);
  // The totals and tiles follow the campaign filter and search.
  const q = search.trim().toLowerCase();
  const agents = allAgents.filter((a) => (!campaign || (a.campaigns || []).includes(campaign))
    && (!q || [a.full_name, a.username].some((v) => (v || '').toLowerCase().includes(q))));
  const active = agents.filter((a) => a.status !== 'idle');
  const { pageItems: tiles, pager } = usePaged(agents, `${campaign}|${q}`);
  const callsToday = agents.reduce((sum, a) => sum + (a.calls_today || 0), 0);
  const talkToday = agents.reduce((sum, a) => sum + (a.talk_time_today || 0), 0);

  return (
    <div className="admin-tab-body">
      <div className="live-floor-head">
        <div>
          <h2>Live Floor</h2>
          <p className="page-subtitle">Updates every 10 seconds. Times are from this server.</p>
        </div>
      </div>

      {error && <div className="error-msg">{error}</div>}

      <div className="admin-filters">
        <div className="admin-search">
          <Search size={15} />
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search agent name or username…" aria-label="Search agents" />
        </div>
        <select value={campaign} onChange={(e) => setCampaign(e.target.value)} aria-label="Campaign">
          <option value="">All campaigns</option>
          {campaignNames.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <button className="btn btn-sm btn-secondary live-refresh" onClick={load} disabled={loading}>
          <RefreshCw size={13} className={loading ? 'spin' : ''} /> Refresh
        </button>
      </div>

      <div className="live-summary">
        <div className="live-stat"><span className="live-stat-value">{active.length}</span><span className="live-stat-label">On call now</span></div>
        <div className="live-stat"><span className="live-stat-value">{agents.length}</span><span className="live-stat-label">Agents</span></div>
        <div className="live-stat"><span className="live-stat-value">{callsToday}</span><span className="live-stat-label">Calls today</span></div>
        <div className="live-stat"><span className="live-stat-value">{formatDuration(talkToday)}</span><span className="live-stat-label">Talk today</span></div>
      </div>

      {loading && !data ? (
        <div className="goip-status-loading"><Loader2 size={18} className="spin" /> Loading floor…</div>
      ) : agents.length === 0 ? (
        <div className="goip-updated">{allAgents.length ? 'No agents match this campaign or search.' : 'No agent accounts yet.'}</div>
      ) : (
        <div className="live-tiles-wrap" ref={wrapRef}>
        <div className="live-tiles">
          {tiles.map((a) => {
            const st = STATUS[a.status] || STATUS.idle;
            const call = a.active_call;
            const rate = a.calls_today ? `${Math.round(((a.completed_today || 0) / a.calls_today) * 100)}%` : '—';
            return (
              <article key={a.user_id} className={`live-tile ${st.cls}`}>
                <div className="live-tile-head">
                  <strong>{a.full_name || a.username}</strong>
                  <span className={`live-status ${st.cls}`}><span className="live-status-dot" />{st.label}</span>
                </div>
                <div className="live-tile-detail">
                  {call ? (
                    <span className="live-call">
                      {call.direction === 'inbound' ? <PhoneIncoming size={12} /> : <PhoneOutgoing size={12} />}
                      {formatDuration(call.seconds)} · {call.phoneNumber || 'Unknown'}
                    </span>
                  ) : a.last_call ? `Last call ${new Date(a.last_call).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'No calls today'}
                </div>
                <div className="live-tile-stats">
                  <span>{a.calls_today || 0} calls</span>
                  <span>{formatDuration(a.talk_time_today || 0)} talk</span>
                  <span>{rate} answered</span>
                </div>
              </article>
            );
          })}
        </div>
        {pager}
        </div>
      )}
    </div>
  );
}
