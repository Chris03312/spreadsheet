import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { usePaged } from './Pager';
import { Loader2, RefreshCw, PhoneIncoming, PhoneOutgoing, Search, Phone, MessageSquare } from 'lucide-react';
import { formatDuration } from '../../lib/format';

const STATUS = {
  idle: { label: 'Idle', cls: 'idle' },
  dialing: { label: 'Dialing', cls: 'ringing' },
  ringing: { label: 'Dialing', cls: 'ringing' },
  answered: { label: 'On call', cls: 'answered' },
};

const fmtDay = (d) => new Date(`${d}T00:00`).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });

// Live floor, two pages: Calls (who is on a call now, per-agent call totals) and SMS
// (per-agent sent / failed / total and the blast log). One day (today by default;
// totals start over at midnight) or the week ending on that day.
export default function LiveFloor({ headers }) {
  const [page, setPage] = useState('calls'); // 'calls' | 'sms'
  const [range, setRange] = useState('day'); // 'day' | 'week'
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [campaign, setCampaign] = useState(''); // '' = all campaigns
  const [date, setDate] = useState(''); // '' = today

  const load = useCallback(async () => {
    setError('');
    try {
      const qs = new URLSearchParams({ ...(date ? { date } : {}), ...(range === 'week' ? { range } : {}) });
      const res = await fetch(`/api/reports/live?${qs}`, { headers });
      if (!res.ok) throw new Error();
      setData(await res.json());
    } catch {
      setError('Could not load the live floor.');
    } finally {
      setLoading(false);
    }
  }, [headers, date, range]);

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
  }, [hasTiles, search, campaign, page]); // the box remounts after a "no match" filter or page switch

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
  const week = !!data && data.range === 'week';
  const isToday = !data || (data.date === data.today && !week);
  const dayWord = !data ? 'today' : week ? `${fmtDay(data.start)} – ${fmtDay(data.date)}` : isToday ? 'today' : `on ${fmtDay(data.date)}`;
  const sms = (a) => a.sms || { total: 0, sent: 0, failed: 0, blasts: 0 };
  const smsTotals = agents.reduce((t, a) => ({ total: t.total + sms(a).total, sent: t.sent + sms(a).sent, failed: t.failed + sms(a).failed, blasts: t.blasts + sms(a).blasts }), { total: 0, sent: 0, failed: 0, blasts: 0 });

  return (
    <div className="admin-tab-body">
      <div className="live-floor-head">
        <div>
          <h2>Live Floor</h2>
          <p className="page-subtitle">Updates every 10 seconds. Day totals start over at midnight (server time); Week is the 7 days ending on the chosen day.</p>
        </div>
        <div className="live-pages" role="tablist" aria-label="Live floor page">
          <button type="button" role="tab" aria-selected={page === 'calls'} className={page === 'calls' ? 'active' : ''} onClick={() => setPage('calls')}><Phone size={13} /> Calls</button>
          <button type="button" role="tab" aria-selected={page === 'sms'} className={page === 'sms' ? 'active' : ''} onClick={() => setPage('sms')}><MessageSquare size={13} /> SMS</button>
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
        <input
          type="date"
          className="live-date"
          value={date || (data ? data.today : '')}
          max={data ? data.today : undefined}
          onChange={(e) => setDate(e.target.value && data && e.target.value !== data.today ? e.target.value : '')}
          aria-label="Day"
        />
        <select value={range} onChange={(e) => setRange(e.target.value)} aria-label="Range">
          <option value="day">Day</option>
          <option value="week">Week</option>
        </select>
        {date && <button type="button" className="btn btn-sm btn-secondary" onClick={() => setDate('')}>Today</button>}
        <button className="btn btn-sm btn-secondary live-refresh" onClick={load} disabled={loading}>
          <RefreshCw size={13} className={loading ? 'spin' : ''} /> Refresh
        </button>
      </div>

      {page === 'sms' ? (
        <div className="live-summary">
          <div className="live-stat"><span className="live-stat-value">{smsTotals.total}</span><span className="live-stat-label">Total {dayWord}</span></div>
          <div className="live-stat"><span className="live-stat-value live-good">{smsTotals.sent}</span><span className="live-stat-label">Sent {dayWord}</span></div>
          <div className="live-stat"><span className="live-stat-value live-bad">{smsTotals.failed}</span><span className="live-stat-label">Failed {dayWord}</span></div>
          <div className="live-stat"><span className="live-stat-value">{smsTotals.blasts}</span><span className="live-stat-label">Blasts {dayWord}</span></div>
        </div>
      ) : (
      <div className="live-summary">
        {isToday && <div className="live-stat"><span className="live-stat-value">{active.length}</span><span className="live-stat-label">On call now</span></div>}
        <div className="live-stat"><span className="live-stat-value">{agents.length}</span><span className="live-stat-label">Agents</span></div>
        <div className="live-stat"><span className="live-stat-value">{callsToday}</span><span className="live-stat-label">Calls {dayWord}</span></div>
        <div className="live-stat"><span className="live-stat-value">{formatDuration(talkToday)}</span><span className="live-stat-label">Talk {dayWord}</span></div>
      </div>
      )}

      {loading && !data ? (
        <div className="goip-status-loading"><Loader2 size={18} className="spin" /> Loading floor…</div>
      ) : agents.length === 0 ? (
        <div className="goip-updated">{allAgents.length ? 'No agents match this campaign or search.' : 'No agent accounts yet.'}</div>
      ) : (
        <div className="live-tiles-wrap" ref={wrapRef}>
        <div className="live-tiles">
          {page === 'sms' ? tiles.map((a) => {
            const m = sms(a);
            return (
              <article key={a.user_id} className="live-tile">
                <div className="live-tile-head"><strong>{a.full_name || a.username}</strong></div>
                <div className="live-tile-detail">{m.blasts ? `${m.blasts} blast${m.blasts === 1 ? '' : 's'} ${dayWord}` : `No SMS ${dayWord}`}</div>
                <div className="live-tile-stats">
                  <span>{m.total} total</span>
                  <span className="live-good">{m.sent} sent</span>
                  <span className="live-bad">{m.failed} failed</span>
                </div>
              </article>
            );
          }) : tiles.map((a) => {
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
                  ) : a.last_call ? `Last call ${new Date(a.last_call).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : `No calls ${dayWord}`}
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
