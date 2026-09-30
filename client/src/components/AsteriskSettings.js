import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Save, Terminal, Copy, Download, Plus, Trash2,
  Loader2, Wifi, AlertTriangle, CheckCircle2
} from 'lucide-react';
import AgentReports from './AgentReports';
import GoipStatus from './admin/GoipStatus';
import { generateFiles, buildDeployScript, ariHost } from '../lib/asteriskConfig';
import { saveBlob } from '../lib/format';


// ---- Component -------------------------------------------------------------

const FILE_LABELS = [
  { key: 'ari', label: 'ari.conf', desc: 'ARI REST Interface — enable + credentials' },
  { key: 'http', label: 'http.conf', desc: 'ARI on port 8088 + HTTPS/WSS on 8089 for the browser phones' },
  { key: 'websocket', label: 'res_http_websocket.conf', desc: 'WebSocket support for WebRTC' },
  { key: 'rtp', label: 'rtp.conf', desc: 'Call audio ports (UDP 10000–20000) + ICE for WebRTC' },
  { key: 'transport', label: 'pjsip_softphone_transport.conf', desc: 'SIP transports: UDP 5060 for GOIPs, WSS for browsers' },
  { key: 'dialplan', label: 'extensions_softphone.conf', desc: 'Dialplan: agent-to-agent, PH mobiles (09… / +639…) via GOIP one gateway at a time, inbound GSM → app' },
  { key: 'pjsip', label: 'pjsip_softphone.conf', desc: 'SIP endpoints: one WebRTC browser phone per agent + one trunk per GOIP gateway' },
];

