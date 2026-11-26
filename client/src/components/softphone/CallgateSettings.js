import React, { useState } from 'react';

// The agent's gateway phone running our Call Gateway app (gateway-app/): address + login
// shown on the app's screen. (The original CallGate app works too, without recording.)
// The password is never sent back; leaving it blank keeps the saved one.
// Saved url "http://192.168.1.50:8084" -> { ip: '192.168.1.50', port: '8084' }.
function splitUrl(url) {
  try {
    const u = new URL(url);
    return { ip: u.hostname, port: u.port || '8084' };
  } catch (e) {
    return { ip: '', port: '8084' };
  }
}

export default function CallgateSettings({ config, token, onSaved }) {
  const [ip, setIp] = useState(splitUrl(config.url).ip);
  const [port, setPort] = useState(splitUrl(config.url).port);
  const ipTrim = ip.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  const url = ipTrim ? `${ipTrim}:${port.trim() || '8084'}` : ''; // blank IP removes the phone
  const portOk = /^\d{1,5}$/.test(port.trim() || '8084') && Number(port.trim() || 8084) >= 1 && Number(port.trim() || 8084) <= 65535;
  const [username, setUsername] = useState(config.username);
  const [password, setPassword] = useState('');
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(''); // 'save' | 'check'

  const send = async (kind, path, method) => {
    setBusy(kind);
    setMsg(null);
    try {
      const res = await fetch(path, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ url, username, password }),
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
    const data = await send('save', '/api/auth/me/callgate', 'PUT');
    if (!data) return;
    setIp(splitUrl(data.url).ip);
    setPort(splitUrl(data.url).port);
    setPassword('');
    if (data.url && data.webhook !== 'ok') {
      setMsg({ ok: false, text: `Saved, but hang-ups on the phone won't end the softphone call: ${data.webhook}` });
    } else {
      setMsg({ ok: true, text: data.url ? 'Saved. Calls go out through your phone and are recorded there.' : 'Phone removed.' });
    }
    onSaved(data);
  };

  const check = async () => {
    const data = await send('check', '/api/auth/me/callgate/check', 'POST');
    if (!data) return;
    let recording = '';
    if (data.recordingReady === true) recording = ' Recording is ready.';
    else if (data.recordingReady === false) {
      recording = ' Recording is NOT ready: open the Call Gateway app and finish its setup checklist.';
    }
    setMsg({ ok: data.recordingReady !== false, text: `Phone reachable at ${data.url} and the login works.${recording}` });
  };

  return (
    <form className="softphone-callgate" onSubmit={save}>
      <div className="softphone-callgate-title">Gateway phone</div>
      <p className="softphone-callgate-hint">
        Open the <b>Call Gateway</b> app on your phone: its screen shows the address, username and password to enter here.
      </p>
      <div className="softphone-callgate-row">
        <label className="softphone-callgate-ip">
          Device IP
          <input className="softphone-input" value={ip} onChange={(e) => setIp(e.target.value)} placeholder="192.168.1.50" />
        </label>
        <label className="softphone-callgate-port">
          Port
          <input className="softphone-input" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value)} placeholder="8084" />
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
      <div className="softphone-callgate-actions">
        <button className="btn btn-sm btn-secondary" type="button" onClick={check} disabled={!!busy || !ipTrim || !portOk}>
          {busy === 'check' ? 'Checking…' : 'Check device'}
        </button>
        <button className="btn btn-sm btn-primary" type="submit" disabled={!!busy || !portOk}>{busy === 'save' ? 'Saving…' : 'Save'}</button>
      </div>
      {msg && <div className={`softphone-sms-msg${msg.ok ? '' : ' error'}`}>{msg.text}</div>}
    </form>
  );
}
