import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ListOrdered, Phone, ChevronRight, X, CalendarPlus, Search, CheckCircle2 } from 'lucide-react';

// Calling mode: a lead queue that keeps the agent on the next row instead of
// scrolling a 10,000-row sheet. It reads the current grid snapshot and the
// saved callbacks, and asks the parent to select/dial a row.
export default function LeadQueue({
  open, onClose, leads, selectedRow, onSelect, onDial, getOutcome,
  lastCallEnded, onToast, callbacks = [], onScheduleCallback,
}) {
  const [filter, setFilter] = useState('uncalled');
  const [search, setSearch] = useState('');

  // When the sheet says whose row is whose, start on the agent's own rows.
  const mineCount = leads.filter((l) => l.mine).length;
  const pickedFilter = useRef(false);
  useEffect(() => {
    if (!pickedFilter.current && mineCount > 0) setFilter('mine');
  }, [mineCount]);

  const callbackRows = useMemo(() => {
    const map = new Map();
    callbacks.filter((c) => c.status === 'scheduled').forEach((c) => {
      if (Number.isInteger(c.row_index)) map.set(c.row_index, c);
    });
    return map;
  }, [callbacks]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return leads.filter((l) => {
      if (filter === 'mine' && !l.mine) return false;
      if (filter === 'uncalled' && String(l.outcome || '').trim()) return false;
      if (filter === 'callbacks' && !callbackRows.has(l.row)) return false;
      if (q && !`${l.name} ${l.phone} ${l.outcome}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [leads, filter, search, callbackRows]);

  const current = leads.find((l) => l.row === selectedRow) || null;
  const currentIndex = visible.findIndex((l) => l.row === selectedRow);
  const next = visible.find((l) => l.row > (selectedRow ?? -1)) || visible[0] || null;
  const active = current && visible.includes(current) ? current : next;

  const uncalled = leads.filter((l) => !String(l.outcome || '').trim()).length;

  const windowStart = Math.max(0, currentIndex - 8);
  const shown = visible.slice(windowStart, windowStart + 80);

  const selectLead = (lead) => {
    if (!lead) return;
    onSelect(lead.row, lead.phone);
  };

  // After a call ends, advance only when the outcome column has a value. The
  // softphone fills the configured outcome automatically, so a blank result
  // means the sheet has no outcome mapping and the agent should not lose track.
  useEffect(() => {
    if (!lastCallEnded) return undefined;
    const timer = setTimeout(() => {
      const outcome = String(getOutcome(lastCallEnded.row) || '').trim();
      if (!outcome) {
        onToast('Call ended without a result. Fill the call result before the next lead.');
        return;
      }
      const after = visible.find((l) => l.row > lastCallEnded.row);
      if (after) selectLead(after);
      else onToast('No more leads in this filter.');
    }, 900);
    return () => clearTimeout(timer);
  }, [lastCallEnded]); // eslint-disable-line

  if (!open) return null;

  return (
    <aside className="lead-queue" aria-label="Lead queue">
      <div className="lead-queue-head">
        <div className="lead-queue-title"><ListOrdered size={15} /> Calling Queue</div>
        <button className="softphone-icon-btn" onClick={onClose} title="Close queue"><X size={14} /></button>
      </div>

      <div className="lead-queue-progress">
        <div className="lead-queue-progress-text">
          <strong>{uncalled}</strong> uncalled · <strong>{leads.length}</strong> leads
          {mineCount > 0 && <> · <strong>{mineCount}</strong> mine</>}
        </div>
        <div className="lead-queue-bar"><span style={{ width: `${leads.length ? Math.round(((leads.length - uncalled) / leads.length) * 100) : 0}%` }} /></div>
      </div>

      <div className="lead-queue-filters" role="tablist">
        {(mineCount > 0
          ? [['mine', 'My leads'], ['uncalled', 'Uncalled'], ['callbacks', 'Callbacks'], ['all', 'All']]
          : [['uncalled', 'Uncalled'], ['callbacks', 'Callbacks'], ['all', 'All']]
        ).map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={filter === key}
            className={`lead-queue-filter${filter === key ? ' active' : ''}`}
            onClick={() => { pickedFilter.current = true; setFilter(key); }}
          >
            {label}
            {key === 'mine' && <span className="lead-queue-pill">{mineCount}</span>}
            {key === 'callbacks' && callbackRows.size > 0 && <span className="lead-queue-pill">{callbackRows.size}</span>}
          </button>
        ))}
      </div>

      <label className="lead-queue-search">
        <Search size={13} />
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find name or number…" />
      </label>

      <div className="lead-queue-current">
        <span className="lead-queue-current-label">Current lead</span>
        {active ? (
          <>
            <span className="lead-queue-current-name">{active.name || `Row ${active.row + 1}`}</span>
            <span className="lead-queue-current-phone">{active.phone || 'No phone number'}</span>
            {active.outcome && <span className="lead-queue-current-outcome"><CheckCircle2 size={11} /> {active.outcome}</span>}
          </>
        ) : (
          <span className="lead-queue-empty-text">No lead selected.</span>
        )}
      </div>

      <div className="lead-queue-actions">
        <button className="btn btn-sm btn-primary" onClick={() => onDial(active)} disabled={!active || !active.phone}>
          <Phone size={13} /> Call
        </button>
        <button className="btn btn-sm btn-secondary" onClick={() => selectLead(next)} disabled={!next}>
          Skip <ChevronRight size={13} />
        </button>
        <button className="btn btn-sm btn-secondary" onClick={() => onScheduleCallback(active)} disabled={!active || !active.phone} title="Schedule a callback">
          <CalendarPlus size={13} />
        </button>
      </div>

      <div className="lead-queue-list-head">
        <span>{filter === 'callbacks' ? 'Scheduled' : filter === 'uncalled' ? 'Next up' : filter === 'mine' ? 'Assigned to me' : 'Leads'}</span>
        <span>{visible.length}{visible.length > shown.length ? ` · showing ${shown.length}` : ''}</span>
      </div>

      {shown.length === 0 ? (
        <div className="lead-queue-empty">
          {filter === 'callbacks' ? 'No scheduled callbacks in this sheet.'
            : filter === 'uncalled' ? 'Every lead has a result.'
            : filter === 'mine' ? 'No rows in this sheet have your name.'
            : 'No leads match.'}
        </div>
      ) : (
        <div className="lead-queue-list">
          {shown.map((lead) => {
            const cb = callbackRows.get(lead.row);
            return (
              <button
                key={lead.row}
                className={`lead-queue-item${lead.row === selectedRow ? ' active' : ''}`}
                onClick={() => selectLead(lead)}
                onDoubleClick={() => onDial(lead)}
                title={lead.phone ? 'Click to select, double-click to call' : 'No phone number in this row'}
              >
                <span className="lead-queue-row">{lead.row + 1}</span>
                <span className="lead-queue-item-main">
                  <span className="lead-queue-item-name">{lead.name || '—'}</span>
                  <span className="lead-queue-item-phone">{lead.phone || 'No phone'}</span>
                </span>
                {cb && <span className="lead-queue-cb" title={`Callback ${new Date(cb.call_at).toLocaleString()}`}>CB</span>}
                {lead.outcome && <span className="lead-queue-outcome">{lead.outcome}</span>}
              </button>
            );
          })}
        </div>
      )}
    </aside>
  );
}
