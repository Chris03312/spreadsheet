import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, ChevronUp, ChevronDown, X } from 'lucide-react';
import { cellRef } from '../../lib/format';

// In-app find for the canvas grid. The browser's Ctrl+F cannot see FortuneSheet
// cells, so this searches the snapshot and jumps the grid to each match.
export default function FindBar({ rows, onJump, onClose }) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef(null);

  useEffect(() => { if (inputRef.current) inputRef.current.focus(); }, []);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const out = [];
    rows.forEach((row, r) => {
      (row || []).forEach((value, c) => {
        if (String(value ?? '').toLowerCase().includes(q)) out.push({ row: r, col: c });
      });
    });
    return out;
  }, [rows, query]);

  useEffect(() => { setIndex(0); }, [query]);
  useEffect(() => { if (matches.length) onJump(matches[0].row, matches[0].col); }, [matches]); // eslint-disable-line

  const jump = (next) => {
    if (!matches.length) return;
    const i = (next + matches.length) % matches.length;
    setIndex(i);
    onJump(matches[i].row, matches[i].col);
  };

  return (
    <div className="find-bar">
      <Search size={13} />
      <input
        ref={inputRef}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); jump(e.shiftKey ? index - 1 : index + 1); }
          if (e.key === 'Escape') onClose();
        }}
        placeholder="Find in sheet…"
        aria-label="Find in sheet"
      />
      <span className="find-count">
        {query.trim() ? (matches.length ? `${index + 1} of ${matches.length}` : 'No matches') : ''}
      </span>
      {matches.length > 0 && (
        <span className="find-location">{cellRef(matches[index].row, matches[index].col)}</span>
      )}
      <button className="softphone-icon-btn" onClick={() => jump(index - 1)} disabled={!matches.length} title="Previous match"><ChevronUp size={13} /></button>
      <button className="softphone-icon-btn" onClick={() => jump(index + 1)} disabled={!matches.length} title="Next match"><ChevronDown size={13} /></button>
      <button className="softphone-icon-btn" onClick={onClose} title="Close find"><X size={13} /></button>
    </div>
  );
}
