import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MoreVertical } from 'lucide-react';
import { usePaged } from './Pager';
import GridContextMenu from '../sheet/GridContextMenu';
import Skeleton from '../Skeleton';

// "0917, 0918\n0905" -> ['0917', '0918', '0905']
const split = (text) => text.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);

// Admin → SMS Settings: which SIM series (first 4 digits of the agent's own SIM
// number) are known, and today's requests to send from an unknown-series SIM.
//   good, bad: send freely (kept apart in the SMS stats) · unlisted: needs an approved request (that SIM, until midnight)
export default function SmsSettingsTab({ headers }) {
  const [good, setGood] = useState('');
  const [bad, setBad] = useState('');
  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState({ series: true, requests: true });
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState('');
  const [menu, setMenu] = useState(null); // { x, y, items } of a request's ⋮ menu

  const api = useCallback(async (path, method = 'GET', body) => {
    const res = await fetch(`/api/sms${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || 'Request failed');
    return out;
  }, [headers]);

  useEffect(() => {
    api('/series').then((d) => { setGood(d.good.join('\n')); setBad(d.bad.join('\n')); }).catch((err) => setMsg({ ok: false, text: err.message }))
      .finally(() => setLoading((l) => ({ ...l, series: false })));
  }, [api]);

  // Requests refresh every 10 seconds.
  const loadRequests = useCallback(() => api('/requests').then((d) => setRequests(d.requests)).catch(() => {})
    .finally(() => setLoading((l) => (l.requests ? { ...l, requests: false } : l))), [api]);
  useEffect(() => {
    loadRequests();
    const t = setInterval(loadRequests, 10000);
    return () => clearInterval(t);
  }, [loadRequests]);

  const save = async () => {
    setBusy('save');
    setMsg(null);
    try {
      const d = await api('/series', 'PUT', { good: split(good), bad: split(bad) });
      setGood(d.good.join('\n'));
      setBad(d.bad.join('\n'));
      setMsg({ ok: true, text: 'Series saved.' });
    } catch (err) {
      setMsg({ ok: false, text: err.message });
    } finally {
      setBusy('');
    }
  };

  // approve: true / false decides a waiting request; 'revoke' takes back an approval, 'reactivate' gives it (back).
  const decide = async (id, approve) => {
    setBusy(`r${id}`);
    setMsg(null);
    try {
      if (typeof approve === 'string') await api(`/requests/${id}/${approve}`, 'POST');
      else await api(`/requests/${id}/decide`, 'POST', { approve });
    } catch (err) {
      setMsg({ ok: false, text: err.message });
    } finally {
      setBusy('');
      loadRequests();
    }
  };

  const pending = requests.filter((r) => r.status === 'pending').length;
  const { pageItems, pager } = usePaged(requests);
  const when = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });

  // The requests box ends at the bottom of the window: only it scrolls, its pager stays in view.
  const wrapRef = useRef(null);
  const hasRows = requests.length > 0;
  useLayoutEffect(() => {
    const fit = () => {
      const el = wrapRef.current;
      if (el) el.style.maxHeight = `${Math.max(240, window.innerHeight - (el.getBoundingClientRect().top + window.scrollY) - 24)}px`;
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [hasRows, msg]);
  return (
    <div className="admin-tab-body">
      <section className="admin-section">
        <h2>SIM series</h2>
        <p className="page-subtitle">
          The first 4 digits of the agent's own SIM number (e.g. 0917), checked on every send.
          A series in either list sends right away, no approval needed; <b>Good</b> and <b>Bad</b> are kept apart in Reports → SMS stats.
          A series in neither list is <b>unknown</b>: the agent requests approval, and once approved that SIM sends until midnight.
        </p>
        {loading.series ? <Skeleton kind="form" rows={2} /> : <div className="sms-series">
          <label>
            <span className="sms-series-title good">Good series</span>
            <textarea value={good} onChange={(e) => setGood(e.target.value)} rows={8} placeholder={'0917\n0918'} spellCheck={false} />
          </label>
          <label>
            <span className="sms-series-title bad">Bad series</span>
            <textarea value={bad} onChange={(e) => setBad(e.target.value)} rows={8} placeholder="0905" spellCheck={false} />
          </label>
        </div>}
        <div className="sms-series-actions">
          <span className="goip-updated">One per line or separated by commas.</span>
          <button type="button" className="btn btn-sm btn-primary" onClick={save} disabled={!!busy || loading.series}>{busy === 'save' ? 'Saving…' : 'Save series'}</button>
        </div>
        {msg && <div className={msg.ok ? 'success-msg' : 'error-msg'}>{msg.text}</div>}
      </section>

      <section className="admin-section">
        <h2>Requests today {pending > 0 && <span className="admin-live-badge">{pending} waiting</span>}</h2>
        <p className="page-subtitle">Agents ask here to send from an unknown-series SIM (in neither list). Updates every 10 seconds; requests end at midnight. Reactivate approves a revoked or rejected request again, without the agent asking.</p>
        {loading.requests ? <Skeleton kind="table" /> : requests.length === 0 ? (
          <div className="goip-updated">No requests today.</div>
        ) : (
          <div className="sms-req-wrap" ref={wrapRef}>
            <table className="file-table">
              <thead><tr><th>Date and time</th><th>Agent name</th><th>SIM number</th><th>Series</th><th>Status</th><th>Action</th></tr></thead>
              <tbody>
                {pageItems.map((r) => (
                  <tr key={r.id}>
                    <td>{when(r.created_at)}</td>
                    <td>{r.agent}</td>
                    <td className="mono">{[r.sim_number, r.sim_number2].filter(Boolean).map((n) => <div key={n}>{n}</div>)}</td>
                    <td>{[[r.sim_number, r.kind1], [r.sim_number2, r.kind2]].filter(([n]) => n).map(([n, k]) => (
                      <div key={n} className={`sms-req-series ${k || 'unknown'}`}>{k ? `${k === 'good' ? 'Good' : 'Bad'} (${n.slice(0, 4)})` : `Unknown (${n.slice(0, 4)})`}</div>
                    ))}</td>
                    <td><span className={`sms-req ${r.status}`}>{r.status === 'pending' ? 'Waiting' : r.status === 'approved' ? 'Approved' : r.status === 'revoked' ? 'Revoked' : 'Rejected'}</span>{r.decided_by && <div className="goip-updated">By {r.decided_by}</div>}</td>
                    <td>
                      {r.status === 'pending' || r.status === 'approved' || !r.asked_again ? (
                        // A ⋮ menu, so a stray click can't change a request.
                        <button
                          type="button"
                          className="btn btn-sm btn-secondary"
                          title="Actions"
                          aria-label={`Actions for ${r.agent}'s request`}
                          aria-haspopup="menu"
                          disabled={!!busy}
                          onClick={(e) => {
                            const b = e.currentTarget.getBoundingClientRect();
                            setMenu({
                              x: b.right - 160,
                              y: b.bottom + 4,
                              items: r.status === 'approved'
                                ? [{ label: 'Revoke approval', onClick: () => decide(r.id, 'revoke'), danger: true }]
                                : r.status !== 'pending' ? [{ label: 'Reactivate', onClick: () => decide(r.id, 'reactivate') }] : [
                                  { label: 'Approve', onClick: () => decide(r.id, true) },
                                  { label: 'Reject', onClick: () => decide(r.id, false), danger: true },
                                ],
                            });
                          }}
                        >
                          <MoreVertical size={14} />
                        </button>
                      ) : <span className="goip-updated">Asked again</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {pager}
          </div>
        )}
      </section>
      {menu && <GridContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
}
