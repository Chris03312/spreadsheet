import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Search, ArrowDownAZ, ArrowUpZA, ArrowDown10, ArrowUp01, X } from 'lucide-react';

// One column's filter, like Google Sheets: sort (A-Z / Z-A, highest / lowest, by
// colour; click again to flip), tick the values to show (with how many rows have
// each), and/or "Text contains". Everything is shared with everyone in the tab.
// criterion: { values?, contains? } or undefined; sort: this column's sort or null.
// View-only people can look but not change it.
const MAX_LISTED = 300; // drawing thousands of checkboxes freezes the page; search finds the rest

function FilterMenu({ col, x, y, title, valuesUrl, headers, criterion, sort, canChange, onApply, onSort, onClose }) {
  const ref = useRef(null);
  const [values, setValues] = useState(null); // [{ value, count }]
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [checked, setChecked] = useState(null); // Set of values to show
  const [contains, setContains] = useState((criterion && criterion.contains) || '');
  const [colors, setColors] = useState({ fills: [], texts: [] });
  // The ticks start from the saved filter once; a sort saved meanwhile must not reset them.
  const criterionRef = useRef(criterion);

  useEffect(() => {
    let alive = true;
    fetch(valuesUrl, { headers })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error())))
      .then((d) => {
        if (!alive) return;
        const list = d.values || [];
        setValues(list);
        setTruncated(!!d.truncated);
        setColors({ fills: d.fills || [], texts: d.texts || [] });
        const saved = criterionRef.current;
        setChecked(new Set(saved && saved.values ? saved.values : list.map((v) => v.value)));
      })
      .catch(() => alive && setError('Could not load this column’s values.'));
    return () => { alive = false; };
  }, [valuesUrl, headers]);

  useEffect(() => {
    const close = (e) => { if (e.type === 'keydown' ? e.key === 'Escape' : !(ref.current && ref.current.contains(e.target))) onClose(); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [onClose]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (values || []).filter((v) => !q || v.value.toLowerCase().includes(q));
  }, [values, search]);

  const toggle = (value) => setChecked((prev) => {
    const next = new Set(prev);
    if (next.has(value)) next.delete(value); else next.add(value);
    return next;
  });
  const setAll = (on) => setChecked((prev) => {
    const next = new Set(prev);
    shown.forEach((v) => (on ? next.add(v.value) : next.delete(v.value)));
    return next;
  });

  const apply = () => {
    const all = !truncated && values && checked && values.every((v) => checked.has(v.value));
    const out = {};
    if (!all && checked) out.values = [...checked];
    if (contains.trim()) out.contains = contains.trim();
    onApply(col, Object.keys(out).length ? out : null);
  };

  const left = Math.max(4, Math.min(x, window.innerWidth - 268));
  const top = Math.max(4, Math.min(y, window.innerHeight - 420));
  const locked = !canChange;

  return (
    <div ref={ref} className="grid-context-menu filter-menu" role="dialog" aria-label={`Filter ${title}`} style={{ left, top }}>
      <div className="filter-menu-title">Filter “{title || 'column'}”</div>
      {locked && <div className="filter-menu-note">View only: you can see this filter but not change it.</div>}
      <div className="filter-menu-label">Sort</div>
      <div className="filter-menu-sorts">
        {(() => {
          const az = sort && sort.by === 'az';
          const num = sort && sort.by === 'num';
          // Click again to flip: A→Z then Z→A; highest→lowest then lowest→highest.
          return (
            <>
              <button type="button" className={`filter-menu-sort${az ? ' on' : ''}`} disabled={locked} aria-pressed={!!az}
                onClick={() => onSort({ col, by: 'az', dir: az && sort.dir === 'asc' ? 'desc' : 'asc' })}
                title="Alphabetical; click again to reverse">
                {az && sort.dir === 'desc' ? <><ArrowUpZA size={14} /> Z → A</> : <><ArrowDownAZ size={14} /> A → Z</>}
              </button>
              <button type="button" className={`filter-menu-sort${num ? ' on' : ''}`} disabled={locked} aria-pressed={!!num}
                onClick={() => onSort({ col, by: 'num', dir: num && sort.dir === 'desc' ? 'asc' : 'desc' })}
                title="By number; click again to reverse">
                {num && sort.dir === 'asc' ? <><ArrowUp01 size={14} /> Lowest → highest</> : <><ArrowDown10 size={14} /> Highest → lowest</>}
              </button>
            </>
          );
        })()}
      </div>
      <div className="filter-menu-label">Sort by colour</div>
      {(
        <div className="filter-menu-colors">
          {[['fill', 'Fill colour', colors.fills], ['text', 'Text colour', colors.texts]].map(([by, label, list]) => (
            <div key={by} className="filter-menu-color-row">
              <span>{label}:</span>
              {!values && !error && <span className="filter-menu-none">…</span>}
              {values && list.length === 0 && <span className="filter-menu-none">none in this column</span>}
              {list.map((c) => {
                const on = sort && sort.by === by && sort.color === c;
                return (
                  <button key={c} type="button" className={`filter-menu-swatch${on ? ' on' : ''}`} style={by === 'fill' ? { background: c } : { color: c }}
                    disabled={locked} aria-pressed={!!on} title={on ? 'Click again to remove this sort' : `${c} first`} aria-label={`Sort by ${label.toLowerCase()} ${c}`}
                    onClick={() => onSort(on ? null : { col, by, color: c })}>
                    {by === 'text' ? 'A' : ''}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
      {sort && !locked && (
        <button type="button" className="filter-menu-unsort" onClick={() => onSort(null)}><X size={12} /> Remove sort</button>
      )}
      <label className="filter-menu-label" htmlFor="filter-contains">Text contains</label>
      <input
        id="filter-contains"
        className="filter-menu-input"
        value={contains}
        onChange={(e) => setContains(e.target.value)}
        disabled={locked}
        placeholder="Any text"
      />
      <div className="filter-menu-label">Filter by values</div>
      <div className="filter-menu-actions">
        <button type="button" onClick={() => setAll(true)} disabled={locked || !values}>Select all</button>
        <button type="button" onClick={() => setAll(false)} disabled={locked || !values}>Clear</button>
      </div>
      <div className="filter-menu-search">
        <Search size={13} aria-hidden="true" />
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search values" aria-label="Search values" />
      </div>
      <div className="filter-menu-list">
        {error && <div className="filter-menu-note">{error}</div>}
        {!values && !error && <div className="filter-menu-note"><Loader2 size={13} className="spin" /> Loading…</div>}
        {values && shown.slice(0, MAX_LISTED).map((v) => (
          <label key={v.value} className="filter-menu-item">
            <input type="checkbox" checked={!!checked && checked.has(v.value)} onChange={() => toggle(v.value)} disabled={locked} />
            <span className="filter-menu-value">{v.value === '' ? '(Blanks)' : v.value}</span>
            <span className="filter-menu-count">{v.count.toLocaleString()}</span>
          </label>
        ))}
        {values && !shown.length && <div className="filter-menu-note">No values match.</div>}
        {shown.length > MAX_LISTED && <div className="filter-menu-note">Showing {MAX_LISTED} of {shown.length.toLocaleString()} values. Search to find the others; Select all / Clear cover every match.</div>}
        {truncated && <div className="filter-menu-note">Only the first 5,000 values are listed; use Text contains for the rest.</div>}
      </div>
      <div className="filter-menu-footer">
        <button type="button" className="btn btn-sm btn-secondary" onClick={onClose}>{locked ? 'Close' : 'Cancel'}</button>
        {!locked && <button type="button" className="btn btn-sm btn-primary" onClick={apply} disabled={!values}>OK</button>}
      </div>
    </div>
  );
}

// Memo: the sheet re-renders on every page of rows it loads; the menu only when its own props change.
export default React.memo(FilterMenu);
