import React, { useState } from 'react';
import { Search, ChevronUp, ChevronDown } from 'lucide-react';

// Find (and, for editors, replace-all) over the grid's current data.
export default function FindBar({ hotRef, canEdit }) {
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [matches, setMatches] = useState([]);
  const [index, setIndex] = useState(-1);

  const hot = () => hotRef.current && hotRef.current.hotInstance;

  const goTo = (list, i) => {
    setIndex(i);
    hot().selectCell(list[i][0], list[i][1]);
    hot().scrollViewportTo(list[i][0], list[i][1]);
  };

  const runFind = () => {
    if (!hot() || !query.trim()) {
      setMatches([]);
      setIndex(-1);
      return;
    }
    const q = query.toLowerCase();
    const found = [];
    hot().getData().forEach((rowArr, r) =>
      rowArr.forEach((val, c) => {
        if (val !== null && val !== undefined && String(val).toLowerCase().includes(q)) found.push([r, c]);
      })
    );
    setMatches(found);
    if (found.length > 0) goTo(found, 0);
    else setIndex(-1);
  };

  const step = (dir) => {
    if (!hot() || matches.length === 0) return;
    goTo(matches, (index + dir + matches.length) % matches.length);
  };

  const replaceAll = () => {
    if (!hot() || !query) return;
    const changes = [];
    hot().getData().forEach((rowArr, r) =>
      rowArr.forEach((val, c) => {
        if (val !== null && val !== undefined && String(val).includes(query)) {
          changes.push([r, c, String(val).split(query).join(replacement)]);
        }
      })
    );
    if (changes.length > 0) {
      hot().setDataAtCell(changes, 'replace');
      setMatches([]);
      setIndex(-1);
    }
  };

  return (
    <div className="find-bar">
      <input
        type="text"
        placeholder="Find…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && runFind()}
      />
      {matches.length > 0 && <span className="find-count">{index + 1}/{matches.length}</span>}
      <button className="fmt-btn" onClick={runFind} title="Find (Enter)"><Search size={15} /></button>
      {matches.length > 0 && (
        <>
          <button className="fmt-btn" onClick={() => step(-1)} title="Previous"><ChevronUp size={15} /></button>
          <button className="fmt-btn" onClick={() => step(1)} title="Next"><ChevronDown size={15} /></button>
        </>
      )}
      {canEdit && (
        <>
          <span className="fmt-sep" />
          <input
            type="text"
            placeholder="Replace with…"
            value={replacement}
            onChange={(e) => setReplacement(e.target.value)}
          />
          <button className="fmt-btn" onClick={replaceAll} title="Replace all">Replace</button>
        </>
      )}
    </div>
  );
}
