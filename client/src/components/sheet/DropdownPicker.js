import React, { useEffect, useMemo, useRef, useState } from 'react';

// A cell's dropdown list, like Google Sheets: opens under the cell (above it when
// there's no room), scrolls, shows each option as a chip and marks the current one.
// Typing filters; Up/Down/Enter pick, Escape closes.
// cell: { x, y, width, height } on screen.
export default function DropdownPicker({ cell, value, options, onPick, onClose }) {
  const boxRef = useRef(null);
  const listRef = useRef(null);
  const [query, setQuery] = useState('');
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? options.filter((o) => o.toLowerCase().includes(q)) : options;
  }, [options, query]);
  const [active, setActive] = useState(() => Math.max(0, options.indexOf(value)));

  useEffect(() => {
    const close = (e) => { if (boxRef.current && !boxRef.current.contains(e.target)) onClose(); };
    window.addEventListener('mousedown', close, true);
    return () => window.removeEventListener('mousedown', close, true);
  }, [onClose]);
  useEffect(() => { setActive((a) => Math.min(a, Math.max(0, shown.length - 1))); }, [shown.length]);
  useEffect(() => { // keep the active option in view
    const el = listRef.current && listRef.current.children[active];
    if (el) el.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const below = window.innerHeight - (cell.y + cell.height) - 8;
  const above = cell.y - 8;
  const up = below < 220 && above > below;
  const style = {
    left: Math.max(4, Math.min(cell.x, window.innerWidth - 284)),
    minWidth: Math.max(cell.width, 200),
    maxHeight: Math.min(400, up ? above : below),
    ...(up ? { bottom: window.innerHeight - cell.y + 2 } : { top: cell.y + cell.height + 2 }),
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(shown.length - 1, a + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (shown[active] !== undefined) onPick(shown[active]); }
  };

  return (
    <div ref={boxRef} className="dd-picker" style={style} role="dialog" aria-label="Choose a value">
      <input
        className="dd-picker-search"
        autoFocus
        value={query}
        onChange={(e) => { setQuery(e.target.value); setActive(0); }}
        onKeyDown={onKeyDown}
        placeholder={value || 'Search…'}
        aria-label="Filter the options"
      />
      <div className="dd-picker-list" ref={listRef} role="listbox">
        {shown.map((o, i) => (
          <button
            key={o}
            type="button"
            role="option"
            aria-selected={o === value}
            className={`dd-picker-item${i === active ? ' active' : ''}${o === value ? ' current' : ''}`}
            onMouseEnter={() => setActive(i)}
            onClick={() => onPick(o)}
          >
            <span className="dd-chip">{o}</span>
          </button>
        ))}
        {!shown.length && <div className="dd-picker-empty">No match</div>}
      </div>
      {value && <button type="button" className="dd-picker-clear" onClick={() => onPick('')}>Clear</button>}
    </div>
  );
}
