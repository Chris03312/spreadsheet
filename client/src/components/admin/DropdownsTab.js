import React, { useState, useEffect, useMemo, useRef } from 'react';
import { usePaged } from './Pager';
import { Save, Trash2, XCircle, Plus, Copy, GripVertical, ChevronRight, Search, Globe, ListChecks, X, Pencil } from 'lucide-react';
import { useConfirm } from '../ConfirmDialog';
import Skeleton from '../Skeleton';

const clientOf = (name) => String(name || '').trim().split(' ')[0].toUpperCase();
const sameList = (a = [], b = []) => a.length === b.length && a.every((v, i) => v === b[i]);

// Admin picks which column names become dropdowns and their options, either
// for all campaigns (Universal) or for one campaign. A campaign's list for a
// column replaces the universal list for that column in its spreadsheets.
// Left: Universal + the campaigns. Right: one collapsible row per column; its
// options are a list that can be dragged to reorder.
export default function DropdownsTab({ headers, readOnly }) {
  const confirm = useConfirm();
  const [editOpt, setEditOpt] = useState(null); // { header, index, text } option being renamed
  // Options renamed since the last save, per field: new text -> text the cells hold now.
  const renamesRef = useRef({});
  const [renaming, setRenaming] = useState(null); // { header, text } field being renamed
  const [campaigns, setCampaigns] = useState([]);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState(''); // '' = universal, else campaign id
  const [loading, setLoading] = useState(true);
  const [columns, setColumns] = useState([]); // this scope's [{ column_header, options }]
  const [saved, setSaved] = useState({}); // header -> options as on the server
  const [inherited, setInherited] = useState([]); // universal columns this campaign doesn't override
  const [open, setOpen] = useState({}); // header -> expanded
  const [adding, setAdding] = useState(false);
  const [newHeader, setNewHeader] = useState('');
  const [newOption, setNewOption] = useState({}); // header -> text being typed
  const [dragOpt, setDragOpt] = useState(null); // { header, index } option being dragged
  const [dragOverOpt, setDragOverOpt] = useState(null); // { header, index } option being hovered
  const [msg, setMsg] = useState(null); // { type, text }

  useEffect(() => {
    fetch('/api/campaigns', { headers })
      .then((res) => res.json())
      .then((data) => setCampaigns(Array.isArray(data) ? data : []))
      .catch(() => {});
  }, [headers]);

  useEffect(() => {
    const get = (campaignId) =>
      fetch(`/api/spreadsheets/dropdowns${campaignId ? `?campaign_id=${campaignId}` : ''}`, { headers })
        .then((res) => res.json())
        .then((data) => (Array.isArray(data) ? data : []));
    setMsg(null);
    setOpen({});
    setLoading(true);
    Promise.all([get(scope), scope ? get('') : Promise.resolve([])])
      .then(([own, universal]) => {
        setColumns(own);
        setSaved(Object.fromEntries(own.map((c) => [c.column_header, c.options])));
        const mine = new Set(own.map((c) => c.column_header.toLowerCase()));
        setInherited(universal.filter((c) => !mine.has(c.column_header.toLowerCase())));
      })
      .catch(() => setMsg({ type: 'error', text: 'Failed to load dropdowns.' }))
      .finally(() => setLoading(false));
  }, [headers, scope]);

  const scopeName = scope ? (campaigns.find((c) => String(c.id) === String(scope)) || {}).name || 'this campaign' : 'all campaigns';

  const setOptions = (header, options) =>
    setColumns((prev) => prev.map((c) => (c.column_header === header ? { ...c, options } : c)));

  const save = async (header, options) => {
    const pending = renamesRef.current[header] || {};
    const renames = Object.entries(pending).filter(([to]) => options.includes(to)).map(([to, from]) => ({ from, to }));
    const res = await fetch('/api/spreadsheets/dropdowns', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ campaign_id: scope ? Number(scope) : null, column_header: header, options, renames }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMsg({ type: 'error', text: data.error || 'Failed to save dropdown.' });
      return;
    }
    delete renamesRef.current[header];
    if (options.length === 0) {
      setColumns((prev) => prev.filter((c) => c.column_header !== header));
      setSaved((prev) => { const next = { ...prev }; delete next[header]; return next; });
      setMsg({ type: 'success', text: `Removed "${header}" from ${scopeName}.` });
    } else {
      setOptions(header, data.options);
      setSaved((prev) => ({ ...prev, [header]: data.options }));
      const fixed = data.updated_cells ? ` Updated ${data.updated_cells.toLocaleString()} cell${data.updated_cells === 1 ? '' : 's'} that had the old text.` : '';
      setMsg({ type: 'success', text: `Saved ${data.options.length} option${data.options.length === 1 ? '' : 's'} for "${header}" (${scopeName}).${fixed}` });
    }
  };

  const removeColumn = async (col) => {
    const ok = await confirm({
      title: 'Remove dropdown column?',
      message: `Remove “${col.column_header}” and its options from ${scopeName}?`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    if (saved[col.column_header]) save(col.column_header, []);
    else setColumns((prev) => prev.filter((c) => c.column_header !== col.column_header)); // never saved
  };

  const addColumn = (header, options = []) => {
    if (!header) return;
    if (columns.some((c) => c.column_header.toLowerCase() === header.toLowerCase())) {
      setMsg({ type: 'error', text: `"${header}" already exists — edit its options below.` });
      return;
    }
    setColumns((prev) => [...prev, { column_header: header, options }]);
    setInherited((prev) => prev.filter((c) => c.column_header.toLowerCase() !== header.toLowerCase()));
    setOpen((prev) => ({ ...prev, [header]: true }));
    setMsg({ type: 'success', text: `Added "${header}" to ${scopeName}. Set its options and click Save.` });
  };

  const addOption = (col) => {
    const text = (newOption[col.column_header] || '').trim();
    if (!text) return;
    if (col.options.includes(text)) {
      setMsg({ type: 'error', text: `"${text}" already exists in "${col.column_header}".` });
      return;
    }
    setOptions(col.column_header, [...col.options, text]);
    setNewOption((prev) => ({ ...prev, [col.column_header]: '' }));
  };

  const onEnter = (fn) => (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      fn();
    }
  };

  // ---- Renaming ----

  // An option's new text (the list then shows Unsaved; Save stores it).
  const commitOption = () => {
    if (!editOpt) return;
    const col = columns.find((c) => c.column_header === editOpt.header);
    const text = editOpt.text.trim();
    setEditOpt(null);
    if (!col || !text || text === col.options[editOpt.index]) return;
    if (col.options.some((o, j) => j !== editOpt.index && o.toLowerCase() === text.toLowerCase())) {
      setMsg({ type: 'error', text: `"${text}" already exists in "${col.column_header}".` });
      return;
    }
    const old = col.options[editOpt.index];
    // Remember what the cells hold (the saved text), even after several renames.
    const map = { ...(renamesRef.current[col.column_header] || {}) };
    // An option added since the last save has no cells yet: nothing to rename there.
    let original = map[old];
    if (original === undefined) original = (saved[col.column_header] || []).includes(old) ? old : null;
    delete map[old];
    if (original !== null && original !== text) map[text] = original;
    renamesRef.current[col.column_header] = map;
    setOptions(col.column_header, col.options.map((o, j) => (j === editOpt.index ? text : o)));
  };

  // A field's new name: saved lists are renamed on the server at once.
  const commitRename = async () => {
    if (!renaming) return;
    const from = renaming.header;
    const to = renaming.text.replace(/\s+/g, ' ').trim();
    setRenaming(null);
    if (!to || to === from) return;
    if (columns.some((c) => c.column_header !== from && c.column_header.toLowerCase() === to.toLowerCase())) {
      setMsg({ type: 'error', text: `"${to}" already exists — pick another name.` });
      return;
    }
    if (saved[from]) {
      const res = await fetch('/api/spreadsheets/dropdowns/rename', {
        method: 'POST',
        headers,
        body: JSON.stringify({ campaign_id: scope ? Number(scope) : null, from, to }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setMsg({ type: 'error', text: data.error || 'Rename failed.' }); return; }
    }
    const move = (obj) => { if (!(from in obj)) return obj; const next = { ...obj, [to]: obj[from] }; delete next[from]; return next; };
    renamesRef.current = move(renamesRef.current);
    setColumns((prev) => prev.map((c) => (c.column_header === from ? { ...c, column_header: to } : c)));
    setSaved(move);
    setOpen(move);
    setNewOption(move);
    setMsg({ type: 'success', text: `Renamed "${from}" to "${to}" (${scopeName}). Spreadsheet columns need the header "${to}" to use this list.` });
  };

  const editKeys = (commit, cancel) => (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commit(); }
    else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
  };

  // ---- Reordering options (drag and drop) ----

  const dropOption = (col, to) => {
    const from = dragOpt && dragOpt.header === col.column_header ? dragOpt.index : -1;
    setDragOpt(null);
    setDragOverOpt(null);
    if (from < 0 || from === to) return;
    const next = [...col.options];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setOptions(col.column_header, next);
    if (saved[col.column_header]) save(col.column_header, next); // positions are stored in list order
  };

  const pickScope = async (value) => {
    if (String(value) === String(scope)) return;
    const unsaved = columns.some((c) => !sameList(c.options, saved[c.column_header]));
    if (unsaved && !(await confirm({ title: 'Discard changes?', message: `Some lists in ${scopeName} aren't saved.`, confirmLabel: 'Discard', danger: true }))) return;
    renamesRef.current = {};
    setScope(String(value));
  };

  const visibleCampaigns = useMemo(() => {
    const q = query.trim().toLowerCase();
    return campaigns.filter((c) => !q || c.name.toLowerCase().includes(q));
  }, [campaigns, query]);

  const toggle = (header) => setOpen((prev) => ({ ...prev, [header]: !prev[header] }));

  const { pageItems: pageColumns, pager } = usePaged(columns, scope);

  return (
    <div className="admin-tab-body">
      <div className="admin-page-head">
        <div>
          <h2>Dropdowns</h2>
          <p className="page-subtitle">Columns whose header matches one of these names become dropdowns; agents can only pick from their options.</p>
        </div>
      </div>

      <div className="campaign-split">
        <aside className="campaign-list" aria-label="Where the lists apply">
          <label className="campaign-search">
            <Search size={15} aria-hidden="true" />
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search campaigns" aria-label="Search campaigns" />
          </label>
          <button type="button" className={`campaign-item${scope === '' ? ' active' : ''}`} aria-current={scope === '' ? 'true' : undefined} onClick={() => pickScope('')}>
            <span className="campaign-item-avatar"><Globe size={15} /></span>
            <span className="campaign-item-text"><strong>Universal (all campaigns)</strong><span>Applies to every campaign</span></span>
          </button>
          {visibleCampaigns.map((c) => (
            <button key={c.id} type="button" className={`campaign-item${String(c.id) === scope ? ' active' : ''}`} aria-current={String(c.id) === scope ? 'true' : undefined} onClick={() => pickScope(c.id)}>
              <span className="campaign-item-avatar">{clientOf(c.name).charAt(0) || '?'}</span>
              <span className="campaign-item-text"><strong>{c.name}</strong><span>Own lists replace Universal</span></span>
            </button>
          ))}
          {query && !visibleCampaigns.length && <p className="admin-empty">No campaigns match.</p>}
        </aside>

        <fieldset className="dd-main readonly-fieldset" disabled={readOnly}>
          {readOnly && <div className="readonly-note" role="note">Only the System Administrator can change these settings.</div>}
          <section className="dd-intro">
            <span className="call-card-icon"><ListChecks size={20} /></span>
            <div className="dd-intro-text">
              <h3>Dropdown fields · {scope ? scopeName : 'Universal'}</h3>
              <p>
                {scope
                  ? `${scopeName}'s own list for a column replaces the Universal one in its spreadsheets. Columns it doesn't override use the Universal list (shown below).`
                  : 'Universal lists apply to every campaign, unless a campaign has its own list for that column.'}
                {' '}The order of the End-of-call form is set in Call Settings.
              </p>
            </div>
            {adding ? (
              <form className="campaign-add-form dd-add-form" onSubmit={(e) => { e.preventDefault(); addColumn(newHeader.trim()); setNewHeader(''); setAdding(false); }}>
                <input autoFocus type="text" value={newHeader} onChange={(e) => setNewHeader(e.target.value)} placeholder="Column name, e.g. Call Result" aria-label="New column name" maxLength={255} />
                <button type="submit" className="btn btn-sm btn-primary" disabled={!newHeader.trim()}>Add</button>
                <button type="button" className="btn btn-sm btn-secondary" onClick={() => { setAdding(false); setNewHeader(''); }} aria-label="Cancel"><X size={14} /></button>
              </form>
            ) : (
              <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}><Plus size={15} /> New field</button>
            )}
          </section>

          {msg && <div className={msg.type === 'error' ? 'error-msg' : 'success-msg'}>{msg.text}</div>}

          {loading && columns.length === 0 && <Skeleton kind="table" rows={8} />}
          {!loading && columns.length === 0 && <p className="admin-empty">No dropdown fields for {scopeName} yet. Add one with New field.</p>}

          {pageColumns.map((col) => {
            const isOpen = !!open[col.column_header];
            const dirty = !sameList(col.options, saved[col.column_header]);
            const bodyId = `dd-${col.column_header.replace(/\W+/g, '-')}`;
            return (
              <section key={col.column_header} className={`dd-row${isOpen ? ' open' : ''}`}>
                <div className="dd-row-head">
                  {renaming && renaming.header === col.column_header ? (
                    <input
                      autoFocus
                      className="dd-rename-input"
                      value={renaming.text}
                      onChange={(e) => setRenaming({ ...renaming, text: e.target.value })}
                      onKeyDown={editKeys(commitRename, () => setRenaming(null))}
                      onBlur={commitRename}
                      maxLength={255}
                      aria-label={`New name for ${col.column_header}`}
                    />
                  ) : (
                    <button type="button" className="dd-toggle" aria-expanded={isOpen} aria-controls={bodyId} onClick={() => toggle(col.column_header)}>
                      <ChevronRight size={16} className="dd-chevron" aria-hidden="true" />
                      <strong>{col.column_header}</strong>
                      <span className="dd-count">{col.options.length} option{col.options.length === 1 ? '' : 's'}</span>
                    </button>
                  )}
                  <button className="wrapup-btn" onClick={() => setRenaming({ header: col.column_header, text: col.column_header })} aria-label={`Rename ${col.column_header}`} title="Rename field">
                    <Pencil size={14} />
                  </button>
                  {dirty && <span className="dd-unsaved">Unsaved</span>}
                  <span className="dd-badge">Dropdown</span>
                  {dirty && (
                    <button className="btn btn-sm btn-primary" onClick={() => save(col.column_header, col.options)}>
                      <Save size={13} /> Save
                    </button>
                  )}
                  <button className="wrapup-btn" onClick={() => removeColumn(col)} aria-label={`Remove ${col.column_header}`} title="Remove">
                    <Trash2 size={15} />
                  </button>
                </div>
                {isOpen && (
                  <div className="dd-row-body" id={bodyId}>
                    <div className="dropdown-options-list">
                      {col.options.length === 0 && (
                        <span className="admin-cell-muted">No options yet — type one below and press Enter.</span>
                      )}
                      {col.options.map((opt, i) => {
                        const isDragged = dragOpt && dragOpt.header === col.column_header && dragOpt.index === i;
                        const isOver = dragOverOpt && dragOverOpt.header === col.column_header && dragOverOpt.index === i;
                        return (
                          <div
                            key={`${opt}-${i}`}
                            className={`dropdown-option-row${isDragged ? ' dragging' : ''}${isOver ? ' drag-over' : ''}`}
                            draggable
                            title="Drag to reorder"
                            onDragStart={(e) => { setDragOpt({ header: col.column_header, index: i }); e.dataTransfer.effectAllowed = 'move'; }}
                            onDragEnd={() => { setDragOpt(null); setDragOverOpt(null); }}
                            onDragOver={(e) => { e.preventDefault(); setDragOverOpt({ header: col.column_header, index: i }); }}
                            onDragLeave={() => setDragOverOpt((v) => (v && v.header === col.column_header && v.index === i ? null : v))}
                            onDrop={(e) => { e.preventDefault(); dropOption(col, i); }}
                          >
                            <GripVertical size={14} className="dropdown-option-grip" aria-hidden="true" />
                            {editOpt && editOpt.header === col.column_header && editOpt.index === i ? (
                              <input
                                autoFocus
                                className="dropdown-option-input"
                                value={editOpt.text}
                                onChange={(e) => setEditOpt({ ...editOpt, text: e.target.value })}
                                onKeyDown={editKeys(commitOption, () => setEditOpt(null))}
                                onBlur={commitOption}
                                aria-label={`New text for ${opt}`}
                              />
                            ) : (
                              <span className="dropdown-option-text" onDoubleClick={() => setEditOpt({ header: col.column_header, index: i, text: opt })} title="Double-click to rename">{opt}</span>
                            )}
                            <button
                              className="dropdown-option-remove"
                              onClick={() => setEditOpt({ header: col.column_header, index: i, text: opt })}
                              title="Rename"
                              aria-label={`Rename option ${opt}`}
                            >
                              <Pencil size={12} />
                            </button>
                            <button
                              className="dropdown-option-remove"
                              onClick={() => setOptions(col.column_header, col.options.filter((_, j) => j !== i))}
                              title="Remove"
                              aria-label={`Remove option ${opt}`}
                            >
                              <XCircle size={13} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                    <div className="dropdown-add-row">
                      <input
                        type="text"
                        value={newOption[col.column_header] || ''}
                        onChange={(e) => setNewOption((prev) => ({ ...prev, [col.column_header]: e.target.value }))}
                        onKeyDown={onEnter(() => addOption(col))}
                        placeholder="Type an option and press Enter"
                        className="dropdown-add-input"
                        aria-label={`New option for ${col.column_header}`}
                      />
                      <button
                        className="btn btn-sm btn-secondary"
                        onClick={() => addOption(col)}
                        disabled={!(newOption[col.column_header] || '').trim()}
                      >
                        Add
                      </button>
                    </div>
                  </div>
                )}
              </section>
            );
          })}
          {pager}

          {scope && inherited.length > 0 && (
            <>
              <h3 className="dd-subhead">From Universal <span className="admin-cell-muted">— used by {scopeName} as-is. Override one to give it its own list.</span></h3>
              {inherited.map((col) => {
                const key = `u:${col.column_header}`;
                const isOpen = !!open[key];
                return (
                  <section key={key} className="dd-row dd-row-inherited">
                    <div className="dd-row-head">
                      <button type="button" className="dd-toggle" aria-expanded={isOpen} onClick={() => toggle(key)}>
                        <ChevronRight size={16} className="dd-chevron" aria-hidden="true" />
                        <strong>{col.column_header}</strong>
                        <span className="dd-count">{col.options.length} option{col.options.length === 1 ? '' : 's'}</span>
                      </button>
                      <span className="dd-badge">Universal</span>
                      <button className="btn btn-sm btn-secondary" onClick={() => addColumn(col.column_header, [...col.options])}>
                        <Copy size={13} /> Override
                      </button>
                    </div>
                    {isOpen && (
                      <div className="dd-row-body">
                        <div className="dropdown-options-list">
                          {col.options.map((opt) => (
                            <div key={opt} className="dropdown-option-row static">
                              <span className="dropdown-option-text">{opt}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </section>
                );
              })}
            </>
          )}
        </fieldset>
      </div>
    </div>
  );
}
