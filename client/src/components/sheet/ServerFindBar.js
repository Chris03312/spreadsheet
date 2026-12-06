import React, { useEffect, useRef, useState } from 'react';
import { ChevronUp, ChevronDown, X } from 'lucide-react';

// Find (Ctrl+F) for the new grid, like Google Sheets' card at the grid's top right.
// The server searches the whole tab (GET /search), so it works on 100k-row tabs whose
// rows are not all in the browser. Searches as you type; Enter / Shift+Enter step
// through the matches.
export default function ServerFindBar({ searchUrl, headers, onJump, onClose }) {
  const [query, setQuery] = useState('');
  const [searched, setSearched] = useState('');
  const [matches, setMatches] = useState([]);
  const [more, setMore] = useState(false);
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef(null);

  useEffect(() => { if (inputRef.current) inputRef.current.focus(); }, []);

  const search = async (q) => {
    if (!q) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch(`${searchUrl}?q=${encodeURIComponent(q)}`, { headers });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Search failed.');
      setMatches(data.matches || []);
      setMore(!!data.more);
      setSearched(q);
      setIndex(0);
      if (data.matches && data.matches.length) onJump(data.matches[0][0], data.matches[0][1]);
    } catch (err) {
      setError(err.message || 'Search failed.');
    } finally {
      setBusy(false);
    }
  };

  const jump = (next) => {
    if (!matches.length) return;
    const i = (next + matches.length) % matches.length;
    setIndex(i);
    onJump(matches[i][0], matches[i][1]);
  };

  const fresh = query.trim() === searched;
  // Search a moment after typing stops (each search reads the whole tab on the server).
  const searchRef = useRef(search);
  searchRef.current = search;
  useEffect(() => {
    const q = query.trim();
    if (!q || q === searched) return undefined;
    const t = setTimeout(() => searchRef.current(q), 400);
    return () => clearTimeout(t);
  }, [query, searched]);

  let count = '';
  if (busy) count = 'Searching…';
  else if (error) count = error;
  else if (searched && fresh) count = matches.length ? `${index + 1} of ${matches.length}${more ? '+' : ''}` : 'No matches';


  return (
    <div className="find-card" role="search">
      <div className={`find-card-box${error ? ' error' : ''}`}>
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (!fresh) search(query.trim());
              else jump(e.shiftKey ? index - 1 : index + 1);
            }
            if (e.key === 'Escape') onClose();
          }}
          placeholder="Find in sheet"
          aria-label="Find in sheet"
        />
        <span className="find-card-count" role="status">{count}</span>
      </div>
      <button type="button" className="find-card-btn" onClick={() => jump(index - 1)} disabled={!fresh || !matches.length} title="Previous (Shift+Enter)" aria-label="Previous match"><ChevronUp size={18} /></button>
      <button type="button" className="find-card-btn" onClick={() => jump(index + 1)} disabled={!fresh || !matches.length} title="Next (Enter)" aria-label="Next match"><ChevronDown size={18} /></button>
      <span className="find-card-sep" />
      <button type="button" className="find-card-btn" onClick={onClose} title="Close (Esc)" aria-label="Close find"><X size={18} /></button>
    </div>
  );
}
