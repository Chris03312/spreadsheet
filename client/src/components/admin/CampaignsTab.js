import React, { useState, useEffect, useCallback } from 'react';
import { Plus, Trash2, Save, Users } from 'lucide-react';
import AgentTransfer from './AgentTransfer';
import { useConfirm } from '../ConfirmDialog';

// Create, rename and delete campaigns, and choose which agents work each one.
// Agents see the admin's spreadsheets in their campaigns.
export default function CampaignsTab({ headers, agents, setError, setSuccess, onChanged }) {
  const confirm = useConfirm();
  const [campaigns, setCampaigns] = useState([]);
  const [newName, setNewName] = useState('');
  const [names, setNames] = useState({}); // id -> name being edited
  const [openId, setOpenId] = useState(null); // campaign whose agent list is open
  const [picked, setPicked] = useState(new Set()); // agent ids assigned to openId (unsaved)
  // Bulk: add or remove the chosen agents on every ticked campaign.
  const [bulkCampaigns, setBulkCampaigns] = useState(new Set());
  const [bulkAgents, setBulkAgents] = useState(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const flip = (set, id) => { const next = new Set(set); if (next.has(id)) next.delete(id); else next.add(id); return next; };

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/campaigns', { headers });
      const data = await res.json();
      setCampaigns(Array.isArray(data) ? data : []);
      setNames({});
    } catch (err) {
      setError('Failed to load campaigns.');
    }
  }, [headers, setError]);

  useEffect(() => { load(); }, [load]);

  // Runs a request; on success reloads the list and tells the parent.
  const run = async (url, method, body, successMsg) => {
    setError('');
    setSuccess('');
    const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.error || 'Something went wrong.');
      return false;
    }
    setSuccess(successMsg);
    await load();
    if (onChanged) onChanged();
    return true;
  };

  const create = (e) => {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    run('/api/campaigns', 'POST', { name }, `Created campaign "${name}". Now add its agents.`).then((ok) => ok && setNewName(''));
  };

  const openAgents = async (c) => {
    if (openId === c.id) {
      setOpenId(null);
      return;
    }
    const res = await fetch(`/api/campaigns/${c.id}/agents`, { headers });
    const list = res.ok ? await res.json() : [];
    setPicked(new Set(list.map((a) => a.id)));
    setOpenId(c.id);
  };

  const saveAgents = async (c) => {
    const ok = await run(`/api/campaigns/${c.id}/agents`, 'PUT', { user_ids: [...picked] },
      `${c.name}: ${picked.size} agent${picked.size === 1 ? '' : 's'} assigned.`);
    if (ok) setOpenId(null);
  };

  const applyBulk = async (mode) => {
    setBulkBusy(true);
    setError('');
    setSuccess('');
    try {
      // shortcut: two requests per campaign (fine for tens); add a bulk route if admins edit hundreds at once.
      for (const id of bulkCampaigns) {
        const res = await fetch(`/api/campaigns/${id}/agents`, { headers });
        if (!res.ok) throw new Error('Failed to read a campaign.');
        const current = new Set((await res.json()).map((a) => a.id));
        bulkAgents.forEach((a) => (mode === 'add' ? current.add(a) : current.delete(a)));
        const put = await fetch(`/api/campaigns/${id}/agents`, { method: 'PUT', headers, body: JSON.stringify({ user_ids: [...current] }) });
        if (!put.ok) throw new Error((await put.json().catch(() => ({}))).error || 'Failed to save a campaign.');
      }
      const n = bulkAgents.size;
      const c = bulkCampaigns.size;
      setSuccess(`${mode === 'add' ? 'Added' : 'Removed'} ${n} agent${n === 1 ? '' : 's'} ${mode === 'add' ? 'to' : 'from'} ${c} campaign${c === 1 ? '' : 's'}.`);
      setBulkCampaigns(new Set());
      setBulkAgents(new Set());
    } catch (err) {
      setError(err.message);
    } finally {
      setBulkBusy(false);
      await load();
      if (onChanged) onChanged();
    }
  };
  const allTicked = campaigns.length > 0 && campaigns.every((c) => bulkCampaigns.has(c.id));

  return (
    <div className="admin-tab-body">
      <section className="admin-section">
        <div className="admin-page-head">
          <div>
            <h2>Campaigns <span className="admin-count">{campaigns.length}</span></h2>
            <p className="page-subtitle">Group lists and choose which agents work them. Tick campaigns to add or remove agents in bulk.</p>
          </div>
          <form onSubmit={create} className="head-form">
            <input type="text" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New campaign name" aria-label="New campaign name" maxLength={100} />
            <button type="submit" className="btn btn-primary" disabled={!newName.trim()}>
              <Plus size={15} /> New campaign
            </button>
          </form>
        </div>

        {bulkCampaigns.size > 0 && (
          <div className="bulk-bar bulk-agents" role="region" aria-label="Bulk agent assignment">
            <strong>{bulkCampaigns.size} campaign{bulkCampaigns.size === 1 ? '' : 's'} selected — choose agents:</strong>
            <div className="bulk-agent-list">
              {agents.map((a) => (
                <label key={a.id}>
                  <input type="checkbox" checked={bulkAgents.has(a.id)} onChange={() => setBulkAgents((prev) => flip(prev, a.id))} />
                  {a.full_name || a.username}
                </label>
              ))}
            </div>
            <div className="bulk-agent-actions">
              <button className="btn btn-sm btn-primary" disabled={!bulkAgents.size || bulkBusy} onClick={() => applyBulk('add')}>
                {bulkBusy ? 'Saving…' : 'Add to selected campaigns'}
              </button>
              <button className="btn btn-sm btn-secondary" disabled={!bulkAgents.size || bulkBusy} onClick={() => applyBulk('remove')}>
                Remove from selected campaigns
              </button>
              <button className="btn btn-sm btn-secondary" disabled={bulkBusy} onClick={() => { setBulkCampaigns(new Set()); setBulkAgents(new Set()); }}>
                Clear
              </button>
            </div>
          </div>
        )}

        {campaigns.length === 0 ? (
          <p className="admin-empty">No campaigns yet.</p>
        ) : (
          <div className="admin-table-wrap">
            <table>
              <thead>
                <tr><th><input type="checkbox" checked={allTicked} onChange={() => setBulkCampaigns(allTicked ? new Set() : new Set(campaigns.map((c) => c.id)))} aria-label="Select all campaigns" /></th><th>Name</th><th>Spreadsheets</th><th>Agents</th><th>Actions</th></tr>
              </thead>
              <tbody>
                {campaigns.map((c) => {
                  const editing = names[c.id] !== undefined && names[c.id] !== c.name;
                  return (
                    <React.Fragment key={c.id}>
                      <tr>
                        <td><input type="checkbox" checked={bulkCampaigns.has(c.id)} onChange={() => setBulkCampaigns((prev) => flip(prev, c.id))} aria-label={`Select ${c.name}`} /></td>
                        <td>
                          <input
                            type="text"
                            className="dropdown-add-input"
                            value={names[c.id] ?? c.name}
                            onChange={(e) => setNames((prev) => ({ ...prev, [c.id]: e.target.value }))}
                            aria-label={`Name of ${c.name}`}
                            maxLength={100}
                          />
                        </td>
                        <td className="admin-cell-muted">{c.spreadsheet_count}</td>
                        <td>
                          <button className="btn btn-sm btn-secondary" onClick={() => openAgents(c)} aria-expanded={openId === c.id}>
                            <Users size={13} /> {c.agent_count} agent{c.agent_count === 1 ? '' : 's'}
                          </button>
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: 8 }}>
                            <button
                              className="btn btn-sm btn-primary"
                              disabled={!editing || !String(names[c.id]).trim()}
                              onClick={() => run(`/api/campaigns/${c.id}`, 'PUT', { name: names[c.id] }, 'Campaign renamed.')}
                            >
                              <Save size={13} /> Rename
                            </button>
                            <button
                              className="btn btn-sm btn-danger"
                              disabled={c.spreadsheet_count > 0}
                              title={c.spreadsheet_count > 0 ? 'Move or delete its spreadsheets first' : 'Delete campaign'}
                              onClick={async () => {
                                const ok = await confirm({
                                  title: 'Delete campaign?',
                                  message: `Delete the campaign “${c.name}” and its dropdown options?`,
                                  confirmLabel: 'Delete campaign',
                                  danger: true,
                                });
                                if (ok) run(`/api/campaigns/${c.id}`, 'DELETE', null, `Deleted campaign "${c.name}".`);
                              }}
                            >
                              <Trash2 size={13} /> Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                      {openId === c.id && (
                        <tr className="campaign-agents-row">
                          <td colSpan={5}>
                            {agents.length === 0 ? (
                              <p className="admin-empty">No agents yet — create them in the Users tab.</p>
                            ) : (
                              <>
                                <AgentTransfer agents={agents} assigned={picked} onChange={setPicked} />
                                <div className="campaign-agents-actions">
                                  <button className="btn btn-sm btn-secondary" onClick={() => setOpenId(null)}>Cancel</button>
                                  <button className="btn btn-sm btn-primary" onClick={() => saveAgents(c)}>
                                    <Save size={13} /> Save agents ({picked.size})
                                  </button>
                                </div>
                              </>
                            )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
