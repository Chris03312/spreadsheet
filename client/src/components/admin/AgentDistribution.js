import React, { useState, useEffect, useCallback } from 'react';
import AgentTransfer from './AgentTransfer';
import { useConfirm } from '../ConfirmDialog';
import { Shuffle, Plus, Pencil, Trash2, ListPlus, X } from 'lucide-react';
import Skeleton from '../Skeleton';

const nameOf = (a) => a.full_name || a.username;
const sameIds = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
// Equal blocks from the top: the first (n % k) agents get one row more (same as the server).
const blockSizes = (n, k) => Array.from({ length: k }, (_, i) => Math.floor(n / k) + (i < n % k ? 1 : 0));

// Fills a spreadsheet's Agent column with the picked agents, in equal
// blocks from the top. Agent groups can be kept as presets for any spreadsheet.
export default function AgentDistribution({ headers, spreadsheets, agents, setError, setSuccess }) {
  const [sheetId, setSheetId] = useState('');
  const [tabs, setTabs] = useState(null); // [{ id, name, has_agent_column, rows }]
  const [tabsOn, setTabsOn] = useState(() => new Set());
  const [last, setLast] = useState(null); // latest distribution of the picked spreadsheet: { id, by, at }
  const [campaign, setCampaign] = useState(null); // the spreadsheet's campaign: { id, name, agent_ids } or null
  const [picked, setPicked] = useState(() => new Set());
  const [presets, setPresets] = useState([]);
  const [presetId, setPresetId] = useState('');
  const [newName, setNewName] = useState('');
  const [renaming, setRenaming] = useState(null); // text while renaming
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();

  const send = useCallback(async (url, method, body) => {
    setError('');
    const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { setError(data.error || 'Something went wrong.'); return null; }
    return data;
  }, [headers, setError]);

  const loadPresets = useCallback(() => {
    fetch('/api/distribution/presets', { headers })
      .then((r) => r.json()).then((d) => setPresets(Array.isArray(d) ? d : []))
      .catch(() => setError('Failed to load the presets.'));
  }, [headers, setError]);
  useEffect(loadPresets, [loadPresets]);

  const loadTabs = useCallback((id) => {
    setTabs(null);
    if (!id) { setCampaign(null); return; }
    fetch(`/api/distribution/spreadsheets/${id}/sheets`, { headers })
      .then((r) => r.json())
      .then((d) => {
        const list = Array.isArray(d.sheets) ? d.sheets : [];
        setTabs(list);
        setLast(d.last || null);
        setCampaign(d.campaign || null);
        // Agents outside this spreadsheet's campaign can't be picked for it.
        if (d.campaign) setPicked((prev) => new Set([...prev].filter((uid) => d.campaign.agent_ids.includes(uid))));
        setTabsOn(new Set(list.filter((t) => t.has_agent_column && t.rows).map((t) => t.id)));
      })
      .catch(() => setError('Failed to load the sheets.'));
  }, [headers, setError]);
  useEffect(() => loadTabs(sheetId), [sheetId, loadTabs]);

  // Who can be picked: the campaign's agents for a campaign spreadsheet, else every agent.
  const pool = campaign ? agents.filter((a) => campaign.agent_ids.includes(a.id)) : agents;
  const inPool = (uid) => pool.some((a) => a.id === uid);
  // Block order = the "Distribute to" list order (by name).
  const order = pool.filter((a) => picked.has(a.id)).sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  const orderIds = order.map((a) => a.id);
  const preset = presets.find((p) => String(p.id) === presetId);
  // Compared within the pool only: a preset's agents from other campaigns aren't shown, so they're not "removed".
  const presetChanged = preset && !sameIds(preset.user_ids.filter(inPool).sort(), [...orderIds].sort());
  const chosenTabs = (tabs || []).filter((t) => tabsOn.has(t.id));
  const total = chosenTabs.reduce((n, t) => n + t.rows, 0);
  const ready = !!sheetId && chosenTabs.length > 0 && order.length > 0;

  const loadPreset = (id) => {
    setPresetId(id);
    setRenaming(null);
    const p = presets.find((x) => String(x.id) === id);
    if (!p) { setPicked(new Set()); return; } // back to "Choose a preset…": start from an empty list
    const usable = p.user_ids.filter(inPool);
    setPicked(new Set(usable));
    const left = p.user_ids.filter((uid) => agents.some((a) => a.id === uid)).length - usable.length;
    if (left > 0 && campaign) setSuccess(`Loaded "${p.name}". ${left} of its agent${left === 1 ? ' is' : 's are'} not in ${campaign.name} and ${left === 1 ? 'was' : 'were'} left out.`);
  };
  // Saving a preset's agents keeps its agents from other campaigns (not shown here).
  const presetIdsToSave = () => (preset ? [...preset.user_ids.filter((uid) => !inPool(uid)), ...orderIds] : orderIds);
  const savePreset = async () => {
    const p = await send('/api/distribution/presets', 'POST', { name: newName, user_ids: orderIds });
    if (!p) return;
    setPresets((list) => [...list, p].sort((a, b) => a.name.localeCompare(b.name)));
    setPresetId(String(p.id));
    setNewName('');
    setSuccess(`Saved preset "${p.name}" (${p.user_ids.length} agents).`);
  };
  const updatePreset = async (body, done) => {
    const p = await send(`/api/distribution/presets/${preset.id}`, 'PUT', body);
    if (!p) return;
    setPresets((list) => list.map((x) => (x.id === p.id ? p : x)));
    setSuccess(done(p));
  };
  const deletePreset = async () => {
    if (!(await confirm({ title: 'Delete preset?', message: `The preset "${preset.name}" will be deleted. Spreadsheets already distributed keep their agents.`, confirmLabel: 'Delete', danger: true }))) return;
    if (!(await send(`/api/distribution/presets/${preset.id}`, 'DELETE'))) return;
    setPresets((list) => list.filter((x) => x.id !== preset.id));
    setPresetId('');
    setSuccess(`Deleted preset "${preset.name}".`);
  };

  // One spreadsheet's distribution: { spreadsheetId, tabIds, agentIds, seenLastId } -> { ok, data }.
  const post = (job, force) => fetch(`/api/distribution/spreadsheets/${job.spreadsheetId}/distribute`, {
    method: 'POST', headers,
    body: JSON.stringify({ sheet_ids: job.tabIds, user_ids: job.agentIds, seen_last_id: job.seenLastId, force }),
  }).then(async (r) => ({ ok: r.ok, data: await r.json().catch(() => ({})) }))
    .catch(() => ({ ok: false, data: { error: 'Failed to distribute. Check the connection and try again.' } }));

  const sheetName = (spreadsheets.find((s) => String(s.id) === sheetId) || {}).name;
  const currentJob = () => ({ spreadsheetId: sheetId, tabIds: chosenTabs.map((t) => t.id), agentIds: orderIds, seenLastId: last ? last.id : null });

  // ---- Distribute list: several spreadsheets, each with its own sheets and agents, run in one go.
  const [queue, setQueue] = useState([]); // [{ ...job, name, tabs, agentNames, total, status, message }]
  const running = queue.some((q) => q.status === 'running');
  const setItem = (id, patch) => setQueue((list) => list.map((q) => (q.spreadsheetId === id ? { ...q, ...patch } : q)));
  const addToList = () => {
    const item = { ...currentJob(), name: sheetName, tabs: chosenTabs.map((t) => t.name), agentNames: order.map(nameOf), total, status: 'waiting', message: '' };
    const replacing = queue.some((q) => q.spreadsheetId === sheetId);
    setQueue((list) => [...list.filter((q) => q.spreadsheetId !== sheetId), item]);
    setSuccess(`${replacing ? 'Updated' : 'Added'} "${sheetName}" ${replacing ? 'in' : 'to'} the list. Pick the next spreadsheet, or Distribute all.`);
    setSheetId('');
  };
  const runItem = async (item, force) => {
    setItem(item.spreadsheetId, { status: 'running', message: '' });
    const res = await post(item, force);
    if (res.ok) setItem(item.spreadsheetId, { status: 'done', message: `${res.data.total} rows distributed.` });
    else if (res.data.conflict) setItem(item.spreadsheetId, { status: 'conflict', message: `${res.data.error} That was after you added it here.`, seenLastId: res.data.last.id });
    else setItem(item.spreadsheetId, { status: 'error', message: res.data.error || 'Failed to distribute.' });
    return res.ok;
  };
  const runAll = async () => {
    const todo = queue.filter((q) => q.status === 'waiting' || q.status === 'error');
    const rows = todo.reduce((n, q) => n + q.total, 0);
    if (!(await confirm({
      title: `Distribute ${todo.length} spreadsheet${todo.length === 1 ? '' : 's'}?`,
      message: `${todo.map((q) => `"${q.name}" → ${q.agentNames.join(', ')}`).join('; ')}. ${rows} rows in all. Each sheet is split equally on its own; only the Agent column is replaced.`,
      confirmLabel: 'Distribute all',
    }))) return;
    setError('');
    let done = 0;
    for (const item of todo) if (await runItem(item, false)) done += 1; // one at a time: each locks its spreadsheet
    setSuccess(`Distributed ${done} of ${todo.length} spreadsheet${todo.length === 1 ? '' : 's'}.${done < todo.length ? ' See the list for the rest.' : ''}`);
    if (sheetId) loadTabs(sheetId);
  };
  const forceItem = async (item) => {
    if (!(await confirm({ title: 'Already distributed', message: `${item.message} Distributing now replaces their agent names.`, confirmLabel: 'Distribute anyway', danger: true }))) return;
    await runItem(item, true);
  };

  const distribute = async () => {
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    if (!(await confirm({
      title: 'Distribute agents?',
      message: `${plural(total, 'row')} in ${plural(chosenTabs.length, 'sheet')} of "${sheetName}" will be shared between ${plural(order.length, 'agent')} (${order.map(nameOf).join(', ')}), about ${Math.round(total / order.length)} rows each. The Agent column is replaced; other columns are not changed.`,
      confirmLabel: 'Distribute',
    }))) return;
    setBusy(true);
    setError('');
    const job = currentJob();
    let res = await post(job, false);
    // Someone else distributed this spreadsheet after it was opened here: ask before overwriting.
    if (!res.ok && res.data.conflict) {
      setLast(res.data.last);
      if (await confirm({
        title: 'Already distributed',
        message: `${res.data.error} That was after you opened this page. Distributing now replaces their agent names.`,
        confirmLabel: 'Distribute anyway',
        danger: true,
      })) {
        res = await post(job, true);
      } else {
        setBusy(false);
        loadTabs(sheetId);
        return;
      }
    }
    setBusy(false);
    if (!res.ok) { setError(res.data.error || 'Failed to distribute.'); return; }
    setSuccess(`Done: ${res.data.total} rows of "${sheetName}" shared between ${order.length} agents.`);
    loadTabs(sheetId); // also picks up this run as the latest distribution
  };

  return (
    <div className="admin-tab-body">
      <section className="admin-section">
        <div className="admin-section-header"><h2>Spreadsheets</h2></div>
        <p className="page-subtitle">Share a spreadsheet’s rows between agents. Writes only to the Agent column.</p>

        <div className="dist-card">
          <div>
            <h3>Agent distribution</h3>
            <p className="admin-cell-muted">
              Writes only to the column headed <code>Agent</code> (or <code>Agent Name</code> / <code>Agent_Name</code>, any capitals);
              every other column stays untouched. Save a group of agents as a preset to reuse it on any spreadsheet.
            </p>
          </div>

          <div className="dist-step">
            <label htmlFor="dist-sheet" className="dist-step-label">1 · Spreadsheet</label>
            <select id="dist-sheet" value={sheetId} onChange={(e) => setSheetId(e.target.value)}>
              <option value="">Choose a spreadsheet…</option>
              {spreadsheets.map((s) => <option key={s.id} value={s.id}>{s.name}{s.campaign_name ? ` (${s.campaign_name})` : ''}</option>)}
            </select>
            {sheetId && tabs && (
              <span className={last ? 'dist-last' : 'admin-cell-muted'} role="status">
                {last ? `Already distributed by ${last.by} on ${new Date(last.at).toLocaleString()}. Distributing again replaces their agent names.` : 'Not distributed yet.'}
              </span>
            )}
          </div>

          {sheetId && (
            <div className="dist-step">
              <span className="dist-step-label">2 · Sheets</span>
              {!tabs ? <Skeleton rows={3} /> : (
                <div className="dist-tabs">
                  {tabs.map((t) => (
                    <label key={t.id} className={`dist-tab${t.has_agent_column ? '' : ' disabled'}`} title={t.has_agent_column ? '' : 'Add a column headed Agent to distribute this sheet'}>
                      <input
                        type="checkbox"
                        checked={tabsOn.has(t.id)}
                        disabled={!t.has_agent_column}
                        onChange={() => setTabsOn((prev) => { const next = new Set(prev); if (next.has(t.id)) next.delete(t.id); else next.add(t.id); return next; })}
                      />
                      {t.name} <span className="admin-cell-muted">· {t.has_agent_column ? `${t.rows} rows` : 'no Agent column'}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="dist-step">
            <span className="dist-step-label">{sheetId ? '3' : '2'} · Agents</span>
            <div className="dist-presets">
              <label htmlFor="dist-preset">Agent preset</label>
              <select id="dist-preset" value={presetId} onChange={(e) => loadPreset(e.target.value)}>
                <option value="">Choose a preset…</option>
                {presets.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.user_ids.length} agents)</option>)}
              </select>
              {preset && (renaming !== null ? (
                <>
                  <input type="text" value={renaming} onChange={(e) => setRenaming(e.target.value)} aria-label="Preset name" maxLength={100} />
                  <button type="button" className="btn btn-sm btn-primary" disabled={!renaming.trim()} onClick={() => updatePreset({ name: renaming }, (p) => { setRenaming(null); return `Renamed to "${p.name}".`; })}>Save name</button>
                  <button type="button" className="btn btn-sm btn-secondary" onClick={() => setRenaming(null)}>Cancel</button>
                </>
              ) : (
                <>
                  <button type="button" className="btn btn-sm btn-secondary" onClick={() => setRenaming(preset.name)} aria-label={`Rename preset ${preset.name}`} title="Rename preset"><Pencil size={13} /></button>
                  <button type="button" className={`btn btn-sm ${presetChanged ? 'btn-primary' : 'btn-secondary'}`} disabled={!presetChanged || !orderIds.length} onClick={() => updatePreset({ user_ids: presetIdsToSave() }, (p) => `Preset "${p.name}" updated.`)}>
                    {presetChanged ? `Save changes to "${preset.name}"` : 'No changes'}
                  </button>
                  <button type="button" className="btn btn-sm btn-secondary" onClick={deletePreset} aria-label={`Delete preset ${preset.name}`} title="Delete preset"><Trash2 size={13} /></button>
                </>
              ))}
              <span className="dist-presets-gap" />
              <input type="text" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New preset name" aria-label="New preset name" maxLength={100} />
              <button type="button" className="btn btn-sm btn-secondary" disabled={!newName.trim() || !orderIds.length} onClick={savePreset}><Plus size={13} /> Save as preset</button>
            </div>
            {campaign && <span className="admin-cell-muted">Showing only the {pool.length} agent{pool.length === 1 ? '' : 's'} in the campaign <strong>{campaign.name}</strong>.</span>}
            {pool.length === 0
              ? <p className="admin-empty">{campaign ? `No agents in ${campaign.name} yet — add them in Campaigns.` : 'No agents yet — create them in the Users tab.'}</p>
              : <AgentTransfer agents={pool} assigned={picked} onChange={setPicked} leftTitle="Not in distribution" rightTitle="Distribute to" />}
          </div>

          {ready && (
            <div className="dist-step">
              <span className="dist-step-label">Preview — equal blocks from the top</span>
              <div className="admin-table-wrap">
                <table>
                  <thead><tr><th>Sheet</th>{order.map((a) => <th key={a.id}>{nameOf(a)}</th>)}</tr></thead>
                  <tbody>
                    {chosenTabs.map((t) => (
                      <tr key={t.id}><td><strong>{t.name}</strong></td>{blockSizes(t.rows, order.length).map((n, i) => <td key={order[i].id}>{n} rows</td>)}</tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="dist-footer">
            <span className="admin-cell-muted">
              {ready ? `Replaces only the Agent column on ${total} rows of ${chosenTabs.length} sheet${chosenTabs.length === 1 ? '' : 's'}. The header row and blank rows are left as they are.`
                : 'Pick a spreadsheet, at least one sheet and one agent.'}
            </span>
            <button type="button" className="btn btn-secondary" disabled={!ready || running} onClick={addToList} title="Keep this spreadsheet's sheets and agents, then pick another spreadsheet">
              <ListPlus size={14} /> {queue.some((q) => q.spreadsheetId === sheetId) ? 'Update in list' : 'Add to list'}
            </button>
            <button type="button" className="btn btn-primary" disabled={!ready || busy || running} onClick={distribute}>
              <Shuffle size={14} /> {busy ? 'Distributing…' : 'Distribute now'}
            </button>
          </div>
        </div>

        {queue.length > 0 && (
          <div className="dist-card dist-queue">
            <div className="dist-queue-head">
              <h3>Distribute list <span className="admin-count">{queue.length}</span></h3>
              <span className="admin-cell-muted">Each spreadsheet keeps its own sheets and agents. They run one after another.</span>
            </div>
            <div className="admin-table-wrap">
              <table>
                <thead><tr><th>Spreadsheet</th><th>Sheets</th><th>Agents</th><th>Rows</th><th>Status</th><th aria-label="Actions" /></tr></thead>
                <tbody>
                  {queue.map((q) => (
                    <tr key={q.spreadsheetId}>
                      <td><strong>{q.name}</strong></td>
                      <td>{q.tabs.join(', ')}</td>
                      <td>{q.agentNames.join(', ')}</td>
                      <td>{q.total}</td>
                      <td>
                        <span className={`dist-status dist-status-${q.status}`}>
                          {{ waiting: 'Waiting', running: 'Distributing…', done: 'Done', error: 'Failed', conflict: 'Needs your OK' }[q.status]}
                        </span>
                        {q.message && <div className="admin-cell-muted">{q.message}</div>}
                      </td>
                      <td>
                        <div className="dist-queue-actions">
                          {q.status === 'conflict' && <button type="button" className="btn btn-sm btn-danger" disabled={running} onClick={() => forceItem(q)}>Distribute anyway</button>}
                          {q.status !== 'running' && (
                            <button type="button" className="btn btn-sm btn-secondary" disabled={running} onClick={() => setQueue((list) => list.filter((x) => x.spreadsheetId !== q.spreadsheetId))} aria-label={`Remove ${q.name} from the list`} title="Remove from list"><X size={13} /></button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="dist-footer">
              <span className="admin-cell-muted">
                {queue.filter((q) => q.status === 'done').length} done · {queue.filter((q) => q.status === 'waiting' || q.status === 'error').length} to go
              </span>
              <button type="button" className="btn btn-secondary" disabled={running} onClick={() => setQueue([])}>Clear list</button>
              <button type="button" className="btn btn-primary" disabled={running || !queue.some((q) => q.status === 'waiting' || q.status === 'error')} onClick={runAll}>
                <Shuffle size={14} /> {running ? 'Distributing…' : `Distribute all (${queue.filter((q) => q.status === 'waiting' || q.status === 'error').length})`}
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
