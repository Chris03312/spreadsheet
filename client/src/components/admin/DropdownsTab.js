import React, { useState, useEffect } from 'react';
import { Save, Trash2, XCircle, Plus, Copy, GripVertical } from 'lucide-react';
import { useConfirm } from '../ConfirmDialog';

// Admin picks which column names become dropdowns and their options, either
// for all campaigns (Universal) or for one campaign. A campaign's list for a
// column replaces the universal list for that column in its spreadsheets.
// Each column's options are a list that can be dragged to reorder.
export default function DropdownsTab({ headers }) {
  const confirm = useConfirm();
  const [campaigns, setCampaigns] = useState([]);
  const [scope, setScope] = useState(''); // '' = universal, else campaign id
  const [columns, setColumns] = useState([]); // this scope's [{ column_header, options }]
  const [inherited, setInherited] = useState([]); // universal columns this campaign doesn't override
  const [newHeader, setNewHeader] = useState('');
  const [newOption, setNewOption] = useState({}); // header -> text being typed
  const [dragOpt, setDragOpt] = useState(null); // { header, index } option being dragged
  const [dragOverOpt, setDragOverOpt] = useState(null); // { header, index } option being hovered
  const [msg, setMsg] = useState('');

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
    setMsg('');
    Promise.all([get(scope), scope ? get('') : Promise.resolve([])])
      .then(([own, universal]) => {
        setColumns(own);
        const mine = new Set(own.map((c) => c.column_header.toLowerCase()));
        setInherited(universal.filter((c) => !mine.has(c.column_header.toLowerCase())));
      })
      .catch(() => setMsg('Failed to load dropdowns.'));
  }, [headers, scope]);

  const scopeName = scope ? (campaigns.find((c) => String(c.id) === String(scope)) || {}).name || 'this campaign' : 'all campaigns';

  const setOptions = (header, options) =>
    setColumns((prev) => prev.map((c) => (c.column_header === header ? { ...c, options } : c)));

  const save = async (header, options) => {
    const res = await fetch('/api/spreadsheets/dropdowns', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ campaign_id: scope ? Number(scope) : null, column_header: header, options }),
    });
    const data = await res.json();
    if (!res.ok) {
      setMsg(data.error || 'Failed to save dropdown.');
      return;
    }
    if (options.length === 0) {
      setColumns((prev) => prev.filter((c) => c.column_header !== header));
      setMsg(`Removed "${header}" from ${scopeName}.`);
    } else {
      setOptions(header, data.options);
      setMsg(`Saved ${data.options.length} option${data.options.length === 1 ? '' : 's'} for "${header}" (${scopeName}).`);
    }
  };

  const removeColumn = async (col) => {
    const ok = await confirm({
      title: 'Remove dropdown column?',
      message: `Remove “${col.column_header}” and its options from ${scopeName}?`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (ok) save(col.column_header, []);
  };

  const addColumn = (header, options = []) => {
    if (!header) return;
    if (columns.some((c) => c.column_header.toLowerCase() === header.toLowerCase())) {
      setMsg(`"${header}" already exists — edit its options below.`);
      return;
    }
    setColumns((prev) => [...prev, { column_header: header, options }]);
    setInherited((prev) => prev.filter((c) => c.column_header.toLowerCase() !== header.toLowerCase()));
    setMsg(`Added "${header}" to ${scopeName}. Set its options and click Save.`);
  };

  const addOption = (col) => {
    const text = (newOption[col.column_header] || '').trim();
    if (!text) return;
    if (col.options.includes(text)) {
      setMsg(`"${text}" already exists in "${col.column_header}".`);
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
    save(col.column_header, next); // positions are stored in list order
  };

  return (
    <div className="admin-tab-body">
      <section className="admin-section">
        <h2>Dropdowns</h2>
        <p className="page-subtitle">
          Any spreadsheet column whose header matches one of these names becomes a dropdown, and
          agents can only pick from its options. Universal options apply to every campaign; a
          campaign's own list for a column replaces the universal one in that campaign.
        </p>

        <div className="form-group" style={{ maxWidth: 320 }}>
          <label>Editing options for</label>
          <select value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="">Universal (all campaigns)</option>
            {campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>

        {msg && <div className="success-msg">{msg}</div>}

        <div className="dropdown-new-row dropdown-new-row-top">
          <div className="form-group">
            <label>New column name</label>
            <input
              type="text"
              value={newHeader}
              onChange={(e) => setNewHeader(e.target.value)}
              onKeyDown={onEnter(() => { addColumn(newHeader.trim()); setNewHeader(''); })}
              placeholder="e.g. Call Result"
            />
          </div>
          <button className="btn btn-primary" onClick={() => { addColumn(newHeader.trim()); setNewHeader(''); }} disabled={!newHeader.trim()}>
            <Plus size={15} /> Add Column
          </button>
        </div>

        {columns.length === 0 ? (
          <p className="admin-empty">No dropdown columns for {scopeName} yet. Add one above.</p>
        ) : (
          <div className="dropdown-columns-list">
            {columns.map((col) => (
              <div key={col.column_header} className="dropdown-column-card">
                <div className="dropdown-column-header">
                  <strong>{col.column_header}</strong>
                  <div className="dropdown-column-actions">
                    <button className="btn btn-sm btn-primary" onClick={() => save(col.column_header, col.options)}>
                      <Save size={13} /> Save
                    </button>
                    <button className="btn btn-sm btn-danger" onClick={() => removeColumn(col)}>
                      <Trash2 size={13} /> Remove
                    </button>
                  </div>
                </div>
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
                        <span className="dropdown-option-text">{opt}</span>
                        <button
                          className="dropdown-option-remove"
                          onClick={() => setOptions(col.column_header, col.options.filter((_, j) => j !== i))}
                          title="Remove"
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
            ))}
          </div>
        )}

        {scope && inherited.length > 0 && (
          <div style={{ marginTop: 24 }}>
            <h3 style={{ fontSize: 14, marginBottom: 6 }}>Inherited from Universal</h3>
            <p className="page-subtitle">
              These apply to {scopeName} as-is. Override one to give this campaign its own list instead.
            </p>
            <div className="dropdown-columns-list">
              {inherited.map((col) => (
                <div key={col.column_header} className="dropdown-column-card" style={{ opacity: 0.75 }}>
                  <div className="dropdown-column-header">
                    <strong>{col.column_header}</strong>
                    <div className="dropdown-column-actions">
                      <button className="btn btn-sm btn-secondary" onClick={() => addColumn(col.column_header, [...col.options])}>
                        <Copy size={13} /> Override
                      </button>
                    </div>
                  </div>
                  <div className="dropdown-options-list">
                    {col.options.map((opt) => (
                      <div key={opt} className="dropdown-option-row static">
                        <span className="dropdown-option-text">{opt}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
