import React, { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, Download, GripVertical, Loader2, Search, Save, Trash2 } from 'lucide-react';
import { downloadSheetAsExcel } from '../lib/excelExport';

const pickable = (h) => h && h.trim();
const key = (v) => String(v || '').replace(/[\s ]+/g, ' ').trim().toLowerCase();
const defaultRequired = (list) => list.find((h) => /dialing\s*time/i.test(h)) || list[0] || '';

// Extract to Excel: the ticked tabs of a campaign's spreadsheets (optionally only
// those uploaded between two dates), only rows with a value in one column
// (default Dialing Time), with the columns you tick. Options can be saved by
// name (shared by all admins) so the columns don't have to be ticked again.
export default function ExtractReport({ headers }) {
  const [campaigns, setCampaigns] = useState([]);
  const [campaignId, setCampaignId] = useState('');
  const [upFrom, setUpFrom] = useState(''); // only spreadsheets uploaded from / to these days
  const [upTo, setUpTo] = useState('');
  const [found, setFound] = useState(null); // { spreadsheets, tabs, headers, list: [{ id, name, tabs: [{ id, name }] }] }
  const [picked, setPicked] = useState(new Set()); // tab (sheet) ids in the report
  const [tabWord, setTabWord] = useState(''); // e.g. MEC: tick only tabs whose name contains it
  const [chosen, setChosen] = useState([]);
  const [required, setRequired] = useState('');
  const [dragCol, setDragCol] = useState(null); // column being dragged in the order list
  const [arranged, setArranged] = useState(false); // false: columns follow the ticked tabs' order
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

  const query = (cid = campaignId) => `campaign_id=${cid}${upFrom ? `&uploaded_from=${upFrom}` : ''}${upTo ? `&uploaded_to=${upTo}` : ''}`;

  // Ticks a preset's columns in its saved order (and its required column) on `list`.
  // Names are matched to today's headers: spelling and case can differ between files.
  const applyPreset = (preset, list) => {
    const byKey = new Map(list.map((h) => [key(h), h]));
    const cols = preset.columns.map((c) => byKey.get(key(c))).filter(Boolean);
    const missing = preset.columns.length - cols.length;
    setChosen(cols);
    setArranged(true);
    setRequired(byKey.get(key(preset.required)) || defaultRequired(list));
    setMsg(missing
      ? { type: 'error', text: `${missing} column${missing === 1 ? '' : 's'} of "${preset.name}" ${missing === 1 ? 'is' : 'are'} not in these spreadsheets.` }
      : { type: 'success', text: `Applied "${preset.name}".` });
  };

  // preset: a saved report to restore (its campaign, required column and columns).
  const findColumns = async (preset) => {
    setBusy('find');
    setMsg(null);
    setFound(null);
    try {
      const res = await fetch(`/api/reports/extract/headers?${query(preset ? preset.campaignId : campaignId)}`, { headers });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to read the spreadsheets.');
      const list = (data.headers || []).filter(pickable);
      setFound({ ...data, headers: list });
      setPicked(new Set()); // nothing ticked: the user picks the spreadsheets and tabs
      setTabWord('');
      if (preset) applyPreset(preset, list);
      else {
        setChosen(list);
        setArranged(false);
        setRequired(defaultRequired(list));
      }
      if (!data.spreadsheets) setMsg({ type: 'error', text: upFrom || upTo ? 'No spreadsheets with data were uploaded to this campaign on those dates.' : 'This campaign has no spreadsheets with data.' });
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
      const params = `${query()}&require=${encodeURIComponent(requiredShown)}&columns=${encodeURIComponent(columns.join('|'))}`
        + `${from ? `&from=${from}` : ''}${to ? `&to=${to}` : ''}`
        + (picked.size < allTabIds.length ? `&sheets=${[...picked].join(',')}` : '');
      const res = await fetch(`/api/reports/extract?${params}`, { headers });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to build the extract.');
      if (!data.rows.length) {
        setMsg({ type: 'error', text: `No rows have a value in "${requiredShown}".` });
        return;
      }
      const campaign = campaigns.find((c) => String(c.id) === String(campaignId));
      const stamp = new Date().toISOString().slice(0, 10);
      await downloadSheetAsExcel([data.columns, ...data.rows], 'Extract', `Extract ${campaign ? campaign.name : ''} ${stamp}`.replace(/\s+/g, ' '));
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
    const preset = { name, campaignId: Number(campaignId), required: requiredShown, columns };
    // Same name = update it.
    savePresets([...presets.filter((p) => p.name !== name), preset], `Saved "${name}". Pick it from Column presets next time.`);
  };

  const deletePreset = async () => {
    if (await savePresets(presets.filter((p) => p.name !== presetName), `Deleted "${presetName}".`)) setPresetName('');
  };

  const usePreset = (name) => {
    const preset = presets.find((p) => p.name === name);
    if (!preset) return;
    setPresetName(preset.name);
    // A list is open: only tick and arrange its columns. Otherwise open the preset's campaign first.
    if (found) { applyPreset(preset, found.headers); return; }
    setCampaignId(String(preset.campaignId || ''));
    findColumns(preset);
  };

  const allTabIds = found && found.list ? found.list.flatMap((sp) => sp.tabs.map((t) => t.id)) : [];
  // Columns of the ticked tabs, left to right as in the spreadsheet (first ticked tab
  // first, then new names from the next tabs), spelled as in found.headers.
  const spelling = new Map((found ? found.headers : []).map((h) => [key(h), h]));
  const shown = [...new Set((found && found.list ? found.list : [])
    .flatMap((sp) => sp.tabs.filter((t) => picked.has(t.id)).flatMap((t) => t.headers.map((h) => spelling.get(key(h)))))
    .filter(Boolean))];
  const tickedKeys = new Set(shown.map(key));
  // Until the user arranges them (drag, arrows, a preset), ticked columns keep the spreadsheet's order.
  const columns = arranged ? chosen.filter((h) => tickedKeys.has(key(h))) : shown.filter((h) => chosen.includes(h));
  const requiredShown = shown.includes(required) ? required : defaultRequired(shown);
  // ids: one tab, or every tab of a spreadsheet (ticked together).
  const toggleTabs = (ids, on) => setPicked((prev) => {
    const next = new Set(prev);
    ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
    return next;
  });
  // Tick only the tabs whose name contains the word (none when empty), in every spreadsheet.
  const pickByTabName = (word) => {
    setTabWord(word);
    const w = word.trim().toLowerCase();
    setPicked(new Set((found && found.list ? found.list : [])
      .flatMap((sp) => sp.tabs.filter((t) => w && t.name.toLowerCase().includes(w)).map((t) => t.id))));
  };
  // Moves column `h` to where `target` is in the report order.
  const moveCol = (h, target) => {
    setChosen((prev) => {
      // First move: start from the order on screen.
      const list = arranged ? prev : [...columns, ...prev.filter((x) => !columns.includes(x))];
      if (h === target || !list.includes(target)) return list;
      const rest = list.filter((x) => x !== h);
      const at = rest.indexOf(target) + (list.indexOf(h) < list.indexOf(target) ? 1 : 0);
      return [...rest.slice(0, at), h, ...rest.slice(at)];
    });
    setArranged(true);
  };
  const toggle = (h) => setChosen((list) => (list.includes(h) ? list.filter((x) => x !== h) : [...list, h]));
  const isSaved = presets.some((p) => p.name === presetName.trim());
  const applied = presets.some((p) => p.name === presetName);
  // The applied preset shows in the box; the trash icon beside it deletes it.
  const presetPicker = (
    <div className="extract-preset-row">
      <select value={applied ? presetName : ''} onChange={(e) => usePreset(e.target.value)} aria-label="Column presets">
        <option value="">Column presets…</option>
        {presets.map((p) => <option key={p.name} value={p.name}>{p.name} ({p.columns.length} columns)</option>)}
      </select>
      {applied && (
        <button type="button" className="extract-preset-delete" onClick={deletePreset} title={`Delete the preset "${presetName}"`} aria-label={`Delete the preset ${presetName}`}>
          <Trash2 size={15} />
        </button>
      )}
    </div>
  );

  return (
    <div className="extract-report">
      <p className="page-subtitle">
        Rows from the spreadsheets and tabs you tick, keeping only rows with a value in the chosen column. The Excel has only the columns you tick, in the order you arrange them.
      </p>
      {msg && <div className={msg.type === 'error' ? 'error-msg' : 'success-msg'}>{msg.text}</div>}

      <div className="extract-steps">
        <section className="extract-card">
          <h3>1. Which spreadsheets</h3>
          {presets.length > 0 && (
            <div className="extract-field">
              <span>Column preset (optional)</span>
              {presetPicker}
            </div>
          )}
          <label className="extract-field">
            <span>Campaign</span>
            <select value={campaignId} onChange={(e) => { setCampaignId(e.target.value); setFound(null); }}>
              <option value="">Choose a campaign…</option>
              {campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <div className="extract-field">
            <span>Uploaded (optional)</span>
            <div className="extract-range">
              <input type="date" value={upFrom} onChange={(e) => { setUpFrom(e.target.value); setFound(null); }} aria-label="Uploaded from" />
              <span>to</span>
              <input type="date" value={upTo} onChange={(e) => { setUpTo(e.target.value); setFound(null); }} aria-label="Uploaded to" />
            </div>
          </div>
          <button className="btn btn-primary extract-full" onClick={() => findColumns()} disabled={!campaignId || !!busy}>
            {busy === 'find' ? <Loader2 size={14} className="spin" /> : <Search size={14} />} Show spreadsheets
          </button>
          {found && found.headers.length > 0 && (
            <>
              <div className="extract-field">
                <span>
                  Spreadsheets and tabs
                  <em>{picked.size} of {found.tabs} tab{found.tabs === 1 ? '' : 's'} ticked</em>
                </span>
                <input
                  value={tabWord}
                  onChange={(e) => pickByTabName(e.target.value)}
                  placeholder="Tick tabs named, e.g. MEC"
                  aria-label="Tick tabs whose name contains"
                />
              </div>
              <div className="extract-sheets">
                {(found.list || []).map((sp) => {
                  const ids = sp.tabs.map((t) => t.id);
                  const on = ids.filter((id) => picked.has(id)).length;
                  return (
                    <div key={sp.id} className="extract-sheet">
                      <label className="extract-sheet-name">
                        <input
                          type="checkbox"
                          checked={on === ids.length}
                          ref={(el) => { if (el) el.indeterminate = on > 0 && on < ids.length; }}
                          onChange={(e) => toggleTabs(ids, e.target.checked)}
                        />
                        {sp.name}
                      </label>
                      {sp.tabs.length > 1 && sp.tabs.map((t) => (
                        <label key={t.id} className="extract-sheet-tab">
                          <input type="checkbox" checked={picked.has(t.id)} onChange={(e) => toggleTabs([t.id], e.target.checked)} /> {t.name}
                        </label>
                      ))}
                    </div>
                  );
                })}
              </div>
              <label className="extract-field">
                <span>Only rows with a value in</span>
                <select value={requiredShown} onChange={(e) => setRequired(e.target.value)} disabled={!shown.length}>
                  {!shown.length && <option value="">Tick a tab first</option>}
                  {shown.map((h) => <option key={h} value={h}>{h}</option>)}
                </select>
              </label>
              <div className="extract-field">
                <span>Rows filled (optional)</span>
                <div className="extract-range">
                  <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="Rows filled from" />
                  <span>to</span>
                  <input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="Rows filled to" />
                </div>
                <small>Keeps rows whose &quot;{requiredShown || 'required column'}&quot; was filled on those days.</small>
              </div>
            </>
          )}
        </section>

        {found && found.headers.length > 0 && (
          <section className="extract-card wide">
            <h3>2. Columns in the report <em className="extract-count">{columns.length} of {shown.length} ticked</em></h3>
            <div className="extract-toolbar">
              <div className="extract-toolbar-group">
                <button className="btn btn-sm btn-secondary" onClick={() => setChosen((c) => [...c, ...shown.filter((h) => !c.includes(h))])}>All</button>
                <button className="btn btn-sm btn-secondary" onClick={() => setChosen([])}>None</button>
              </div>
            </div>
            {!picked.size && <p className="extract-found">Tick spreadsheets or tabs on the left to see their columns.</p>}
            {/* One list: ticked columns first, in Excel order (drag or arrows), then the rest. */}
            <ul className="extract-order">
              {[...columns, ...shown.filter((h) => !chosen.includes(h))].map((h) => {
                const i = columns.indexOf(h);
                const on = i >= 0;
                return (
                  <li
                    key={h}
                    draggable={on}
                    title={on ? 'Drag to reorder' : undefined}
                    className={`${on ? '' : 'off'}${dragCol === h ? ' dragging' : ''}`}
                    onDragStart={(e) => { setDragCol(h); e.dataTransfer.effectAllowed = 'move'; }}
                    onDragEnd={() => setDragCol(null)}
                    onDragOver={(e) => { if (on) e.preventDefault(); }}
                    onDrop={(e) => { e.preventDefault(); if (dragCol && on) moveCol(dragCol, h); setDragCol(null); }}
                  >
                    <GripVertical size={14} aria-hidden="true" className="extract-order-grip" />
                    <label className="extract-order-name">
                      <input type="checkbox" checked={on} onChange={() => toggle(h)} />
                      {on && <span className="extract-order-num">{i + 1}.</span>}
                      <span>{h}</span>
                    </label>
                    {on && (
                      <>
                        <button className="btn btn-sm btn-secondary" onClick={() => moveCol(h, columns[i - 1])} disabled={i === 0} aria-label={`Move ${h} up`}><ChevronUp size={14} /></button>
                        <button className="btn btn-sm btn-secondary" onClick={() => moveCol(h, columns[i + 1])} disabled={i === columns.length - 1} aria-label={`Move ${h} down`}><ChevronDown size={14} /></button>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
            <div className="extract-toolbar extract-footer">
              <button className="btn btn-primary" onClick={extract} disabled={!columns.length || !requiredShown || !picked.size || !!busy}>
                {busy === 'extract' ? <Loader2 size={14} className="spin" /> : <Download size={14} />} Download Excel
              </button>
              <div className="extract-toolbar-group">
                <input value={presetName} onChange={(e) => setPresetName(e.target.value)} placeholder="Preset name, e.g. HARDPHONE daily" aria-label="Column preset name" maxLength={80} />
                <button className="btn btn-sm btn-secondary" onClick={savePreset} disabled={!presetName.trim() || !columns.length || !requiredShown || !campaignId}>
                  <Save size={14} /> {isSaved ? 'Update preset' : 'Save as column preset'}
                </button>
              </div>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
