import React, { useState, useEffect, useCallback } from 'react';
import { Plus, Trash2, Save, Users } from 'lucide-react';
import AgentTransfer from './AgentTransfer';

// Create, rename and delete campaigns, and choose which agents work each one.
// Agents see the admin's spreadsheets in their campaigns (only their own rows
// when a sheet has an Agent column).
export default function CampaignsTab({ headers, agents, setError, setSuccess, onChanged }) {
  const [campaigns, setCampaigns] = useState([]);
  const [newName, setNewName] = useState('');
  const [names, setNames] = useState({}); // id -> name being edited
  const [openId, setOpenId] = useState(null); // campaign whose agent list is open
  const [picked, setPicked] = useState(new Set()); // agent ids assigned to openId (unsaved)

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

  return (
    <div className="admin-tab-body">
      <section className="admin-section">
        <h2>Campaigns</h2>
        <p className="page-subtitle">
          Upload a campaign's spreadsheets from the Dashboard, then assign its agents here. In sheets
          with an Agent column, each agent only sees the rows with their full name. Each campaign can
          also have its own dropdown options (Dropdowns tab).
        </p>

        <form onSubmit={create} className="dropdown-new-row" style={{ marginBottom: 20 }}>
          <div className="form-group">
            <label>New campaign name</label>
            <input type="text" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. Loan Renewals Q4" maxLength={100} />
          </div>
          <button type="submit" className="btn btn-primary" disabled={!newName.trim()}>
            <Plus size={15} /> Add Campaign
          </button>
        </form>

        {campaigns.length === 0 ? (
          <p className="admin-empty">No campaigns yet.</p>
        ) : (
          <div className="admin-table-wrap">
            <table>
              <thead>
                <tr><th>Name</th><th>Spreadsheets</th><th>Agents</th><th>Actions</th></tr>
              </thead>
              <tbody>
                {campaigns.map((c) => {
                  const editing = names[c.id] !== undefined && names[c.id] !== c.name;
                  return (
                    <React.Fragment key={c.id}>
                      <tr>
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
                              onClick={() => window.confirm(`Delete campaign "${c.name}" and its dropdown options?`)
                                && run(`/api/campaigns/${c.id}`, 'DELETE', null, `Deleted campaign "${c.name}".`)}
                            >
                              <Trash2 size={13} /> Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                      {openId === c.id && (
                        <tr className="campaign-agents-row">
                          <td colSpan={4}>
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
