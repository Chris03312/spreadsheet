import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../../AuthContext';
import { useConfirm, useConfirmButton } from '../ConfirmDialog';
import { SIM_POLL_MS, deviceLabel, setTabDevice, simLabel as labelOf, tabDevice } from './smsDevice';
import Skeleton from '../Skeleton';

// The softphone's SMS tab: one message to many numbers, sent by the agent's
// Call Gateway phone (SMS setup in ⚙). Templates are the agent's campaigns'
// (admin panel → SMS Templates). The SIM that sends is chosen on the phone.
const MAX_MESSAGE = 1600;
// Seconds between texts. Longer gaps look less like spam to the carrier.
const DELAYS = [3, 4, 5, 6, 7, 8, 9, 10];

// Like the server: PH mobiles (09XXXXXXXXX), separated by semicolons, new lines or commas, each once.
export function parseNumbers(text) {
  const out = [];
  String(text || '').split(/[\r\n,;\t]+/).forEach((token) => {
    const m = /^(?:\+63|63|0)?(9\d{9})$/.exec(token.replace(/[\s\-().]/g, ''));
    if (m && !out.includes(`0${m[1]}`)) out.push(`0${m[1]}`);
  });
  return out;
}

// "14:05:09": the time a log line's status changed (the phone's clock for sends).
const stamp = (ms) => (ms ? new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '--:--:--');

