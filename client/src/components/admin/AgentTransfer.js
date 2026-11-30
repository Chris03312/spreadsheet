import React, { useState } from 'react';
import { ChevronRight, ChevronsRight, ChevronLeft, ChevronsLeft, Search } from 'lucide-react';

const nameOf = (a) => a.full_name || a.username;
const matches = (a, query) => {
  const q = query.trim().toLowerCase();
  return !q || `${nameOf(a)} ${a.username}`.toLowerCase().includes(q);
};

// One side of the picker: a searchable list where clicking highlights an agent
// (Ctrl/Shift-click for several) and double-clicking moves it across.
// `shown` is the list after the search filter; `total` counts the whole side.
function AgentList({ title, shown, total, query, setQuery, selected, setSelected, onMoveOne, emptyText }) {
  const [anchor, setAnchor] = useState(null); // last clicked id, for Shift-click ranges

  const click = (e, a) => {
    if (e.shiftKey && anchor !== null) {
      const ids = shown.map((x) => x.id);
      const [from, to] = [ids.indexOf(anchor), ids.indexOf(a.id)].sort((x, y) => x - y);
      if (from >= 0) {
        setSelected(new Set(ids.slice(from, to + 1)));
        return;
      }
    }
    setAnchor(a.id);
    setSelected((prev) => {
      const next = new Set(e.ctrlKey || e.metaKey ? prev : []);
      if (prev.has(a.id) && (e.ctrlKey || e.metaKey || prev.size === 1)) next.delete(a.id);
      else next.add(a.id);
      return next;
    });
  };

  return (
    <div className="transfer-panel">
      <div className="transfer-panel-header">
        <span>{title}</span>
        <span className="transfer-count">{selected.size ? `${selected.size} / ` : ''}{total}</span>
      </div>
      <div className="transfer-search">
        <Search size={13} aria-hidden="true" />
        <input type="text" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search…" aria-label={`Search ${title}`} />
      </div>
      <ul className="transfer-list" role="listbox" aria-multiselectable="true" aria-label={title}>
        {shown.length === 0 && <li className="transfer-empty">{total ? 'No matches' : emptyText}</li>}
        {shown.map((a) => (
          <li
            key={a.id}
            role="option"
            aria-selected={selected.has(a.id)}
            className={`transfer-item${selected.has(a.id) ? ' selected' : ''}`}
            onClick={(e) => click(e, a)}
            onDoubleClick={() => onMoveOne(a.id)}
            title="Click to select · double-click to move"
          >
            <span className="bulk-avatar">{nameOf(a).charAt(0).toUpperCase()}</span>
            <span className="transfer-name">{nameOf(a)}</span>
            {!a.full_name && <span className="admin-cell-muted">(no full name)</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

// Two lists: unassigned agents on the left, assigned on the right, with
// arrows to move the highlighted agents (› ‹) or every agent currently shown
// in that list (» «) — so a search narrows what "all" moves.
// `assigned` is a Set of agent ids; `onChange` receives the new Set.
export default function AgentTransfer({ agents, assigned, onChange, leftTitle = 'Unassigned agents', rightTitle = 'Assigned to this campaign' }) {
  const [leftSel, setLeftSel] = useState(new Set());
  const [rightSel, setRightSel] = useState(new Set());
  const [leftQuery, setLeftQuery] = useState('');
  const [rightQuery, setRightQuery] = useState('');
  const byName = (a, b) => nameOf(a).localeCompare(nameOf(b));
  const left = agents.filter((a) => !assigned.has(a.id)).sort(byName);
  const right = agents.filter((a) => assigned.has(a.id)).sort(byName);
  const leftShown = left.filter((a) => matches(a, leftQuery));
  const rightShown = right.filter((a) => matches(a, rightQuery));
  // Only highlighted agents that are still visible get moved.
  const visibleIds = (list, sel) => list.filter((a) => sel.has(a.id)).map((a) => a.id);

  const assign = (ids) => {
    onChange(new Set([...assigned, ...ids]));
    setLeftSel(new Set());
  };
  const unassign = (ids) => {
    const next = new Set(assigned);
    ids.forEach((id) => next.delete(id));
    onChange(next);
    setRightSel(new Set());
  };
  const leftPicked = visibleIds(leftShown, leftSel);
  const rightPicked = visibleIds(rightShown, rightSel);

  return (
    <div className="transfer">
      <AgentList
        title={leftTitle}
        shown={leftShown}
        total={left.length}
        query={leftQuery}
        setQuery={setLeftQuery}
        selected={leftSel}
        setSelected={setLeftSel}
        onMoveOne={(id) => assign([id])}
        emptyText="Everyone is assigned"
      />
      <div className="transfer-buttons">
        <button type="button" className="btn btn-sm btn-secondary" onClick={() => assign(leftPicked)} disabled={!leftPicked.length} title="Assign selected" aria-label="Assign selected agents">
          <ChevronRight size={16} />
        </button>
        <button type="button" className="btn btn-sm btn-secondary" onClick={() => assign(leftShown.map((a) => a.id))} disabled={!leftShown.length} title={leftQuery ? 'Assign all shown' : 'Assign all'} aria-label="Assign all agents">
          <ChevronsRight size={16} />
        </button>
        <button type="button" className="btn btn-sm btn-secondary" onClick={() => unassign(rightPicked)} disabled={!rightPicked.length} title="Unassign selected" aria-label="Unassign selected agents">
          <ChevronLeft size={16} />
        </button>
        <button type="button" className="btn btn-sm btn-secondary" onClick={() => unassign(rightShown.map((a) => a.id))} disabled={!rightShown.length} title={rightQuery ? 'Unassign all shown' : 'Unassign all'} aria-label="Unassign all agents">
          <ChevronsLeft size={16} />
        </button>
      </div>
      <AgentList
        title={rightTitle}
        shown={rightShown}
        total={right.length}
        query={rightQuery}
        setQuery={setRightQuery}
        selected={rightSel}
        setSelected={setRightSel}
        onMoveOne={(id) => unassign([id])}
        emptyText="No agents yet — move some here"
      />
    </div>
  );
}