export default function AsteriskSettings({ headers }) {
  const [config, setConfig] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const [msg, setMsg] = useState(null);
  const [deployScript, setDeployScript] = useState('');
  const [copied, setCopied] = useState(false);
  const [activeFile, setActiveFile] = useState('ari');
  const [autosaving, setAutosaving] = useState(false);
  const [ariHealth, setAriHealth] = useState(null);
  const dirtyRef = useRef(false);
  const autosaveTimer = useRef(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/asterisk-config', { headers });
      const data = await res.json();
      if (res.ok) {
        setConfig(data);
      } else {
        setMsg({ type: 'error', text: data.error || 'Failed to load config.' });
      }
    } catch (err) {
      setMsg({ type: 'error', text: 'Failed to load config.' });
    } finally {
      setLoading(false);
    }
  }, [headers]);

  useEffect(() => { load(); }, [load]);

  // Fetch ARI connection health (light touch, no auth needed).
  useEffect(() => {
    let cancelled = false;
    fetch('/api/health')
      .then((r) => r.json())
      .then((d) => { if (!cancelled) setAriHealth(d); })
      .catch(() => { if (!cancelled) setAriHealth(null); });
    return () => { cancelled = true; };
  }, []);

  // Auto-save any config change (e.g. adding/editing a GOIP) shortly after the
  // user stops typing, so edits survive a refresh without needing the bottom button.
  useEffect(() => {
    if (!dirtyRef.current || !config) return;
    setAutosaving(true);
    if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
    autosaveTimer.current = setTimeout(() => {
      fetch('/api/admin/asterisk-config', {
        method: 'PUT',
        headers,
        body: JSON.stringify(config),
      })
        .then((res) => res.json())
        .then((data) => {
          if (!data || data.error) setMsg({ type: 'error', text: (data && data.error) || 'Auto-save failed.' });
        })
        .catch(() => setMsg({ type: 'error', text: 'Auto-save failed.' }))
        .finally(() => setAutosaving(false));
    }, 1200);
    return () => { if (autosaveTimer.current) clearTimeout(autosaveTimer.current); };
  }, [config, headers]);


  // All edits go through here so autosave knows the admin changed something.
  const edit = (fn) => {
    dirtyRef.current = true;
    setConfig(fn);
  };

  const updateConnection = (field, value) => {
    edit((prev) => ({ ...prev, connection: { ...prev.connection, [field]: value } }));
  };

  const updateGoip = (idx, field, value) => {
    edit((prev) => {
      const goips = [...(prev.goips || [prev.goip].filter(Boolean))];
      if (!goips[idx]) goips[idx] = {};
      goips[idx] = { ...goips[idx], [field]: value };
      return { ...prev, goips };
    });
  };

  const addGoip = () => {
    edit((prev) => {
      const goips = [...(prev.goips || [prev.goip].filter(Boolean))];
      goips.push({
        enabled: false,
        trunkName: `goip-trunk-${goips.length + 1}`,
        username: `goip${goips.length + 1}`,
        password: '',
        ip: '',
        simSlots: 4,
        webUser: '',
        webPassword: '',
      });
      return { ...prev, goips };
    });
  };

  const removeGoip = (idx) => {
    edit((prev) => {
      const goips = [...(prev.goips || [prev.goip].filter(Boolean))];
      goips.splice(idx, 1);
      return { ...prev, goips };
    });
  };

  const saveConfig = async () => {
    setSaving(true);
    setMsg(null);
    try {
      const res = await fetch('/api/admin/asterisk-config', {
        method: 'PUT',
        headers,
        body: JSON.stringify(config),
      });
      const data = await res.json();
      if (res.ok) {
        setMsg({ type: 'success', text: data.note || 'Config saved.' });
      } else {
        setMsg({ type: 'error', text: data.error || 'Failed to save config.' });
      }
    } catch (err) {
      setMsg({ type: 'error', text: 'Failed to save config.' });
    } finally {
      setSaving(false);
    }
  };

  const testConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await fetch('/api/admin/asterisk-config/test', {
        method: 'POST',
        headers,
        body: JSON.stringify(config.connection),
      });
      const data = await res.json();
      setTestResult(data);
    } catch (err) {
      setTestResult({ ok: false, message: 'Could not reach the test endpoint.' });
    } finally {
      setTesting(false);
    }
  };

  const generateScript = () => {
    setDeployScript(buildDeployScript(config));
    setCopied(false);
  };

  const copyScript = async () => {
    try {
      await navigator.clipboard.writeText(deployScript);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      setMsg({ type: 'error', text: 'Copy failed — select the text manually.' });
    }
  };

  const downloadScript = () => saveBlob(new Blob([deployScript], { type: 'text/plain' }), 'deploy-asterisk.sh');

  if (loading) {
    return <p style={{ color: 'var(--text-muted)' }}>Loading Asterisk configuration...</p>;
  }

  if (!config) {
    return <p style={{ color: 'var(--text-muted)' }}>Unable to load configuration.</p>;
  }

  const { connection, agents } = config;
  const goips = Array.isArray(config.goips)
    ? config.goips
    : (config.goip ? [config.goip] : []);
  const host = ariHost(connection);
  const isLocalHost = !host || host === '127.0.0.1' || host === 'localhost';
  const shownFiles = generateFiles(connection, agents, goips);


  return (
    <div className="asterisk-settings">
      <p className="page-subtitle">
        Edit the Asterisk configuration here, then generate a deploy script to run on
        the Asterisk server{host ? ` (${host})` : ''} over SSH. Save first so your edits persist.
      </p>

      {msg && (
        <div className={msg.type === 'error' ? 'error-msg' : 'success-msg'}>{msg.text}</div>
      )}

      {/* ---- Connection ---- */}
      <div className="asterisk-block">
        <h4 className="asterisk-block-title">ARI Connection</h4>
        <div className="asterisk-conn-grid">
          <div className="form-group">
            <label>ARI URL</label>
            <input
              type="text"
              value={connection.ariUrl || ''}
              onChange={(e) => updateConnection('ariUrl', e.target.value)}
              placeholder="http://asterisk-server-ip:8088"
            />
          </div>
          <div className="form-group">
            <label>ARI User</label>
            <input
              type="text"
              value={connection.ariUser || ''}
              onChange={(e) => updateConnection('ariUser', e.target.value)}
              placeholder="ARI username"
            />
          </div>
          <div className="form-group">
            <label>ARI Password</label>
            <input
              type="password"
              value={connection.ariPassword || ''}
              onChange={(e) => updateConnection('ariPassword', e.target.value)}
              placeholder="ARI password"
            />
          </div>
          <div className="form-group">
            <label>Dialplan Context</label>
            <input
              type="text"
              value={connection.ariContext || ''}
              onChange={(e) => updateConnection('ariContext', e.target.value)}
              placeholder="softphone-app"
            />
          </div>
        </div>
        <div className="asterisk-actions-row">
          <button className="btn btn-sm btn-secondary" onClick={testConnection} disabled={testing}>
            {testing ? <Loader2 size={14} className="spin" /> : <Wifi size={14} />} Test Connection
          </button>
          {testResult && (
            <span className={`test-result ${testResult.ok ? 'ok' : 'fail'}`}>
              {testResult.ok ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
              {testResult.message}
            </span>
          )}
        </div>
      </div>

      {/* ---- Agent extensions ---- */}
      <div className="asterisk-block">
        <h4 className="asterisk-block-title">Agent SIP Extensions</h4>
        <p className="page-subtitle">
          Every user with an extension (set on the Users tab) gets a browser phone.
          After adding or changing extensions, generate and run the deploy script again.
        </p>
        {agents.length === 0 ? (
          <p className="page-subtitle">No agent has an extension yet.</p>
        ) : (
          <div className="asterisk-agents">
            {agents.map((ag) => (
              <div className="asterisk-agent-row" key={ag.extension}>
                <span className="asterisk-agent-ext">{ag.extension}</span>
                <span>{ag.name}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ---- GOIP GSM gateways ---- */}
      <div className="asterisk-block">
        <div className="asterisk-block-header">
          <h4 className="asterisk-block-title">GOIP GSM Gateways</h4>
          <button className="btn btn-sm btn-secondary" onClick={addGoip}>
            <Plus size={13} /> Add GOIP
          </button>
        </div>
        <p className="page-subtitle">
          GOIP gateways place calls through GSM SIM cards. Each one registers to Asterisk as
          its own SIP trunk — more gateways means more concurrent SIM slots for the agency.
          Outbound numbers route through all enabled gateways; inbound GSM calls ring the softphone.
        </p>

        {goips.length === 0 && (
          <p className="page-subtitle">No GOIP gateways configured yet.</p>
        )}

        {goips.map((goip, i) => (
          <div className="asterisk-goip-card" key={i}>
            <div className="asterisk-block-header">
              <h5 className="asterisk-block-title">
                GOIP {i + 1}
                {goip.trunkName ? ` — ${goip.trunkName}` : ''}
              </h5>
              <div className="asterisk-goip-actions">
                <label className="asterisk-toggle">
                  <input
                    type="checkbox"
                    checked={!!goip.enabled}
                    onChange={(e) => updateGoip(i, 'enabled', e.target.checked)}
                  />
                  <span>{goip.enabled ? 'Enabled' : 'Disabled'}</span>
                </label>
                <button className="btn btn-sm btn-danger" onClick={() => removeGoip(i)} title="Remove this GOIP">
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
            <div className="asterisk-conn-grid">
              <div className="form-group">
                <label>GOIP IP Address</label>
                <input
                  type="text"
                  value={goip.ip || ''}
                  onChange={(e) => updateGoip(i, 'ip', e.target.value)}
                  placeholder="Gateway IP address"
                  disabled={!goip.enabled}
                />
              </div>
              <div className="form-group">
                <label>Trunk / Endpoint Name</label>
                <input
                  type="text"
                  value={goip.trunkName || ''}
                  onChange={(e) => updateGoip(i, 'trunkName', e.target.value)}
                  placeholder="Unique trunk name"
                  disabled={!goip.enabled}
                />
              </div>
              <div className="form-group">
                <label>Register Username</label>
                <input
                  type="text"
                  value={goip.username || ''}
                  onChange={(e) => updateGoip(i, 'username', e.target.value)}
                  placeholder="SIP register username"
                  disabled={!goip.enabled}
                />
              </div>
              <div className="form-group">
                <label>Register Password</label>
                <input
                  type="password"
                  value={goip.password || ''}
                  onChange={(e) => updateGoip(i, 'password', e.target.value)}
                  placeholder="GOIP SIP password"
                  disabled={!goip.enabled}
                />
              </div>
              <div className="form-group">
                <label>SIM Slots</label>
                <input
                  type="number"
                  min="1"
                  max="32"
                  value={goip.simSlots || 4}
                  onChange={(e) => updateGoip(i, 'simSlots', parseInt(e.target.value, 10) || 1)}
                  disabled={!goip.enabled}
                />
              </div>
            </div>
            <div className="asterisk-conn-grid goip-web-row">
              <div className="form-group">
                <label>GOIP Web Username <span className="optional-tag">for SIM status</span></label>
                <input
                  type="text"
                  value={goip.webUser || ''}
                  onChange={(e) => updateGoip(i, 'webUser', e.target.value)}
                  placeholder="Web UI username"
                  disabled={!goip.enabled}
                />
              </div>
              <div className="form-group">
                <label>GOIP Web Password <span className="optional-tag">for SIM status</span></label>
                <input
                  type="password"
                  value={goip.webPassword || ''}
                  onChange={(e) => updateGoip(i, 'webPassword', e.target.value)}
                  placeholder="Web UI password"
                  disabled={!goip.enabled}
                />
              </div>
            </div>
          </div>
        ))}

        <p className="page-subtitle">
          On each device: register to Asterisk at <code>{isLocalHost ? window.location.hostname : host}</code> (port 5060) with the username/password
          above, codecs G.711 u-law/a-law only, and Trunk Gateway mode. The deploy script writes
          one endpoint + identify-by-IP per GOIP and the <code>from-goip</code> inbound routing.
        </p>
      </div>

      {/* ---- ARI / system health ---- */}
      {ariHealth && (
        <div className="asterisk-block">
          <div className="asterisk-block-header">
            <h4 className="asterisk-block-title">System Health</h4>
            <span className={`ari-health-chip${ariHealth.ari.connected ? ' ok' : ' warn'}`}>
              ARI: {ariHealth.ari.connected ? 'Connected' : 'Disconnected'}
            </span>
          </div>
          <p className="page-subtitle">
            Server status: {ariHealth.status} · uptime {Math.floor(ariHealth.uptime / 60)}m
          </p>
        </div>
      )}

      <GoipStatus headers={headers} />

      {/* ---- Agent report ---- */}
      <AgentReports headers={headers} />

      {/* ---- Config files ---- */}
      <div className="asterisk-block">
        <div className="asterisk-block-header">
          <h4 className="asterisk-block-title">Config Files</h4>
        </div>

        <div className="asterisk-file-tabs">
          {FILE_LABELS.map((f) => (
            <button
              key={f.key}
              className={`asterisk-file-tab${activeFile === f.key ? ' active' : ''}`}
              onClick={() => setActiveFile(f.key)}
              title={f.desc}
            >
              {f.label}
            </button>
          ))}
        </div>

        {FILE_LABELS.filter((f) => f.key === activeFile).map((f) => (
          <div key={f.key} className="asterisk-file-editor">
            <div className="asterisk-file-desc">{f.desc}</div>
            <textarea
              className="asterisk-file-textarea"
              value={shownFiles[f.key] || ''}
              readOnly
              spellCheck={false}
              rows={14}
            />
          </div>
        ))}
      </div>

      {/* ---- Save ---- */}
      <div className="asterisk-actions-row">
        <span className={`asterisk-autosave${autosaving ? ' active' : ''}`}>
          {autosaving && <Loader2 size={13} className="spin" />}
          {autosaving ? 'Saving…' : 'Changes save automatically'}
        </span>
        <button className="btn btn-primary" onClick={saveConfig} disabled={saving}>
          {saving ? <Loader2 size={15} className="spin" /> : <Save size={15} />} Save Config
        </button>
      </div>

      {/* ---- Deploy script ---- */}
      <div className="asterisk-block">
        <div className="asterisk-block-header">
          <h4 className="asterisk-block-title">Deploy to Asterisk Server</h4>
          <button className="btn btn-sm btn-secondary" onClick={generateScript}>
            <Terminal size={13} /> Generate SSH Deploy Script
          </button>
        </div>
        <p className="page-subtitle">
          Generates a single bash script containing every config file above. Copy it to
          the Asterisk server{isLocalHost ? '' : ` (${host})`} and run it with <code>sudo bash deploy-asterisk.sh</code>.
          It installs Asterisk if needed, creates the phone certificate, writes the config files and restarts Asterisk.
        </p>
        {deployScript && (
          <div className="asterisk-script-wrap">
            <div className="asterisk-script-actions">
              <button className="btn btn-sm btn-secondary" onClick={copyScript}>
                <Copy size={13} /> {copied ? 'Copied!' : 'Copy Script'}
              </button>
              <button className="btn btn-sm btn-secondary" onClick={downloadScript}>
                <Download size={13} /> Download deploy.sh
              </button>
            </div>
            <pre className="asterisk-script">{deployScript}</pre>
          </div>
        )}
      </div>
    </div>
  );
}