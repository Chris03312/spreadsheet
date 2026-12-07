import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { usePaged } from './Pager';
import { Plus, Trash2, Save, Users, Search, X } from 'lucide-react';
import AgentTransfer from './AgentTransfer';
import { useConfirm } from '../ConfirmDialog';
import Skeleton, { SkeletonText } from '../Skeleton';

const clientOf = (name) => String(name || '').trim().split(' ')[0].toUpperCase();
const sameSet = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));

// Campaigns: the list on the left (grouped by client), the picked campaign on
// the right — its numbers, name and agents (transfer lists).
// Agents see the admin's spreadsheets in their campaigns.
export default function CampaignsTab({ headers, agents, setError, setSuccess, onChanged }) {
  const confirm = useConfirm();
  const [campaigns, setCampaigns] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const [nameDraft, setNameDraft] = useState('');
  const [cleanupDraft, setCleanupDraft] = useState(true);
  const [savedAgents, setSavedAgents] = useState(new Set()); // as on the server
  const [picked, setPicked] = useState(new Set()); // agent ids in the transfer lists (unsaved)
  const [summary, setSummary] = useState(null); // { spreadsheets, callsToday, answeredToday }
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/campaigns', { headers });
      const data = await res.json();
      setCampaigns(Array.isArray(data) ? data : []);
    } catch (err) {
      setError('Failed to load campaigns.');
    } finally {
      setLoaded(true);
    }
  }, [headers, setError]);

  useEffect(() => { load(); }, [load]);

  const selected = campaigns.find((c) => c.id === selectedId) || null;
  // Open the first campaign once the list arrives (or after the open one is deleted).
  useEffect(() => {
    if (!selected && campaigns.length) setSelectedId(campaigns[0].id);
  }, [campaigns, selected]);

  // Loads the open campaign's agents and numbers.
  const loadSelected = useCallback(async (id) => {
    setSummary(null);
    const [a, s] = await Promise.all([
      fetch(`/api/campaigns/${id}/agents`, { headers }),
      fetch(`/api/campaigns/${id}/summary`, { headers }),
    ]);
    const ids = new Set((a.ok ? await a.json() : []).map((x) => x.id));
    setSavedAgents(ids);
    setPicked(ids);
    setSummary(s.ok ? await s.json() : { spreadsheets: [], callsToday: 0, answeredToday: 0 });
  }, [headers]);

  useEffect(() => {
    if (!selectedId) return;
    loadSelected(selectedId).catch(() => setError('Failed to load the campaign.'));
  }, [selectedId, loadSelected, setError]);
  useEffect(() => { if (selected) setNameDraft(selected.name); }, [selected && selected.id, selected && selected.name]); // eslint-disable-line
  useEffect(() => { if (selected) setCleanupDraft(selected.auto_cleanup !== false); }, [selected && selected.id, selected && selected.auto_cleanup]); // eslint-disable-line

  const nameChanged = !!selected && nameDraft.trim() !== selected.name;
  const cleanupChanged = !!selected && cleanupDraft !== (selected.auto_cleanup !== false);
  const agentsChanged = !sameSet(picked, savedAgents);
  const dirty = nameChanged || cleanupChanged || agentsChanged;

  const pick = async (c) => {
    if (c.id === selectedId) return;
    if (dirty && !(await confirm({ title: 'Discard changes?', message: `Your changes to “${selected.name}” aren't saved.`, confirmLabel: 'Discard', danger: true }))) return;
    setSelectedId(c.id);
  };

  // Runs a request; false (and the error shown) when it fails.
  const send = async (url, method, body) => {
    const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { setError(data.error || 'Something went wrong.'); return null; }
    return data;
  };

  const create = async (e) => {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    setError(''); setSuccess('');
    const made = await send('/api/campaigns', 'POST', { name });
    if (!made) return;
    setSuccess(`Created campaign "${name}". Now add its agents.`);
    setNewName('');
    setAdding(false);
    await load();
    if (made.id) setSelectedId(made.id);
    if (onChanged) onChanged();
  };

  const save = async () => {
    if (!selected || !dirty || !nameDraft.trim()) return;
    setSaving(true); setError(''); setSuccess('');
    let ok = true;
    if (nameChanged || cleanupChanged) ok = !!(await send(`/api/campaigns/${selected.id}`, 'PUT', { name: nameDraft.trim(), auto_cleanup: cleanupDraft }));
    if (ok && agentsChanged) ok = !!(await send(`/api/campaigns/${selected.id}/agents`, 'PUT', { user_ids: [...picked] }));
    setSaving(false);
    if (ok) setSuccess(`${nameDraft.trim()}: saved · ${picked.size} agent${picked.size === 1 ? '' : 's'}.`);
    await load();
    await loadSelected(selected.id);
    if (onChanged) onChanged();
  };

  const discard = () => { if (selected) { setNameDraft(selected.name); setCleanupDraft(selected.auto_cleanup !== false); setPicked(savedAgents); } };

  const remove = async () => {
    if (!selected) return;
    const ok = await confirm({
      title: 'Delete campaign?',
      message: `Delete the campaign “${selected.name}” and its dropdown options?`,
      confirmLabel: 'Delete campaign',
      danger: true,
    });
    if (!ok) return;
    setError(''); setSuccess('');
    if (!(await send(`/api/campaigns/${selected.id}`, 'DELETE'))) return;
    setSuccess(`Deleted campaign "${selected.name}".`);
    setSelectedId(null);
    await load();
    if (onChanged) onChanged();
  };

  // The list, filtered and grouped by client (first word of the name).
  const matching = useMemo(() => {
    const q = query.trim().toLowerCase();
    return campaigns.filter((c) => !q || c.name.toLowerCase().includes(q));
  }, [campaigns, query]);
  const { pageItems: pageCampaigns, pager } = usePaged(matching, query.trim());
  // The page's campaigns, grouped by client.
  const groups = [];
  pageCampaigns.forEach((c) => {
    const client = clientOf(c.name);
    const last = groups[groups.length - 1];
    if (last && last.client === client) last.list.push(c);
    else groups.push({ client, list: [c] });
  });

  const totalAgents = agents.length;
  const answerRate = summary && summary.callsToday ? `${Math.round((summary.answeredToday / summary.callsToday) * 100)}%` : '—';

  return (
    <div className="admin-tab-body">
      <div className="admin-page-head">
        <div>
          <h2>Campaigns <span className="admin-count">{campaigns.length}</span></h2>
          <p className="page-subtitle">
            {campaigns.length} campaign{campaigns.length === 1 ? '' : 's'} · {totalAgents} agent{totalAgents === 1 ? '' : 's'} — pick a campaign to rename it, see its numbers and move agents in or out.
          </p>
        </div>
      </div>

      <div className="campaign-split">
        <aside className="campaign-list" aria-label="Campaign list">
          <label className="campaign-search">
            <Search size={15} aria-hidden="true" />
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search campaigns" aria-label="Search campaigns" />
          </label>

          {adding ? (
            <form className="campaign-add-form" onSubmit={create}>
              <input autoFocus type="text" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. MPL 240 AND UP" aria-label="New campaign name" maxLength={100} />
              <button type="submit" className="btn btn-sm btn-primary" disabled={!newName.trim()}>Add</button>
              <button type="button" className="btn btn-sm btn-secondary" onClick={() => { setAdding(false); setNewName(''); }} aria-label="Cancel"><X size={14} /></button>
            </form>
          ) : (
            <button type="button" className="campaign-add" onClick={() => setAdding(true)}>
              <span className="campaign-add-icon"><Plus size={15} /></span> Add campaign
            </button>
          )}

          {!loaded ? <Skeleton kind="list" />
            : !campaigns.length ? <p className="admin-empty">No campaigns yet.</p>
              : !groups.length ? <p className="admin-empty">No campaigns match.</p>
                : groups.map((g) => (
                  <div key={g.client} className="campaign-group">
                    <div className="campaign-group-label">{g.client}</div>
                    {g.list.map((c) => (
                      <div key={c.id} className="campaign-item-row">
                        <button type="button" className={`campaign-item${c.id === selectedId ? ' active' : ''}`} aria-current={c.id === selectedId ? 'true' : undefined} onClick={() => pick(c)}>
                          <span className="campaign-item-avatar">{clientOf(c.name).charAt(0) || '?'}</span>
                          <span className="campaign-item-text">
                            <strong>{c.name}</strong>
                            <span>{c.agent_count} agent{c.agent_count === 1 ? '' : 's'} · {c.spreadsheet_count} spreadsheet{c.spreadsheet_count === 1 ? '' : 's'}</span>
                          </span>
                        </button>
                      </div>
                    ))}
                  </div>
                ))}
          {pager}
        </aside>

        {selected ? (
          <section className="campaign-panel" aria-label={`${selected.name} campaign`}>
            <div className="campaign-stats">
              <div><span>Spreadsheets</span><strong>{selected.spreadsheet_count}</strong></div>
              <div><span>Agents</span><strong>{savedAgents.size}</strong></div>
              <div><span>Calls today</span><strong>{summary ? summary.callsToday : <SkeletonText />}</strong></div>
              <div><span>Answer rate today</span><strong>{summary ? answerRate : <SkeletonText />}</strong></div>
            </div>

            <div className="campaign-panel-body">
              <div className="campaign-name-row">
                <label className="campaign-name-field">
                  Campaign name
                  <input type="text" value={nameDraft} onChange={(e) => setNameDraft(e.target.value)} maxLength={100} />
                </label>
                <p className="admin-cell-muted">Imports and the user import match this name. Renaming keeps every spreadsheet and agent in the campaign.</p>
              </div>

              <label className="campaign-cleanup">
                <input type="checkbox" checked={cleanupDraft} onChange={(e) => setCleanupDraft(e.target.checked)} />
                <span>
                  <strong>Auto cleanup</strong>
                  <span className="admin-cell-muted">Every night (12 AM–7 AM), delete this campaign's spreadsheets after 31 days and its call recordings after 7 days. Turn off to keep them.</span>
                </span>
              </label>

              <div className="campaign-block">
                <h3><Users size={16} /> Agents in this campaign</h3>
                <p className="admin-cell-muted">Click to select, Shift-click for a range, double-click to move one. Agents see this campaign's spreadsheets; their queue holds only rows with their name.</p>
                {agents.length === 0
                  ? <p className="admin-empty">No agents yet — create them in the Users tab.</p>
                  : <AgentTransfer agents={agents} assigned={picked} onChange={setPicked} />}
              </div>
            </div>

            <div className="campaign-panel-foot">
              <button
                type="button"
                className="btn btn-danger"
                onClick={remove}
                disabled={selected.spreadsheet_count > 0}
                title={selected.spreadsheet_count > 0 ? 'Move or delete its spreadsheets first' : 'Delete campaign'}
              >
                <Trash2 size={15} /> Delete campaign
              </button>
              <div className="campaign-panel-actions">
                {dirty && <span className="admin-cell-muted">Unsaved changes</span>}
                <button type="button" className="btn btn-secondary" onClick={discard} disabled={!dirty || saving}>Discard</button>
                <button type="button" className="btn btn-primary" onClick={save} disabled={!dirty || saving || !nameDraft.trim()}>
                  <Save size={15} /> {saving ? 'Saving…' : 'Save changes'}
                </button>
              </div>
            </div>
          </section>
        ) : (
          <section className="campaign-panel campaign-panel-empty">{loaded ? <p className="admin-empty">Add a campaign to get started.</p> : <Skeleton kind="form" rows={4} />}</section>
        )}
      </div>
    </div>
  );
}