// GSM-7 texts take 160 characters (153 per part when split); others 70 (67).
function smsParts(text) {
  if (!text) return 0;
  const gsm = /^[A-Za-z0-9 \r\n@£$¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ!"#¤%&'()*+,\-./:;<=>?¡ÄÖÑÜ§¿äöñüà^{}\\[~\]|€]*$/.test(text);
  const one = gsm ? 160 : 70;
  const many = gsm ? 153 : 67;
  return text.length <= one ? 1 : Math.ceil(text.length / many);
}

// The sending SIM's series status: [value, tone, note], e.g. ['Allowed (bad series 0938)', 'ok', …].
// Only 'ok' may send. Good and bad series are on the admin's lists and send right away; only an
// unknown series needs today's approval.
export function seriesStatus(gate) {
  if (!gate) return ['Checking…', 'wait', ''];
  if (!gate.number) return ["Can't tell", 'no', gate.message || "Can't send from this SIM."];
  const series = gate.number.slice(0, 4);
  if (gate.ok && gate.kind) return [`Allowed (${gate.kind} series ${series})`, 'ok', "On the admin's series list: no approval needed."];
  const unknown = `(unknown series ${series})`;
  if (gate.ok) return [`Approved for today ${unknown}`, 'ok', 'An admin approved this SIM until midnight.'];
  const status = gate.request && gate.request.status;
  if (status === 'pending') return [`Waiting for approval ${unknown}`, 'wait', 'Updates the moment an admin decides.'];
  if (status === 'rejected') return [`Rejected ${unknown}`, 'no', 'An admin rejected this SIM for today.'];
  if (status === 'revoked') return [`Approval revoked ${unknown}`, 'no', 'An admin took back the approval for today.'];
  return [`Needs approval ${unknown}`, 'no', 'Request it in ⚙ → SMS setup.'];
}

// One line of the send checklist: a tick, a clock or a cross, its label and value, a note under them.
const ICONS = { ok: 'M20 6 9 17l-5-5', wait: 'M12 7v5l3 2', no: 'M18 6 6 18M6 6l12 12' };
function CheckRow({ tone = 'ok', label, value, note, children, live }) {
  return (
    <li className={`sms-check sms-check-${tone}${live ? ' sms-check-live' : ''}`}>
      <span className="sms-check-icon" aria-hidden="true">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d={ICONS[tone]} /></svg>
      </span>
      <div className="sms-check-body">
        <div className="sms-check-line">
          <span className="sms-check-label">{label}</span>
          <span className="sms-check-value" role={live ? 'status' : undefined}>{value}</span>
        </div>
        {note && <div className="sms-check-note">{note}</div>}
        {children}
      </div>
    </li>
  );
}

// The checklist's Series status, live while it is open: asked again when an admin decides
// (call:sms-gate) and every 5 s. Holds back Send, and says why on it, unless the SIM may send now.
function SeriesRow({ api, socket }) {
  const [gate, setGate] = useState(null);
  useEffect(() => {
    let live = true;
    const ask = () => api('/gate').then((g) => { if (live) setGate(g); }).catch((err) => { if (live) setGate({ ok: false, message: err.message }); });
    ask();
    const t = setInterval(ask, 5000);
    if (socket) socket.on('call:sms-gate', ask);
    return () => { live = false; clearInterval(t); if (socket) socket.off('call:sms-gate', ask); };
  }, [api, socket]);
  const [value, tone, note] = seriesStatus(gate);
  useConfirmButton(tone !== 'ok', !gate ? 'Checking…' : tone === 'wait' ? 'Waiting for approval…' : tone === 'no' ? "Can't send from this SIM" : null);
  return <CheckRow tone={tone} label="Series status" value={value} note={note} live />;
}

const count = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

/** How long a blast takes: the delay once for every number, added up. */
export function blastTime(total, delaySec) {
  const sec = total * delaySec;
  return [[Math.floor(sec / 3600), 'hour'], [Math.floor(sec / 60) % 60, 'minute'], [sec % 60, 'second']]
    .filter(([n]) => n).map(([n, word]) => count(n, word)).join(' ');
}

/** The phone stops "running" once the last number is handed to the SIM, before the SIM reports it sent or failed. */
export const awaitingSim = (p) => !!p && !p.running && p.sent + p.failed < p.handed;
const SIM_WAIT_MS = 2 * 60 * 1000; // then stop asking: some SIMs never report

// The unsent SMS, kept on refresh and while another softphone tab is open. Per browser tab and account.
const NO_DRAFT = { message: '', templateId: '', numbersText: '', delaySec: DELAYS[0] };
export function loadDraft(key) {
  try {
    const d = { ...NO_DRAFT, ...JSON.parse(sessionStorage.getItem(key)) };
    return { message: String(d.message), templateId: String(d.templateId), numbersText: String(d.numbersText), delaySec: DELAYS.includes(d.delaySec) ? d.delaySec : DELAYS[0] };
  } catch { return NO_DRAFT; }
}
export function saveDraft(key, draft) {
  try { sessionStorage.setItem(key, JSON.stringify(draft)); } catch { /* storage off: not kept */ }
}

// A textarea can be resized taller, never below its starting size.
const keepMinHeight = (el) => { if (el && !el.style.minHeight) el.style.minHeight = `${el.offsetHeight}px`; };

// The tab picks which of the agent's SMS phones it sends from (kept per browser tab), so
// two tabs on two phones can send at once. The sender below starts over when the phone changes.
export default function SmsTab(props) {
  const { token } = props;
  const { user } = useAuth();
  const [devices, setDevices] = useState(null);
  const [deviceId, setDeviceId] = useState(tabDevice());
  useEffect(() => {
    fetch('/api/sms/devices', { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => r.json())
      .then((d) => {
        const list = d.devices || [];
        setDevices(list);
        // This tab's phone, else the first; a phone removed elsewhere falls back too.
        setDeviceId((id) => (list.some((x) => x.id === id) ? id : (list[0] && list[0].id) || null));
      })
      .catch(() => setDevices([]));
  }, [token]);
  useEffect(() => { if (devices) setTabDevice(deviceId); }, [devices, deviceId]);

  if (!devices) return <div className="softphone-tabbody softphone-sms"><Skeleton kind="form" /></div>;
  const picker = devices.length > 1 ? (
    <div className="softphone-sms-field">
      <label className="softphone-sms-label" htmlFor="sms-phone">Send from phone (this tab)</label>
      <select id="sms-phone" className="softphone-input softphone-sms-select" value={deviceId || ''} onChange={(e) => setDeviceId(Number(e.target.value))}>
        {devices.map((d, i) => <option key={d.id} value={d.id}>{deviceLabel(d, i)}</option>)}
      </select>
    </div>
  ) : null;
  return <SmsSender key={`${user.username}:${deviceId || 'none'}`} {...props} draftKey={`smsDraft:${user.username}`} deviceId={deviceId} picker={picker} />;
}

// spreadsheetId / sheetId: the sheet open now; each blast is reported under it.
function SmsSender({ token, socket, onSetup, spreadsheetId, sheetId, deviceId, picker, draftKey }) {
  const confirm = useConfirm();
  const [setUp, setSetUp] = useState(null); // null = loading
  const [sim, setSim] = useState(null);
  const [templates, setTemplates] = useState({ campaigns: [], templates: [], loaded: false });
  const [saved] = useState(() => loadDraft(draftKey));
  const [message, setMessage] = useState(saved.message);
  const [templateId, setTemplateId] = useState(saved.templateId); // '' = the agent types their own message
  const [numbersText, setNumbersText] = useState(saved.numbersText);
  const [delaySec, setDelaySec] = useState(saved.delaySec);
  useEffect(() => saveDraft(draftKey, { message, templateId, numbersText, delaySec }), [draftKey, message, templateId, numbersText, delaySec]);
  // A kept template may have been edited or deleted since: use its text of now, or leave the message to the agent.
  useEffect(() => {
    if (!templates.loaded || !templateId) return;
    const t = templates.templates.find((x) => String(x.id) === templateId);
    if (t) setMessage(t.body);
    else setTemplateId('');
  }, [templates, templateId]);
  const [progress, setProgress] = useState(null);
  const [today, setToday] = useState({ total: 0, sent: 0, failed: 0 }); // this agent's totals today; reset at midnight
  // Every /status, /blast reply carries today's totals.
  const [offline, setOffline] = useState(''); // why the phone didn't answer the last check
  const showSim = useCallback((s) => { setOffline(''); setSim((s.sims || []).find((x) => x.sending) || null); }, []);
  const track = useCallback((d) => { if (d && d.today) setToday(d.today); return d; }, []);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [gate, setGate] = useState(null); // may the sending SIM send? { ok, number, kind, request, message }
  const [notes, setNotes] = useState([]); // live-log lines from the softphone itself, e.g. "Unreachable"
  const logRef = useRef(null);
  const mine = useRef(false); // this tab started the running blast

  const api = useCallback(async (path, method = 'GET', body) => {
    const res = await fetch(`/api/sms${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(deviceId ? { 'X-Sms-Device': String(deviceId) } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Request failed');
    return data;
  }, [token, deviceId]);

  useEffect(() => {
    api('/me').then((me) => {
      setSetUp(!!me.url);
      if (!me.url) return;
      api('/status').then(track).then((s) => {
        showSim(s);
        setGate(s.gate);
        if (s.blast && s.blast.total) setProgress(s.blast);
      }).catch((err) => setMsg({ ok: false, text: err.message }));
    }).catch(() => setSetUp(false));
    api('/templates').then((d) => setTemplates({ ...d, loaded: true })).catch(() => {});
  }, [api, track, showSim]);

  // A request waiting for an admin: the /status check below picks up the decision.
  const waiting = !!(gate && gate.request && gate.request.status === 'pending');
  const needsApproval = !!(gate && !gate.ok && gate.number && !gate.kind); // unknown series, not approved today


  const running = !!(progress && progress.running); // declared before the effects below use it
  // Today's counts move live in every tab, also while another tab (another phone) sends.
  useEffect(() => {
    if (running || !setUp) return undefined;
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') api('/today').then(setToday).catch(() => {});
    }, 3000);
    return () => clearInterval(t);
  }, [running, setUp, api]);

  // The phone (app 2.3+) says its blast moved: { devices } are the agent's SMS phones that are that phone.
  const isMine = useCallback((d) => !deviceId || !d || !d.devices || d.devices.includes(deviceId), [deviceId]);

  // Not sending here: pick up a SIM changed on the phone, and a blast started on it from another tab.
  // Polled only while this tab is visible.
  useEffect(() => {
    if (running || !setUp) return undefined;
    const ask = () => {
      // Its gate too: a SIM put in, a series added by an admin.
      api('/status').then(track).then((s) => { showSim(s); setGate(s.gate); if (s.blast && s.blast.running) setProgress(s.blast); }).catch((err) => setOffline(err.message));
    };
    const t = setInterval(() => { if (document.visibilityState === 'visible') ask(); }, SIM_POLL_MS);
    const onBlast = (d) => { if (isMine(d)) ask(); };
    if (socket) { socket.on('call:sim-changed', ask); socket.on('call:sms-progress', onBlast); socket.on('call:sms-gate', ask); }
    return () => { clearInterval(t); if (socket) { socket.off('call:sim-changed', ask); socket.off('call:sms-progress', onBlast); socket.off('call:sms-gate', ask); } };
  }, [running, setUp, api, track, showSim, socket, isMine]);

  // While a blast runs, and until the SIM has reported its last numbers, follow it (each read
  // also saves the counts for the reports): at once when the phone says it moved, else every 3 s
  // (apps before 2.3, a lost event). The server writes only when the counts change.
  const settling = awaitingSim(progress);
  useEffect(() => {
    if (!running && !settling) return undefined;
    let asking = false; // one read at a time: replies can't arrive out of order
    let again = false; // the phone moved during a read: read once more after it
    let live = true;
    const read = () => {
      if (asking) { again = true; return; }
      asking = true;
      api('/blast').then(track).then(setProgress).catch(() => {}).finally(() => {
        asking = false;
        if (again && live) { again = false; read(); }
      });
    };
    const onBlast = (d) => { if (isMine(d)) read(); };
    const t = setInterval(read, 3000);
    const end = running ? null : setTimeout(() => clearInterval(t), SIM_WAIT_MS);
    if (socket) socket.on('call:sms-progress', onBlast);
    return () => { live = false; clearInterval(t); clearTimeout(end); if (socket) socket.off('call:sms-progress', onBlast); };
  }, [running, settling, api, track, socket, isMine]);

  const logLines = [
    ...((progress && progress.log) || []).map((l) => `${stamp(l.at)}: Sending ${l.to} ... ${l.status === 'sending' ? '' : l.status}`),
    ...notes,
  ];
  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [logLines.length, progress]);

  const numbers = parseNumbers(numbersText);
  const parts = smsParts(message);
  const simLabel = sim ? labelOf(sim) : "the phone's default SIM";

  const start = async () => {
    const ok = await confirm({
      title: 'Ready to send?',
      message: 'Check each line. Send unlocks when all are green.',
      confirmLabel: `Send ${numbers.length.toLocaleString()} SMS`,
      stacked: true,
      details: (
        <div className="sms-preview">
          <div className="sms-preview-box">{message}</div>
          <ul className="sms-checklist">
            <CheckRow label="Message" value={count(message.length, 'character')} note={`${parts} SMS per number`} />
            <CheckRow label="Recipients" value={count(numbers.length, 'number')} note="Do-not-call numbers are skipped">
              <details className="sms-check-more">
                <summary>Show numbers</summary>
                <div className="sms-preview-box numbers">{numbers.join('\n')}</div>
              </details>
            </CheckRow>
            <CheckRow label="Sending SIM" value={simLabel} />
            <SeriesRow api={api} socket={socket} />
            <CheckRow label="Estimated time" value={blastTime(numbers.length, delaySec)} note={`${count(numbers.length, 'number')} × ${delaySec} seconds`} />
          </ul>
        </div>
      ),
    });
    if (!ok) return;
    setBusy(true);
    setMsg(null);
    // Set aside while sending: leaving this tab now must not bring the message back to be sent twice.
    const keep = () => saveDraft(draftKey, { message, templateId, numbersText, delaySec });
    saveDraft(draftKey, { ...NO_DRAFT, delaySec });
    // Is the phone there? Checked on every send, before anything is queued.
    try {
      await api('/status');
    } catch (err) {
      keep();
      setNotes((n) => [...n, `${stamp(Date.now())}: Unreachable (${err.message})`]);
      setBusy(false);
      return;
    }
    try {
      const data = await api('/blast', 'POST', { numbers, message, delaySec, spreadsheetId: Number(spreadsheetId) || null, sheetId: Number(sheetId) || null });
      mine.current = true;
      setProgress(track(data));
      setNotes([]);
      setMessage('');
      setTemplateId('');
      setNumbersText('');
      const skipped = [data.skippedDnc ? `${data.skippedDnc} on the do-not-call list` : '', data.skippedInvalid ? `${data.skippedInvalid} invalid or repeated` : ''].filter(Boolean);
      setMsg(skipped.length ? { ok: true, text: `Skipped ${skipped.join(', ')}.` } : null); // the progress bar shows the rest
    } catch (err) {
      keep();
      setMsg({ ok: false, text: err.message });
      api('/gate').then(setGate).catch(() => {}); // e.g. the SIM changed on the phone
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    const left = progress ? Math.max(0, progress.total - progress.handed) : 0;
    if (!(await confirm({
      title: 'Cancel this blast?',
      message: `${count(left, 'number')} not sent yet won't be texted. Texts already sent can't be taken back.`,
      confirmLabel: 'Cancel blast',
      cancelLabel: 'Keep sending',
      danger: true,
    }))) return;
    setBusy(true);
    try {
      setProgress(track(await api('/blast', 'DELETE')));
    } catch (err) {
      setMsg({ ok: false, text: err.message });
    } finally {
      setBusy(false);
    }
  };

  // A picked template fills the message, read-only; "None" clears it for the agent's own text.
  const pickTemplate = (id) => {
    const t = templates.templates.find((x) => String(x.id) === id);
    setTemplateId(t ? id : '');
    setMessage(t ? t.body : '');
  };

  if (setUp === null) return <div className="softphone-tabbody softphone-sms"><Skeleton kind="form" /></div>;
  if (!setUp) {
    return (
      <div className="softphone-tabbody softphone-sms">
        <p className="softphone-empty">Set up SMS first: enter your phone's SMS login.</p>
        <button type="button" className="btn btn-sm btn-primary" onClick={onSetup}>Open SMS setup</button>
      </div>
    );
  }

  const done = progress ? progress.handed : 0;
  const total = progress ? progress.total : 0;
  return (
    <div className="softphone-tabbody softphone-sms">
      {picker}
      <div className="softphone-sms-from">
        {offline ? <span>Can't see the SIM: {offline}</span>
          : <>Sends from <b>{simLabel}</b><span> (change it on the phone's SMS Settings)</span></>}
      </div>

      <div className="softphone-sms-field">
        <label className="softphone-sms-label" htmlFor="sms-template">Template</label>
        <select id="sms-template" className="softphone-input softphone-sms-select" value={templateId} onChange={(e) => pickTemplate(e.target.value)} disabled={running}>
          <option value="">{templates.templates.length ? 'None: type my own message' : 'No templates for your campaigns yet'}</option>
          {templates.campaigns.map((c) => {
            const list = templates.templates.filter((t) => t.campaign_id === c.id);
            return list.length ? (
              <optgroup key={c.id} label={c.name}>
                {list.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </optgroup>
            ) : null;
          })}
        </select>
      </div>

      <div className="softphone-sms-field">
        <label className="softphone-sms-label" htmlFor="sms-message">{templateId ? 'Message (from the template)' : 'Message'}</label>
        <textarea
          id="sms-message"
          className={`softphone-input${templateId ? ' readonly' : ''}`}
          rows={4}
          ref={keepMinHeight}
          maxLength={MAX_MESSAGE}
          value={message}
          readOnly={!!templateId}
          onChange={(e) => setMessage(e.target.value)}
          placeholder="Type your message, or pick a template above"
        />
        <span className="softphone-sms-hint">{message.length} characters · {parts} SMS per number</span>
      </div>

      <div className="softphone-sms-field">
        <label className="softphone-sms-label" htmlFor="sms-numbers">Contact numbers</label>
        <textarea
          id="sms-numbers"
          className="softphone-input mono"
          rows={5}
          ref={keepMinHeight}
          value={numbersText}
          onChange={(e) => setNumbersText(e.target.value)}
          placeholder={'09171234567;\n09181234567;'}
        />
        <span className="softphone-sms-hint">{numbers.length} number{numbers.length === 1 ? '' : 's'} · separate with ; or a new line · repeats and invalid ones are skipped</span>
      </div>

      <div className="softphone-sms-field">
        <label className="softphone-sms-label" htmlFor="sms-delay">Delay between texts</label>
        <select id="sms-delay" className="softphone-input softphone-sms-delay" value={delaySec} onChange={(e) => setDelaySec(Number(e.target.value))} disabled={running}>
          {DELAYS.map((sec) => <option key={sec} value={sec}>{sec} seconds</option>)}
        </select>
        {numbers.length > 0 && (
          <span className="softphone-sms-hint">Estimated time: {blastTime(numbers.length, delaySec)} ({count(numbers.length, 'number')} × {delaySec} seconds)</span>
        )}
      </div>

      {msg && <div className={`softphone-sms-msg${msg.ok ? '' : ' error'}`}>{msg.text}</div>}

      {running && !mine.current && (
        <div className="softphone-sms-gate">
          This phone is already sending from another tab. To send at the same time, {picker ? 'pick a different phone above' : 'add another phone in ⚙ → SMS setup and pick it here'}.
        </div>
      )}

      {/* Unknown-series SIMs: the request is made in ⚙ → SMS setup; other refusals show after Send. */}
      {needsApproval && (
        <div className="softphone-sms-gate">
          {waiting ? `Waiting for an admin to approve sending from SIM ${gate.number} today…` : `SIM ${gate.number} is an unknown series. Request approval in ⚙ → SMS setup.`}
        </div>
      )}
      {gate && gate.ok && !gate.kind && <div className="softphone-sms-hint">SIM {gate.number}: approved for today.</div>}

      {running ? (
        <button type="button" className="softphone-call-btn hangup wide" onClick={stop} disabled={busy}>{busy ? 'Cancelling…' : 'Cancel'}</button>
      ) : (
        <button type="button" className="softphone-call-btn dial wide" onClick={start} disabled={busy || !numbers.length || !message.trim() || needsApproval}>
          {busy ? 'Checking the phone…' : `Send to ${numbers.length} number${numbers.length === 1 ? '' : 's'}`}
        </button>
      )}

      <div className={`softphone-sms-progress${running ? ' running' : ''}`}>
        {total > 0 && (
          <>
            <div className="softphone-sms-progress-top">
              <span>{running ? 'Sending…' : done >= total ? 'Done' : 'Cancelled'}</span>
              <span>{Math.min(done, total)} of {total}</span>
            </div>
            <div className="softphone-sms-bar"><div style={{ width: `${Math.round((Math.min(done, total) / total) * 100)}%` }} /></div>
          </>
        )}
        <div className="softphone-sms-stats">
          <div title="Numbers you sent to today"><b>{today.total}</b><span>Total today</span></div>
          <div className="sent"><b>{today.sent}</b><span>Sent today</span></div>
          <div className="failed"><b>{today.failed}</b><span>Failed today</span></div>
        </div>
      </div>

      <div className="softphone-sms-log" ref={logRef} role="log" aria-live="polite" aria-label="Live log">
        {logLines.length === 0 ? <span className="softphone-sms-hint">The live log shows each number as it sends.</span> : logLines.map((line, i) => (
          <div key={i} className={/failed$|: Unreachable/.test(line) ? 'bad' : / done$/.test(line) ? 'ok' : ''}>{line}</div>
        ))}
      </div>
    </div>
  );
}
