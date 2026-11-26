import React, { useEffect, useRef, useState } from 'react';
import { Search, ChevronUp, ChevronDown, X, Loader2 } from 'lucide-react';
import { cellRef } from '../../lib/format';

// Find for the new grid: the server searches the whole tab (GET /search), so it
// works on 100k-row tabs whose rows are not all in the browser. Enter searches
// (or goes to the next match once results are in), Shift+Enter goes back.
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

  const search = async () => {
    const q = query.trim();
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
  let count = '';
  if (busy) count = 'Searching…';
  else if (error) count = error;
  else if (searched && fresh) count = matches.length ? `${index + 1} of ${matches.length}${more ? '+' : ''}` : 'No matches';
  else if (query.trim()) count = 'Press Enter';

  return (
    <div className="find-bar">
      {busy ? <Loader2 size={13} className="spin" /> : <Search size={13} />}
      <input
        ref={inputRef}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (!fresh) search();
            else jump(e.shiftKey ? index - 1 : index + 1);
          }
          if (e.key === 'Escape') onClose();
        }}
        placeholder="Find in sheet… (Enter)"
        aria-label="Find in sheet"
      />
      <span className="find-count" role="status">{count}</span>
      {fresh && matches.length > 0 && <span className="find-location">{cellRef(matches[index][0], matches[index][1])}</span>}
      <button className="softphone-icon-btn" onClick={() => jump(index - 1)} disabled={!fresh || !matches.length} title="Previous match"><ChevronUp size={13} /></button>
      <button className="softphone-icon-btn" onClick={() => jump(index + 1)} disabled={!fresh || !matches.length} title="Next match"><ChevronDown size={13} /></button>
      <button className="softphone-icon-btn" onClick={onClose} title="Close find"><X size={13} /></button>
    </div>
  );
}
