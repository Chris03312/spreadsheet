import React, { useState, useEffect } from 'react';
import { formatTime } from '../../lib/format';
import { SOURCE_TAGS } from '../admin/ActivityTab';
import Skeleton from '../Skeleton';

// Edit history of one cell (like "Show edit history" in Google Sheets):
// every change with the previous value, the new value, who and when.
export default function CellHistoryModal({ spreadsheetId, sheetId, cell, cellName, columnName, headers, onClose }) {
  const [history, setHistory] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    fetch(`/api/spreadsheets/${spreadsheetId}/sheets/${sheetId}/cell-history?row=${cell.row}&col=${cell.col}`, { headers })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error())))
      .then((data) => setHistory(Array.isArray(data) ? data : []))
      .catch(() => { setError('Could not load the history.'); setHistory([]); });
  }, [spreadsheetId, sheetId, cell.row, cell.col, headers]);

  const muted = { color: 'var(--text-muted)', fontSize: 12.5 };
  const shown = (v) => (v === null || v === undefined || v === '' ? <em className="cell-history-empty">empty</em> : v);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
        <h2>Edit history · {cellName}</h2>
        {columnName && <p className="modal-subtitle">Column: {columnName}{history && history.length > 0 && ` · ${history.length}${history.length === 200 ? '+' : ''} edit${history.length === 1 ? '' : 's'}${history.length === 200 ? ' (latest 200 shown)' : ''}`}</p>}
        {error && <div className="error-msg">{error}</div>}
        {history === null ? (
          <Skeleton kind="list" />
        ) : history.length === 0 ? (
          <p style={muted}>No edits recorded for this cell yet. Changes are recorded from now on.</p>
        ) : (
          <div className="cell-history-list">
            {history.map((h) => (
              <div key={h.id} className={`cell-history-item${h.note ? ' reverted' : ''}`}>
                <div className="cell-history-meta">
                  <strong>
                    {h.full_name || h.username || 'Unknown'}
                    {SOURCE_TAGS[h.source] && <span className="cell-history-source">{SOURCE_TAGS[h.source]}</span>}
                  </strong>
                  <span>{formatTime(h.created_at, true)}</span>
                </div>
                {h.note ? (
                  // A refused edit: what was tried, and the value that was kept.
                  <div className="cell-history-change">
                    <span className="cell-history-badge">Reverted</span>
                    <span>tried <strong>{shown(h.new_value)}</strong>, kept {shown(h.old_value)}</span>
                    <span className="cell-history-note">{h.note.replace(/^Reverted:\s*/, '')}</span>
                  </div>
                ) : (
                <div className="cell-history-change">
                  <span className={h.old_value ? 'cell-history-old' : undefined} title="Previous value">{shown(h.old_value)}</span>
                  <span className="cell-history-arrow">→</span>
                  <span className="cell-history-new" title="New value">{shown(h.new_value)}</span>
                </div>
                )}
              </div>
            ))}
          </div>
        )}
        <div className="modal-actions">
          <button className="btn btn-secondary" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
