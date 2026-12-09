import React, { useEffect, useState } from 'react';

// The agent's gateway phone running our Call Gateway app (gateway-app/): address + login
// shown on the app's screen. (The original CallGate app works too, without recording.)
// The password is never sent back; leaving it blank keeps the saved one.
// kind 'call': the call login (app Home screen); 'sms': the SMS login (app's SMS page), its own port and password.
const KINDS = {
  call: { port: '8084', path: '/api/auth/me/callgate', title: 'Call setup', hint: <>For calls and recordings. Open the <b>Call Gateway</b> app on your phone: its Home screen shows the address, username and password to enter here.</> },
  sms: { port: '8086', path: '/api/sms/me', title: 'SMS setup', hint: <>For the SMS tab. Open the <b>Call Gateway</b> app's <b>SMS</b> page and switch SMS gateway on: it shows the address, username and password. This login is separate from the call one.</> },
};

// Saved url "http://192.168.1.50:8084" -> { ip: '192.168.1.50', port: '8084' }.
function splitUrl(url, defaultPort) {
  try {
    const u = new URL(url);
    return { ip: u.hostname, port: u.port || defaultPort };
  } catch (e) {
    return { ip: '', port: defaultPort };
  }
}

// "0917 111 2222" / "+639171112222" -> "09171112222" (to match a request's numbers).
const simDigits = (v) => String(v || '').replace(/\D/g, '').replace(/^63/, '0');

// SMS: deviceId = the phone being edited (X-Sms-Device); isNew = adding another phone;
// onUpdated: Check device changed the saved SIM numbers.
export default function CallgateSettings({ config, token, onSaved, onUpdated, kind = 'call', deviceId = null, isNew = false }) {
  const k = KINDS[kind];
  const [ip, setIp] = useState(splitUrl(config.url, k.port).ip);
  const [port, setPort] = useState(splitUrl(config.url, k.port).port);
  const ipTrim = ip.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  const portValue = port.trim() || k.port;
  const url = ipTrim ? `${ipTrim}:${portValue}` : ''; // blank IP removes the phone
  const portOk = /^\d{1,5}$/.test(portValue) && Number(portValue) >= 1 && Number(portValue) <= 65535;
  const [username, setUsername] = useState(config.username);
  const [password, setPassword] = useState('');
  // SMS only: the SIMs' own numbers, both optional (one SIM: fill just that one).
  const [sim1, setSim1] = useState(config.sim1 || '');
  const [sim2, setSim2] = useState(config.sim2 || '');
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(''); // 'save' | 'check' | 'request'
  // SMS: the agent's latest bad-series request today; one request covers SIM 1 and SIM 2 together.
  const [request, setRequest] = useState(null);
  const typedSims = [sim1, sim2].map(simDigits).filter(Boolean);
  const covered = !!request && !['rejected', 'revoked'].includes(request.status) && typedSims.length > 0
    && typedSims.every((n) => n === request.sim_number || n === request.sim_number2);
  const pending = covered && request.status === 'pending';
  useEffect(() => {
    if (kind !== 'sms') return undefined;
    const load = () => fetch('/api/sms/requests/mine', { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => r.json()).then((d) => setRequest(d.request || null)).catch(() => {});
    load();
    if (!pending) return undefined;
    const t = setInterval(load, 10000); // until an admin decides
    return () => clearInterval(t);
  }, [kind, token, pending]);

  const requestApproval = async () => {
    setBusy('request');
    setMsg(null);
    try {
      const res = await fetch('/api/sms/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ sim1, sim2 }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Request failed');
      if (data.request) setRequest(data.request);
      else setMsg({ ok: true, text: data.message }); // good series: nothing to approve
    } catch (err) {
      setMsg({ ok: false, text: err.message });
    } finally {
      setBusy('');
    }
  };

  const send = async (kind, path, method) => {
    setBusy(kind);
    setMsg(null);
    try {
      const res = await fetch(path, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(k === KINDS.sms && deviceId ? { 'X-Sms-Device': String(deviceId) } : {}) },
        body: JSON.stringify(k === KINDS.sms ? { url, username, password, sim1, sim2, new: isNew } : { url, username, password }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Request failed');
      return data;
    } catch (err) {
      setMsg({ ok: false, text: err.message });
      return null;
    } finally {
      setBusy('');
    }
  };

  const save = async (e) => {
    e.preventDefault();
    const data = await send('save', k.path, 'PUT');
    if (!data) return;
    setIp(splitUrl(data.url, k.port).ip);
    setPort(splitUrl(data.url, k.port).port);
    setPassword('');
    if (kind === 'sms') {
      setMsg({ ok: true, text: data.url ? 'Saved. This browser tab now sends SMS through this phone.' : 'Phone removed.' });
    } else if (data.url && data.webhook !== 'ok') {
      setMsg({ ok: false, text: `Saved, but hang-ups on the phone won't end the softphone call: ${data.webhook}` });
    } else {
      setMsg({ ok: true, text: data.url ? 'Saved. Calls go out through your phone and are recorded there.' : 'Phone removed.' });
    }
    onSaved(data);
  };

  const check = async () => {
    const data = await send('check', `${k.path}/check`, 'POST');
    if (!data) return;
    if (kind === 'sms') {
      const sims = (data.sims || []).map((s) => `SIM ${s.slot}${s.carrier ? ` · ${s.carrier}` : ''} · ${s.number || 'number unknown'}${s.sending ? ' (sends)' : ''}`);
      // The numbers the phone reads off its SIMs replace the ones here: the SIM card may have been
      // changed. Many SIMs don't store their number; then the typed one stays.
      // A slot with no SIM is cleared (only when the phone lists its SIMs: old Android lists none).
      const changed = [];
      for (const s of data.sims || []) {
        const n = simDigits(s.number);
        if (n.length !== 11) continue;
        if (s.slot === 1 && n !== simDigits(sim1)) { setSim1(n); changed.push(`Updated SIM 1 to ${n}`); }
        if (s.slot === 2 && n !== simDigits(sim2)) { setSim2(n); changed.push(`Updated SIM 2 to ${n}`); }
      }
      const listed = data.sims || [];
      if (listed.length) {
        if (sim1.trim() && !listed.some((s) => s.slot === 1)) { setSim1(''); changed.push('Cleared SIM 1 (no SIM in that slot)'); }
        if (sim2.trim() && !listed.some((s) => s.slot === 2)) { setSim2(''); changed.push('Cleared SIM 2 (no SIM in that slot)'); }
      }
      const isSaved = !isNew && data.url === config.url; // the server updated the saved phone
      const fill = changed.length ? `\n${changed.join('. ')}.${isSaved ? ' Saved.' : ' Click Save to keep it.'}` : '';
      setMsg({ ok: true, text: `SMS gateway reachable at ${data.url} and the login works.${sims.length ? `\n${sims.join('\n')}` : ''}${fill}` });
      if (data.saved && onUpdated) onUpdated();
      return;
    }
    let recording = '';
    if (data.recordingReady === true) recording = ' Recording is ready.';
    else if (data.recordingReady === false) {
      recording = ' Recording is NOT ready: open the Call Gateway app and finish its setup checklist.';
    }
    setMsg({ ok: data.recordingReady !== false, text: `Phone reachable at ${data.url} and the login works.${recording}` });
  };

  return (
    <form className="softphone-callgate" onSubmit={save}>
      <div className="softphone-callgate-title">{k.title}</div>
      <p className="softphone-callgate-hint">{k.hint}</p>
      <div className="softphone-callgate-row">
        <label className="softphone-callgate-ip">
          Device IP
          <input className="softphone-input" value={ip} onChange={(e) => setIp(e.target.value)} placeholder="192.168.1.50" />
        </label>
        <label className="softphone-callgate-port">
          Port
          <input className="softphone-input" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value)} placeholder={k.port} />
        </label>
      </div>
      {!portOk && <div className="softphone-sms-msg error">Port must be a number from 1 to 65535.</div>}
      <label>
        Username
        <input className="softphone-input" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
      </label>
      <label>
        Password
        <input
          className="softphone-input"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={config.hasPassword ? 'Saved (leave blank to keep)' : ''}
          autoComplete="new-password"
        />
      </label>
      {kind === 'sms' && (
        <div className="softphone-callgate-row">
          <label className="softphone-callgate-sim">
            SIM 1 number <span className="softphone-optional">(optional)</span>
            <input className="softphone-input" value={sim1} onChange={(e) => setSim1(e.target.value)} placeholder="09XXXXXXXXX" inputMode="tel" maxLength={20} />
          </label>
          <label className="softphone-callgate-sim">
            SIM 2 number <span className="softphone-optional">(optional)</span>
            <input className="softphone-input" value={sim2} onChange={(e) => setSim2(e.target.value)} placeholder="09XXXXXXXXX" inputMode="tel" maxLength={20} />
          </label>
        </div>
      )}
      {kind === 'sms' && (
        <p className="softphone-optional softphone-callgate-simhint">
          Leave a box blank when that slot has no SIM or no number. The SIM that sends needs its number here (unless Check device reads it).
        </p>
      )}
      <div className="softphone-callgate-actions">
        {kind === 'sms' && (
          <button className="btn btn-sm btn-secondary softphone-callgate-request" type="button" onClick={requestApproval} disabled={!!busy || !typedSims.length || covered}>
            {busy === 'request' ? 'Requesting…' : !covered ? 'Request' : pending ? 'Requested' : 'Approved'}
          </button>
        )}
        <button className="btn btn-sm btn-secondary" type="button" onClick={check} disabled={!!busy || !ipTrim || !portOk}>
          {busy === 'check' ? 'Checking…' : 'Check device'}
        </button>
        <button className="btn btn-sm btn-primary" type="submit" disabled={!!busy || !portOk}>{busy === 'save' ? 'Saving…' : 'Save'}</button>
      </div>
      {msg && <div className={`softphone-sms-msg${msg.ok ? '' : ' error'}`}>{msg.text}</div>}
    </form>
  );
}
