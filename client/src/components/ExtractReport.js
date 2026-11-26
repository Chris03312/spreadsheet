import React, { useEffect, useState } from 'react';
import { Download, Loader2, Search, Save, Trash2 } from 'lucide-react';
import { downloadSheetAsExcel } from '../lib/excelExport';

const MATCH_KEY = 'extract-match';
const pickable = (h) => h && h.trim();
const key = (v) => String(v || '').replace(/[\s ]+/g, ' ').trim().toLowerCase();
const defaultRequired = (list) => list.find((h) => /dialing\s*time/i.test(h)) || list[0] || '';

// Extract to Excel: every tab of every spreadsheet in a campaign whose name
// contains a word (default HARDPHONE), only rows with a value in one column
// (default Dialing Time), with the columns you tick. Options can be saved by
// name (shared by all admins) so the columns don't have to be ticked again.
export default function ExtractReport({ headers }) {
  const [campaigns, setCampaigns] = useState([]);
  const [campaignId, setCampaignId] = useState('');
  const [match, setMatch] = useState(() => {
    try { return localStorage.getItem(MATCH_KEY) || 'HARDPHONE'; } catch (e) { return 'HARDPHONE'; }
  });
  const [found, setFound] = useState(null); // { spreadsheets, tabs, headers }
  const [chosen, setChosen] = useState([]);
  const [required, setRequired] = useState('');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState(null);
  const [presets, setPresets] = useState([]);
  const [presetName, setPresetName] = useState('');
  const [from, setFrom] = useState(''); // optional: only rows whose required cell was saved in this range
  const [to, setTo] = useState('');

  useEffect(() => {
    fetch('/api/campaigns', { headers })
      .then((r) => r.json())
      .then((data) => setCampaigns(Array.isArray(data) ? data : []))
      .catch(() => {});
    fetch('/api/reports/extract/presets', { headers })
      .then((r) => r.json())
      .then((data) => setPresets(Array.isArray(data) ? data : []))
      .catch(() => {});
  }, [headers]);

  const query = (cid = campaignId, word = match.trim()) => `campaign_id=${cid}&match=${encodeURIComponent(word)}`;

  // preset: a saved report to restore (its campaign, word, required column and columns).
  const findColumns = async (preset) => {
    const word = preset ? preset.match : match.trim();
    setBusy('find');
    setMsg(null);
    setFound(null);
    try { localStorage.setItem(MATCH_KEY, word); } catch (e) { /* storage off */ }
    try {
      const res = await fetch(`/api/reports/extract/headers?${preset ? query(preset.campaignId, word) : query()}`, { headers });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to read the spreadsheets.');
      const list = (data.headers || []).filter(pickable);
      setFound({ ...data, headers: list });
      if (preset) {
        // Match saved names to today's headers (spelling and case can differ between files).
        const byKey = new Map(list.map((h) => [key(h), h]));
        const cols = preset.columns.map((c) => byKey.get(key(c))).filter(Boolean);
        const missing = preset.columns.length - cols.length;
        setChosen(cols);
        setRequired(byKey.get(key(preset.required)) || defaultRequired(list));
        if (missing) setMsg({ type: 'error', text: `${missing} saved column${missing === 1 ? ' is' : 's are'} not in these spreadsheets any more.` });
      } else {
        setChosen(list);
        setRequired(defaultRequired(list));
      }
      if (!data.spreadsheets) setMsg({ type: 'error', text: `No spreadsheet in this campaign has "${word}" in its name.` });
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
    } finally {
      setBusy('');
    }
  };

  const extract = async () => {
    setBusy('extract');
    setMsg(null);
    try {
      const params = `${query()}&require=${encodeURIComponent(required)}&columns=${encodeURIComponent(chosen.join('|'))}`
        + `${from ? `&from=${from}` : ''}${to ? `&to=${to}` : ''}`;
      const res = await fetch(`/api/reports/extract?${params}`, { headers });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to build the extract.');
      if (!data.rows.length) {
        setMsg({ type: 'error', text: `No rows have a value in "${required}".` });
        return;
      }
      const campaign = campaigns.find((c) => String(c.id) === String(campaignId));
      const stamp = new Date().toISOString().slice(0, 10);
      await downloadSheetAsExcel([data.columns, ...data.rows], 'Extract', `${match.trim()} ${campaign ? campaign.name : ''} ${stamp}`.trim());
      setMsg({ type: 'success', text: `Downloaded ${data.rows.length} row${data.rows.length === 1 ? '' : 's'}.` });
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
    } finally {
      setBusy('');
    }
  };

  const savePresets = async (list, okText) => {
    const res = await fetch('/api/reports/extract/presets', { method: 'PUT', headers, body: JSON.stringify(list) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMsg({ type: 'error', text: data.error || 'Failed to save.' });
      return false;
    }
    setPresets(data);
    setMsg({ type: 'success', text: okText });
    return true;
  };

  const savePreset = () => {
    const name = presetName.trim();
    const preset = { name, campaignId: Number(campaignId), match: match.trim(), required, columns: chosen };
    // Same name = update it.
    savePresets([...presets.filter((p) => p.name !== name), preset], `Saved "${name}". Pick it from Saved reports next time.`);
  };

  const deletePreset = async () => {
    if (await savePresets(presets.filter((p) => p.name !== presetName), `Deleted "${presetName}".`)) setPresetName('');
  };

  const usePreset = (name) => {
    const preset = presets.find((p) => p.name === name);
    if (!preset) return;
    setPresetName(preset.name);
    setCampaignId(String(preset.campaignId || ''));
    setMatch(preset.match);
    findColumns(preset);
  };

  const toggle = (h) => setChosen((list) => (list.includes(h) ? list.filter((x) => x !== h) : [...list, h]));
  const isSaved = presets.some((p) => p.name === presetName.trim());

  return (
    <div className="extract-report">
      <p className="page-subtitle">
        Rows from every tab of the campaign&apos;s spreadsheets whose name contains the word, keeping only rows
        with a value in the chosen column. Spreadsheet, Tab and Row are added so you can trace each row.
      </p>
      {msg && <div className={msg.type === 'error' ? 'error-msg' : 'success-msg'}>{msg.text}</div>}
      {presets.length > 0 && (
        <div className="extract-controls">
          <select value="" onChange={(e) => usePreset(e.target.value)} aria-label="Saved reports">
            <option value="">Saved reports…</option>
            {presets.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
          </select>
          {presets.some((p) => p.name === presetName) && (
            <button className="btn btn-sm btn-secondary" onClick={deletePreset} title="Delete this saved report">
              <Trash2 size={14} /> Delete &quot;{presetName}&quot;
            </button>
          )}
        </div>
      )}

      <div className="extract-steps">
        <section className="extract-card">
          <h3>1. Which spreadsheets</h3>
          <select value={campaignId} onChange={(e) => { setCampaignId(e.target.value); setFound(null); }} aria-label="Campaign">
            <option value="">Choose a campaign…</option>
            {campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <input value={match} onChange={(e) => { setMatch(e.target.value); setFound(null); }} placeholder="Name contains, e.g. HARDPHONE" aria-label="Spreadsheet name contains" />
          <button className="btn btn-sm btn-secondary" onClick={() => findColumns()} disabled={!campaignId || !match.trim() || !!busy}>
            {busy === 'find' ? <Loader2 size={14} className="spin" /> : <Search size={14} />} Find columns
          </button>
          {found && found.headers.length > 0 && (
            <>
              <p className="extract-found">
                {found.spreadsheets} spreadsheet{found.spreadsheets === 1 ? '' : 's'}, {found.tabs} tab{found.tabs === 1 ? '' : 's'}.
              </p>
              <label className="extract-required">
                Only rows with a value in
                <select value={required} onChange={(e) => setRequired(e.target.value)}>
                  {found.headers.map((h) => <option key={h} value={h}>{h}</option>)}
                </select>
              </label>
              <div className="extract-dates">
                <label>Filled from<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
                <label>to<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
              </div>
              <p className="extract-found">Dates are optional: they keep rows whose &quot;{required}&quot; was filled in that range.</p>
            </>
          )}
        </section>

        {found && found.headers.length > 0 && (
          <section className="extract-card wide">
            <div className="extract-columns-head">
              <h3>2. Columns in the report</h3>
              <button className="btn btn-sm btn-secondary" onClick={() => setChosen(found.headers)}>All</button>
              <button className="btn btn-sm btn-secondary" onClick={() => setChosen([])}>None</button>
            </div>
            <div className="extract-columns">
              {found.headers.map((h) => (
                <label key={h}><input type="checkbox" checked={chosen.includes(h)} onChange={() => toggle(h)} /> {h}</label>
              ))}
            </div>
            <div className="extract-controls">
              <button className="btn btn-primary" onClick={extract} disabled={!chosen.length || !required || !!busy}>
                {busy === 'extract' ? <Loader2 size={14} className="spin" /> : <Download size={14} />} Download Excel
              </button>
              <input value={presetName} onChange={(e) => setPresetName(e.target.value)} placeholder="Name, e.g. Daily HARDPHONE" aria-label="Saved report name" maxLength={80} />
              <button className="btn btn-sm btn-secondary" onClick={savePreset} disabled={!presetName.trim() || !chosen.length || !required || !campaignId}>
                <Save size={14} /> {isSaved ? 'Update saved' : 'Save these options'}
              </button>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
