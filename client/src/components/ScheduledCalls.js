import React, { useState, useEffect, useCallback } from 'react';
import { CalendarClock, X, RefreshCw, Inbox, PhoneCall, Trash2 } from 'lucide-react';

/**
 * ScheduledCalls – "Call Backs" and "Batch Dial" panel.
 *
 * Props:
 *   spreadsheetId, sheetId, token
 *   onClose
 * Calls ring the agent's own admin-assigned extension.
 */
const STATUS_LABEL = {
  scheduled: 'Scheduled',
  in_progress: 'Calling',
  completed: 'Completed',
  no_answer: 'No Answer',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

function fmtDate(v) {
  if (!v) return '—';
  const d = new Date(v);
  return isNaN(d.getTime()) ? '—' : d.toLocaleString();
}

export default function ScheduledCalls({ spreadsheetId, sheetId, token, onClose }) {
  const [items, setItems] = useState([]);
  const [batch, setBatch] = useState([]);
  const [batchInput, setBatchInput] = useState('');
  const [scheduleDate, setScheduleDate] = useState('');
  const [scheduleTime, setScheduleTime] = useState('09:00');
  const [message, setMessage] = useState('');
  const [messageKind, setMessageKind] = useState('success'); // 'success' | 'error'
  const [loading, setLoading] = useState(false);
  const showMsg = (text, kind = 'success') => {
    setMessage(text);
    setMessageKind(kind);
  };
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };

  const load = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/scheduled-calls?spreadsheetId=${spreadsheetId}&sheetId=${sheetId}`,
        { headers }
      );
      if (res.ok) setItems(await res.json());
    } catch (err) {
      showMsg('Failed to load scheduled calls', 'error');
    }
  }, [spreadsheetId, sheetId, token]);

  useEffect(() => {
    load();
  }, [load]);

  const handleCancel = async (item) => {
    if (!window.confirm('Cancel this scheduled callback?')) return;
    try {
      await fetch(`/api/scheduled-calls/${item.id}/cancel`, { method: 'POST', headers });
      await load();
    } catch (err) {
      showMsg('Failed to cancel', 'error');
    }
  };

  const handleDelete = async (item) => {
    if (!window.confirm('Delete this scheduled callback?')) return;
    try {
      await fetch(`/api/scheduled-calls/${item.id}`, { method: 'DELETE', headers });
      await load();
    } catch (err) {
      showMsg('Failed to delete', 'error');
    }
  };

  // User can paste "number, r; number, r; ..." – one per line: number
  const parseBatchText = (text) =>
    text
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => ({ phone_number: line.replace(/[^\d+]/g, '') }));

  const addBatch = () => {
    const parsed = parseBatchText(batchInput).filter((x) => x.phone_number);
    setBatch((prev) => [...prev, ...parsed]);
    setBatchInput('');
  };

  const removeBatch = (idx) => setBatch((prev) => prev.filter((_, i) => i !== idx));

  const scheduleAll = async () => {
    if (!batch.length) return;
    // Local date + time in this browser -> an absolute instant for the server.
    const day = scheduleDate || new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, local
    const callAt = new Date(`${day}T${scheduleTime || '09:00'}`).toISOString();
    setLoading(true);
    try {
      const res = await fetch(`/api/scheduled-calls`, {
        method: 'POST',
        headers,
        body: JSON.stringify(
          batch.map((b) => ({
            spreadsheetId,
            sheetId,
            rowIndex: b.row_index ?? null,
            phone_number: b.phone_number,
            call_at: callAt,
          }))
        ),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        showMsg(`Scheduled ${data.length} callback(s).`);
        setBatch([]);
        await load();
      } else {
        showMsg(data.error || 'Failed to schedule callbacks', 'error');
      }
    } catch (err) {
      showMsg('Failed to schedule callbacks', 'error');
    } finally {
      setLoading(false);
    }
  };

  const batchDial = async () => {
    if (!batch.length) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/scheduled-calls/batch-dial`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ spreadsheetId, sheetId, rows: batch }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        showMsg(`Started batch dial: ${data.queued} call(s) queued — they ring your phone one after another.`);
        setBatch([]);
        await load();
      } else {
        showMsg(data.error || 'Failed to start batch dial', 'error');
      }
    } catch (err) {
      showMsg('Failed to start batch dial', 'error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="scheduled-panel">
      <div className="scheduled-panel-header">
          <h3><CalendarClock size={15} /> Call Backs &amp; Batch Dial</h3>
          <button className="scheduled-close" onClick={onClose} title="Close">
            <X size={16} />
          </button>
        </div>

        {message && (
          <div className={`scheduled-message${messageKind === 'error' ? ' error' : ''}`}>{message}</div>
        )}

        <div className="scheduled-panel-body">
          <div className="scheduled-section">
            <div className="scheduled-section-title">Schedule / Batch list</div>
            <textarea
              className="scheduled-batch-input"
              rows={4}
              value={batchInput}
              onChange={(e) => setBatchInput(e.target.value)}
              placeholder="Enter phone numbers, one per line…"
            />
            <button className="scheduled-add-btn" onClick={addBatch}>Add to list</button>

            {batch.length > 0 && (
              <ul className="scheduled-batch-list">
                {batch.map((b, i) => (
                  <li key={i}>
                    <span>{b.phone_number}</span>
                    <button onClick={() => removeBatch(i)}>×</button>
                  </li>
                ))}
              </ul>
            )}

            <div className="scheduled-datetime-row">
              <input
                type="date"
                value={scheduleDate}
                onChange={(e) => setScheduleDate(e.target.value)}
              />
              <input
                type="time"
                value={scheduleTime}
                onChange={(e) => setScheduleTime(e.target.value)}
              />
            </div>

            <div className="scheduled-actions">
              <button className="scheduled-btn primary" onClick={scheduleAll} disabled={loading}>
                <CalendarClock size={14} /> Schedule all
              </button>
              <button className="scheduled-btn" onClick={batchDial} disabled={loading}>
                <PhoneCall size={14} /> Dial now (batch)
              </button>
            </div>
          </div>

          <div className="scheduled-section">
            <div className="scheduled-section-title">
              Scheduled callbacks
              <button className="scheduled-refresh" onClick={load} title="Refresh">
                <RefreshCw size={13} />
              </button>
            </div>
            {items.length === 0 ? (
              <div className="scheduled-empty"><Inbox size={16} /> No scheduled callbacks</div>
            ) : (
              <ul className="scheduled-list">
                {items.map((it) => (
                  <li key={it.id} className={`scheduled-item ${it.status}`}>
                    <div className="scheduled-item-main">
                      <span className="scheduled-item-number">{it.phone_number}</span>
                      <span className="scheduled-item-time">{fmtDate(it.call_at)}</span>
                    </div>
                    <span className="scheduled-item-status">{STATUS_LABEL[it.status] || it.status}</span>
                    {it.status === 'scheduled' || it.status === 'failed' ? (
                      <button
                        className="scheduled-cancel"
                        onClick={() => handleCancel(it)}
                        title="Cancel this callback"
                      >×</button>
                    ) : (
                      <button
                        className="scheduled-cancel"
                        onClick={() => handleDelete(it)}
                        title="Delete entry"
                      ><Trash2 size={13} /></button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
  );
}