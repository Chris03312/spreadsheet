import React, { useState, useEffect, useCallback } from 'react';
import {
  Phone, PhoneIncoming, PhoneOutgoing, Clock, Trash2,
  Edit3, Check, X, MessageSquare, AlertCircle, ChevronDown, Play, Pause
} from 'lucide-react';
import { formatDuration, formatTime } from '../lib/format';

/**
 * CallHistory – shows all past calls for a specific row in the spreadsheet.
 *
 * Props:
 *   spreadsheetId – current spreadsheet ID
 *   sheetId       – current active sheet ID
 *   rowIndex      – the row to show call history for (0-based, original row index)
 *   token         – auth token for API requests
 *   onClose       – callback when the user closes the history view
 *   onCallback    – callback(number) when user clicks "Call Back" on a log entry
 */
export default function CallHistory({
  spreadsheetId,
  sheetId,
  rowIndex,
  token,
  onClose,
  onCallback,
}) {
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editingId, setEditingId] = useState(null);
  const [editNotes, setEditNotes] = useState('');
  const [editState, setEditState] = useState('');
  const [expandedId, setExpandedId] = useState(null);

  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };

  const fetchLogs = useCallback(async () => {
    if (!spreadsheetId || rowIndex === null || rowIndex === undefined) return;
    setLoading(true);
    setError('');
    try {
      const res = await fetch(
        `/api/spreadsheets/${spreadsheetId}/call-logs?sheet_id=${sheetId}&row_index=${rowIndex}`,
        { headers }
      );
      if (!res.ok) throw new Error('Failed to load');
      const data = await res.json();
      setLogs(Array.isArray(data) ? data : []);
    } catch (err) {
      setError('Failed to load call history');
    } finally {
      setLoading(false);
    }
  }, [spreadsheetId, sheetId, rowIndex, token]);

  useEffect(() => {
    fetchLogs();
  }, [fetchLogs]);

  const handleDelete = async (logId) => {
    if (!window.confirm('Delete this call log entry?')) return;
    try {
      const res = await fetch(
        `/api/spreadsheets/${spreadsheetId}/call-logs/${logId}`,
        { method: 'DELETE', headers }
      );
      if (res.ok) {
        setLogs((prev) => prev.filter((l) => l.id !== logId));
      } else {
        setError('Failed to delete');
      }
    } catch (err) {
      setError('Failed to delete');
    }
  };

  const handleSaveEdit = async (logId) => {
    try {
      const res = await fetch(
        `/api/spreadsheets/${spreadsheetId}/call-logs/${logId}`,
        {
          method: 'PUT',
          headers,
          body: JSON.stringify({ notes: editNotes, call_state: editState }),
        }
      );
      if (res.ok) {
        const updated = await res.json();
        setLogs((prev) =>
          prev.map((l) => (l.id === logId ? { ...l, notes: updated.notes, call_state: updated.call_state } : l))
        );
        setEditingId(null);
      } else {
        setError('Failed to update');
      }
    } catch (err) {
      setError('Failed to update');
    }
  };

  const startEdit = (log) => {
    setEditingId(log.id);
    setEditNotes(log.notes || '');
    setEditState(log.call_state || 'completed');
  };

  const stateColors = {
    completed: { bg: 'var(--success-soft)', color: 'var(--success)' },
    no_answer: { bg: 'var(--warning-soft)', color: 'var(--warning)' },
    busy: { bg: 'var(--danger-soft)', color: 'var(--danger)' },
    voicemail: { bg: 'var(--accent-soft)', color: 'var(--accent-text)' },
    failed: { bg: 'var(--danger-soft)', color: 'var(--danger)' },
  };

  const stateLabels = {
    completed: 'Completed',
    no_answer: 'No Answer',
    busy: 'Busy',
    voicemail: 'Voicemail',
    failed: 'Failed',
  };

  if (rowIndex === null || rowIndex === undefined) {
    return (
      <div className="call-history-empty">
        <AlertCircle size={16} />
        <span>Select a row to view call history</span>
      </div>
    );
  }

  return (
    <div className="call-history-panel">
      <div className="call-history-header">
        <div className="call-history-title">
          <Clock size={14} />
          <span>Call History — Row {rowIndex + 1}</span>
        </div>
        <button className="call-history-close" onClick={onClose} title="Close">
          <X size={14} />
        </button>
      </div>

      {error && (
        <div className="call-history-error">{error}</div>
      )}

      {loading ? (
        <div className="call-history-loading">Loading…</div>
      ) : logs.length === 0 ? (
        <div className="call-history-empty">
          <Phone size={16} />
          <span>No call history for this row</span>
        </div>
      ) : (
        <div className="call-history-list">
          {logs.map((log) => {
            const isExpanded = expandedId === log.id;
            const isEditing = editingId === log.id;
            const sc = stateColors[log.call_state] || stateColors.completed;

            return (
              <div
                key={log.id}
                className={`call-history-item${isExpanded ? ' expanded' : ''}`}
              >
                <div
                  className="call-history-item-header"
                  onClick={() => setExpandedId(isExpanded ? null : log.id)}
                >
                  <div className="call-history-item-icon">
                    {log.direction === 'outbound' ? (
                      <PhoneOutgoing size={13} />
                    ) : (
                      <PhoneIncoming size={13} />
                    )}
                  </div>
                  <div className="call-history-item-info">
                    <span className="call-history-item-number">
                      {log.phone_number || 'Unknown'}
                    </span>
                    <span className="call-history-item-time">
                      {formatTime(log.started_at, true)}
                    </span>
                  </div>
                  <span
                    className="call-history-item-state"
                    style={{ background: sc.bg, color: sc.color }}
                  >
                    {stateLabels[log.call_state] || log.call_state}
                  </span>
                  <span className="call-history-item-duration">
                    {formatDuration(log.talk_duration)}
                  </span>
                  <ChevronDown
                    size={12}
                    className="call-history-chevron"
                    style={{ transform: isExpanded ? 'rotate(180deg)' : 'none' }}
                  />
                </div>

                {isExpanded && (
                  <div className="call-history-item-detail">
                    {/* Call stats */}
                    <div className="call-history-stats">
                      <div className="call-history-stat">
                        <span className="call-history-stat-label">Direction</span>
                        <span className="call-history-stat-value">
                          {log.direction === 'outbound' ? 'Outbound' : 'Inbound'}
                        </span>
                      </div>
                      <div className="call-history-stat">
                        <span className="call-history-stat-label">Ring</span>
                        <span className="call-history-stat-value">
                          {formatDuration(log.ring_duration)}
                        </span>
                      </div>
                      <div className="call-history-stat">
                        <span className="call-history-stat-label">Talk</span>
                        <span className="call-history-stat-value">
                          {formatDuration(log.talk_duration)}
                        </span>
                      </div>
                      <div className="call-history-stat">
                        <span className="call-history-stat-label">Agent</span>
                        <span className="call-history-stat-value">
                          {log.username || '—'}
                        </span>
                      </div>
                    </div>

                    {/* Recording */}
                    {log.recording_url && (
                      <div className="call-history-recording">
                        <audio
                          controls
                          preload="none"
                          src={`/api/recordings/${encodeURIComponent(log.recording_url)}?token=${encodeURIComponent(token)}`}
                        />
                      </div>
                    )}

                    {/* Notes */}
                    {isEditing ? (
                      <div className="call-history-edit">
                        <textarea
                          className="call-history-edit-textarea"
                          value={editNotes}
                          onChange={(e) => setEditNotes(e.target.value)}
                          placeholder="Add notes…"
                          rows={3}
                          autoFocus
                        />
                        <div className="call-history-edit-actions">
                          <select
                            className="call-history-edit-select"
                            value={editState}
                            onChange={(e) => setEditState(e.target.value)}
                          >
                            <option value="completed">Completed</option>
                            <option value="no_answer">No Answer</option>
                            <option value="busy">Busy</option>
                            <option value="voicemail">Voicemail</option>
                            <option value="failed">Failed</option>
                          </select>
                          <button
                            className="call-history-edit-save"
                            onClick={() => handleSaveEdit(log.id)}
                          >
                            <Check size={12} /> Save
                          </button>
                          <button
                            className="call-history-edit-cancel"
                            onClick={() => setEditingId(null)}
                          >
                            <X size={12} /> Cancel
                          </button>
                        </div>
                      </div>
                    ) : log.notes ? (
                      <div className="call-history-notes">
                        <MessageSquare size={11} />
                        <span>{log.notes}</span>
                      </div>
                    ) : null}

                    {/* Actions */}
                    <div className="call-history-item-actions">
                      {log.phone_number && onCallback && (
                        <button
                          className="call-history-action-btn call-history-action-call"
                          onClick={() => onCallback(log.phone_number)}
                          title="Call this number"
                        >
                          <Phone size={11} /> Call Back
                        </button>
                      )}
                      <button
                        className="call-history-action-btn"
                        onClick={() => startEdit(log)}
                        title="Edit notes"
                      >
                        <Edit3 size={11} /> Edit
                      </button>
                      <button
                        className="call-history-action-btn call-history-action-delete"
                        onClick={() => handleDelete(log.id)}
                        title="Delete"
                      >
                        <Trash2 size={11} /> Delete
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
