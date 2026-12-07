import React, { useEffect, useMemo, useState } from 'react';
import { MoreVertical, Plus, Search } from 'lucide-react';
import { useConfirm } from '../ConfirmDialog';
import GridContextMenu from '../sheet/GridContextMenu';
import Skeleton from '../Skeleton';

const clientOf = (name) => String(name || '').trim().split(' ')[0].toUpperCase();
const MAX_MESSAGE = 1600;

// SMS templates agents insert in the softphone's SMS tab, one list per campaign.
// Left: every campaign (admins aren't assigned to campaigns).
// Right: that campaign's templates, with add / edit / delete.
export default function SmsTemplatesTab({ headers }) {
  const confirm = useConfirm();
  const [data, setData] = useState({ campaigns: [], templates: [] });
  const [loading, setLoading] = useState(true);
  const [campaignId, setCampaignId] = useState(null);
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState(null); // { id?, name, body }
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState(null); // { x, y, items } of a template's ⋮ menu

  const api = async (path, method = 'GET', body) => {
    const res = await fetch(`/api/sms/templates${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const out = res.status === 204 ? {} : await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || 'Request failed');
    return out;
  };

  const load = () => api('').then((d) => {
    setData(d);
    setCampaignId((id) => (d.campaigns.some((c) => c.id === id) ? id : (d.campaigns[0] || {}).id || null));
  }).catch((err) => setMsg({ ok: false, text: err.message })).finally(() => setLoading(false));
  useEffect(() => { load(); }, [headers]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return data.campaigns.filter((c) => !q || c.name.toLowerCase().includes(q));
  }, [data.campaigns, query]);
  const campaign = data.campaigns.find((c) => c.id === campaignId);
  const list = data.templates.filter((t) => t.campaign_id === campaignId);
  const countOf = (id) => data.templates.filter((t) => t.campaign_id === id).length;

  const pick = async (id) => {
    if (editing && !(await confirm({ title: 'Discard changes?', message: 'The template you are editing is not saved.', confirmLabel: 'Discard', danger: true }))) return;
    setEditing(null);
    setMsg(null);
    setCampaignId(id);
  };

  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const body = { campaign_id: campaignId, name: editing.name, body: editing.body };
      if (editing.id) await api(`/${editing.id}`, 'PUT', body);
      else await api('', 'POST', body);
      setMsg({ ok: true, text: `Saved "${editing.name.trim()}".` });
      setEditing(null);
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (t) => {
    if (!(await confirm({ title: 'Delete this template?', message: `"${t.name}" is removed from ${campaign ? campaign.name : 'this campaign'}. Agents can no longer insert it.`, confirmLabel: 'Delete', danger: true }))) return;
    try {
      await api(`/${t.id}`, 'DELETE');
      setMsg({ ok: true, text: `Deleted "${t.name}".` });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err.message });
    }
  };

  return (
    <div className="admin-tab-body">
      <div className="admin-page-head">
        <div>
          <h2>SMS Templates</h2>
          <p className="page-subtitle">Messages agents can insert in the softphone's SMS tab. Agents see only the templates of the campaigns they're assigned to.</p>
        </div>
      </div>

      <div className="campaign-split">
        <aside className="campaign-list" aria-label="Campaigns">
          <label className="campaign-search">
            <Search size={15} aria-hidden="true" />
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search campaigns" aria-label="Search campaigns" />
          </label>
          {visible.map((c) => (
            <button key={c.id} type="button" className={`campaign-item${c.id === campaignId ? ' active' : ''}`} aria-current={c.id === campaignId ? 'true' : undefined} onClick={() => pick(c.id)}>
              <span className="campaign-item-avatar">{clientOf(c.name).charAt(0) || '?'}</span>
              <span className="campaign-item-text"><strong>{c.name}</strong><span>{countOf(c.id)} template{countOf(c.id) === 1 ? '' : 's'}</span></span>
            </button>
          ))}
          {loading && <Skeleton kind="list" />}
          {!loading && !data.campaigns.length && <p className="admin-empty">No campaigns yet. Create one in Campaigns.</p>}
          {query && data.campaigns.length > 0 && !visible.length && <p className="admin-empty">No campaigns match.</p>}
        </aside>

        <section className="sms-tpl-main">
          {loading && <Skeleton kind="tiles" rows={4} />}
          {campaign && (
            <>
              <div className="sms-tpl-head">
                <h3>{campaign.name} templates</h3>
                {!editing && <button type="button" className="btn btn-sm btn-primary" onClick={() => { setMsg(null); setEditing({ name: '', body: '' }); }}><Plus size={14} /> New template</button>}
              </div>
              {msg && <div className={msg.ok ? 'success-msg' : 'error-msg'}>{msg.text}</div>}

              {editing && (
                <form className="sms-tpl-card editing" onSubmit={save}>
                  <label>Name
                    <input value={editing.name} maxLength={100} onChange={(e) => setEditing({ ...editing, name: e.target.value })} autoFocus />
                  </label>
                  <label>Message
                    <textarea rows={4} maxLength={MAX_MESSAGE} value={editing.body} onChange={(e) => setEditing({ ...editing, body: e.target.value })} />
                  </label>
                  <div className="sms-tpl-actions">
                    <span className="sms-tpl-meta">{editing.body.length} characters</span>
                    <button type="button" className="btn btn-sm btn-secondary" onClick={() => setEditing(null)}>Cancel</button>
                    <button type="submit" className="btn btn-sm btn-primary" disabled={busy || !editing.name.trim() || !editing.body.trim()}>{busy ? 'Saving…' : 'Save'}</button>
                  </div>
                </form>
              )}

              {list.length > 0 && (
                <div className="sms-tpl-grid">
                  {list.map((t) => (editing && editing.id === t.id ? null : (
                    <article key={t.id} className="sms-tpl-card">
                      <div className="sms-tpl-text">
                        <strong>{t.name}</strong>
                        <p>{t.body}</p>
                        <span className="sms-tpl-meta">{t.body.length} characters{t.created_by_name ? ` · by ${t.created_by_name}` : ''} · {new Date(t.updated_at).toLocaleDateString()}</span>
                      </div>
                      <button
                        type="button"
                        className="sms-tpl-more"
                        title="Actions"
                        aria-label={`Actions for ${t.name}`}
                        aria-haspopup="menu"
                        onClick={(e) => {
                          const b = e.currentTarget.getBoundingClientRect();
                          setMenu({
                            x: b.right - 160,
                            y: b.bottom + 4,
                            items: [
                              { label: 'Edit', onClick: () => { setMsg(null); setEditing({ id: t.id, name: t.name, body: t.body }); } },
                              { label: 'Delete', onClick: () => remove(t), danger: true },
                            ],
                          });
                        }}
                      >
                        <MoreVertical size={16} />
                      </button>
                    </article>
                  )))}
                </div>
              )}
              {!list.length && !editing && <p className="admin-empty">No templates for {campaign.name} yet. Add one with New template.</p>}
            </>
          )}
          {!campaign && msg && <div className={msg.ok ? 'success-msg' : 'error-msg'}>{msg.text}</div>}
        </section>
      </div>
      {menu && <GridContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
}
