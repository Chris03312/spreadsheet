import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  Phone, PhoneOff, Clock, User, ChevronDown, ChevronLeft, MessageSquare,
  Minimize2, Maximize2, History, Settings, Mic,
} from 'lucide-react';
import useDraggablePanel from '../hooks/useDraggablePanel';
import Dialpad from './softphone/Dialpad';
import CallgateSettings from './softphone/CallgateSettings';
import RecordingsSettings from './softphone/RecordingsSettings';
import RecordingsPanel from './softphone/RecordingsPanel';
import CallHistory from './CallHistory';
import { formatDuration, clockTime } from '../lib/format';
import {
  autoRecordEnabled, startMicRecording, saveRecording, getRecordingsFolder,
} from '../lib/recordings';

const STATUS_LABEL = { idle: 'Ready', incoming: 'Incoming', ringing: 'Dialing…', answered: 'In Call', error: 'Error' };
const STATUS_COLOR = { idle: 'var(--text-muted)', incoming: 'var(--warning)', ringing: 'var(--warning)', answered: 'var(--success)', error: 'var(--danger)' };
const NO_PHONE = { url: '', username: '', hasPassword: false };

/**
 * Softphone panel. Calls go out through the agent's own CallGate Android phone
 * (set under ⚙): the server tells that phone to dial, and the agent talks on it.
 * Call progress (ringing / answered / ended) comes back over the socket.
 *
 * Recordings are kept on the agent's PC (see lib/recordings.js) — never on the
 * app server.
 *
 * Props:
 *   socket, spreadsheetId, sheetId, token
 *   selectedRow     – selected grid row (0-based)
 *   phoneNumber     – number found in the selected row
 *   prefillNumber   – number to pre-fill when idle ("Call Back" from history)
 *   dialRequest     – { number, row, at } from the lead queue; dials when it changes
 *   dockEl          – ref to the toolbar slot for the minimized chip
 *   headerByColRef  – ref: col index -> lowercase header (to find time/outcome columns)
 *   callColumns     – admin mapping: { dialingTime, talkStartTime, endTime, outcome } header fragments
 *   onSaveTimeToCell(row, col, value) – writes into the grid
 *   onCallEnded({ row, direction, talkDuration }) – lets the queue auto-advance
 *
 * Call history for the selected row slides out of the panel (History button).
 */
export default function Softphone({
  socket, spreadsheetId, sheetId, token,
  selectedRow, phoneNumber: phoneNumberProp, prefillNumber, dialRequest, dockEl, headerByColRef, callColumns = {},
  onSaveTimeToCell, onCallEnded,
}) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [view, setView] = useState('dial'); // dial | settings | recordings
  const [status, setStatus] = useState('idle'); // idle | ringing | answered | error
  const [phoneNumber, setPhoneNumber] = useState('');
  const [remoteParty, setRemoteParty] = useState('');
  const [talkDuration, setTalkDuration] = useState(0);
  const [errorText, setErrorText] = useState('');
  const [flash, setFlash] = useState('');
  const [notes, setNotes] = useState('');
  const [showNotes, setShowNotes] = useState(false);
  const [callState, setCallState] = useState('completed');
  // The agent's CallGate phone ({ url, username, hasPassword }); null while loading.
  const [callgate, setCallgate] = useState(null);
  const phoneReady = !!(callgate && callgate.url);

  // Facts about the current/last call, read by socket handlers. `row` is the
  // grid row the call belongs to — captured at dial so auto-filled times land
  // on that row even if the agent clicks elsewhere mid-call.
  const call = useRef({});
  const timerRef = useRef(null);
  const recorderRef = useRef(null);
  const onCallEndedRef = useRef(onCallEnded);
  onCallEndedRef.current = onCallEnded;
  const handledDialRef = useRef(null);

  const { panelRef, position, dragging, onDragStart } = useDraggablePanel('softphone-position', 300, 80);

  useEffect(() => () => {
    clearInterval(timerRef.current);
    if (recorderRef.current) recorderRef.current.cancel();
  }, []);
  useEffect(() => { if (phoneNumberProp) setPhoneNumber(phoneNumberProp); }, [phoneNumberProp]);
  useEffect(() => { if (prefillNumber && status === 'idle') setPhoneNumber(prefillNumber); }, [prefillNumber, status]);

  useEffect(() => {
    if (!token) return;
    fetch('/api/auth/me/callgate', { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : NO_PHONE))
      .catch(() => NO_PHONE)
      .then((cfg) => {
        setCallgate(cfg);
        if (!cfg.url) setView('settings'); // first time: ask for the phone
      });
  }, [token]);

  // Counts seconds into `setter` until the next state change.
  const startTimer = (setter) => {
    clearInterval(timerRef.current);
    const start = Date.now();
    setter(0);
    timerRef.current = setInterval(() => setter(Math.floor((Date.now() - start) / 1000)), 1000);
  };

  // Writes `value` into every column of the call's row whose header matches
  // one of the admin's fragments for `field` (e.g. 'endTime').
  const fillColumn = (field, value) => {
    if (call.current.direction === 'inbound' || call.current.row === null) return;
    const row = call.current.row ?? selectedRow;
    const fragments = callColumns[field] || [];
    if (!onSaveTimeToCell || row === null || row === undefined || !headerByColRef.current) return;
    Object.entries(headerByColRef.current).forEach(([col, header]) => {
      if (fragments.some((f) => header.includes(f))) onSaveTimeToCell(row, Number(col), value);
    });
  };
  const fillRef = useRef(fillColumn);
  fillRef.current = fillColumn;

  useEffect(() => {
    if (!socket) return undefined;
    const onRinging = (data) => {
      setStatus('ringing');
      if (data.phoneNumber) setRemoteParty(data.phoneNumber);
      call.current.startedAt = call.current.startedAt || data.startedAt;
    };
    const onIncoming = (data) => {
      setStatus('incoming');
      call.current = { direction: 'inbound', number: data.phoneNumber || '', startedAt: data.startedAt };
      if (data.phoneNumber) setRemoteParty(data.phoneNumber);
      setFlash(`Incoming call from ${data.phoneNumber || 'unknown'} — answer on your phone.`);
      setTimeout(() => setFlash(''), 8000);
      if (typeof Notification !== 'undefined') {
        const notify = () => {
          try {
            new Notification('Incoming call', { body: `${data.phoneNumber || 'Unknown number'} — answer on your phone.` });
          } catch {
            // Some browsers only allow notifications from a service worker.
          }
        };
        if (Notification.permission === 'granted') notify();
        else if (Notification.permission === 'default') Notification.requestPermission().then((p) => p === 'granted' && notify());
      }
    };
    const onAnswered = (data) => {
      setStatus('answered');
      call.current.answeredAt = data.answeredAt;
      startTimer(setTalkDuration);
      fillRef.current('talkStartTime', clockTime(new Date(data.answeredAt || Date.now())));
      if (autoRecordEnabled()) {
        startMicRecording()
          .then((recorder) => { recorderRef.current = recorder; })
          .catch(() => setFlash('Recording failed: allow the microphone in your browser.'));
      }
    };
    const onEnded = (data) => {
      clearInterval(timerRef.current);
      const talk = data.talkDuration || 0;
      const direction = data.direction || call.current.direction || 'outbound';
      const row = call.current.row ?? selectedRow;
      Object.assign(call.current, { endedAt: data.endedAt, talkDuration: talk, direction });
      setTalkDuration(talk);
      setCallState(talk > 0 ? 'completed' : 'no_answer');
      fillRef.current('endTime', clockTime(new Date(data.endedAt)));
      fillRef.current('outcome', talk > 0 ? 'Completed' : 'No Answer');
      setStatus('idle');
      if (direction === 'outbound' && row !== null && row !== undefined && onCallEndedRef.current) {
        onCallEndedRef.current({ row, direction, talkDuration: talk });
      }

      const recorder = recorderRef.current;
      recorderRef.current = null;
      if (recorder) {
        recorder.stop().then(async (blob) => {
          if (!blob || !blob.size) return;
          const { folderError } = await saveRecording({
            blob,
            number: call.current.number || data.phoneNumber,
            startedAt: call.current.answeredAt || call.current.startedAt,
            duration: talk || Math.round((Date.now() - new Date(call.current.answeredAt || Date.now())) / 1000),
          });
          const folder = await getRecordingsFolder().catch(() => null);
          setFlash(folderError
            ? `Recording saved in the browser (folder: ${folderError})`
            : folder ? `Recording saved to "${folder.name}"` : 'Recording saved on this PC');
          setTimeout(() => setFlash(''), 4000);
        }).catch(() => {});
      }
    };
    const onError = (data) => {
      if (recorderRef.current) {
        recorderRef.current.cancel();
        recorderRef.current = null;
      }
      setStatus('error');
      setErrorText((data && data.message) || 'Call failed');
      setTimeout(() => { setStatus('idle'); setErrorText(''); }, 5000);
    };
    const handlers = { 'call:incoming': onIncoming, 'call:ringing': onRinging, 'call:answered': onAnswered, 'call:ended': onEnded, 'call:error': onError };
    Object.entries(handlers).forEach(([e, fn]) => socket.on(e, fn));
    return () => Object.entries(handlers).forEach(([e, fn]) => socket.off(e, fn));
  }, [socket]);

  const emit = (event, data) => socket && socket.emit(event, data);

  const dial = (rawNumber = phoneNumber, row = selectedRow) => {
    const number = String(rawNumber || '').trim();
    if (!number || !phoneReady || status !== 'idle') return;
    call.current = { number, row, direction: 'outbound', startedAt: new Date().toISOString() };
    setRemoteParty(number);
    setPhoneNumber(number);
    emit('call:dial', { phoneNumber: number, spreadsheetId, sheetId, rowIndex: row });
    fillColumn('dialingTime', clockTime());
  };
  const handleDial = () => dial();
  const handleHangup = () => emit('call:hangup', {});
  const dialRef = useRef(dial);
  dialRef.current = dial;

  // The lead queue asks the softphone to dial a specific lead.
  useEffect(() => {
    if (!dialRequest || handledDialRef.current === dialRequest) return;
    if (status !== 'idle' || !phoneReady) return;
    handledDialRef.current = dialRequest;
    dial(dialRequest.number, dialRequest.row);
  }, [dialRequest, phoneReady, status]); // eslint-disable-line

  // Enter dials while the softphone is open and ready — also from the spreadsheet
  // (selecting a row fills the number). Typing in a cell, a form field or the notes keeps Enter.
  const canDial = !minimized && view === 'dial' && status === 'idle' && !!phoneNumber.trim() && phoneReady;
  useEffect(() => {
    if (!canDial) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
      const el = document.activeElement;
      const inPanel = panelRef.current && panelRef.current.contains(el);
      const typing = el && (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT'
        || (el.tagName === 'INPUT' && !inPanel));
      if (typing) return; // an open cell editor keeps Enter
      e.preventDefault();
      e.stopPropagation(); // the grid would otherwise open the cell editor
      dialRef.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [canDial, panelRef]);

  const handleSaveLog = () => {
    const c = call.current;
    if (c.startedAt) {
      emit('call:save-log', {
        spreadsheetId,
        sheetId,
        rowIndex: c.row ?? -1,
        direction: c.direction || 'outbound',
        phoneNumber: c.number || remoteParty || phoneNumber,
        callState,
        ringDuration: 0,
        talkDuration: c.talkDuration ?? talkDuration,
        notes,
        startedAt: c.startedAt,
        answeredAt: c.answeredAt || null,
        endedAt: c.endedAt || new Date().toISOString(),
      });
    }
    setNotes('');
    setShowNotes(false);
  };

  const inCall = status === 'incoming' || status === 'ringing' || status === 'answered';
  const label = STATUS_LABEL[status];
  const toggleView = (v) => setView(view === v ? 'dial' : v);

  // Minimized: a compact chip docked in the spreadsheet toolbar.
  if (minimized && dockEl && dockEl.current) {
    return createPortal(
      <div className="softphone-minibar">
        <span className="softphone-minibar-phone"><Phone size={13} /></span>
        <span className="softphone-minibar-label">Softphone</span>
        {inCall && remoteParty && <span className="softphone-minibar-number">{remoteParty}</span>}
        {status === 'answered' && <span className="softphone-minibar-timer">{formatDuration(talkDuration)}</span>}
        <span className={`softphone-header-status ${status}`}>{label}</span>
        {inCall && (
          <button className="softphone-minibar-btn hangup" onClick={handleHangup} title="End call"><PhoneOff size={13} /></button>
        )}
        <button className="softphone-minibar-btn" onClick={() => setMinimized(false)} title="Expand softphone"><Maximize2 size={13} /></button>
      </div>,
      dockEl.current
    );
  }

  return (
    <div
      ref={panelRef}
      className={`softphone-panel${minimized ? ' minimized' : ''}${dragging ? ' dragging' : ''}${historyOpen && !minimized ? ' with-drawer' : ''}`}
      style={{ left: position.x, top: position.y, right: 'auto', bottom: 'auto' }}
    >
      {/* Header (drag handle) */}
      <div className="softphone-header" onMouseDown={onDragStart} style={{ cursor: dragging ? 'grabbing' : 'grab' }}>
        <div className="softphone-title">
          <span className="softphone-title-icon"><Phone size={14} /></span>
          <span>Softphone</span>
          <span className={`softphone-header-status ${status}`}>{label}</span>
        </div>
        <div className="softphone-header-actions">
          {inCall && (
            <button className="softphone-end-call-header-btn" onClick={handleHangup} title="End Call"><PhoneOff size={13} /></button>
          )}
          {selectedRow !== null && selectedRow !== undefined && !minimized && (
            <button className={`softphone-icon-btn${historyOpen ? ' active' : ''}`} onClick={() => setHistoryOpen((v) => !v)} title="Call history for the selected row"><History size={13} /></button>
          )}
          {!minimized && (
            <>
              <button className={`softphone-icon-btn${view === 'recordings' ? ' active' : ''}`} onClick={() => toggleView('recordings')} title="Recordings saved on this PC"><Mic size={13} /></button>
              <button className={`softphone-icon-btn${view === 'settings' ? ' active' : ''}`} onClick={() => toggleView('settings')} title="Phone & recording settings"><Settings size={13} /></button>
            </>
          )}
          <button className="softphone-icon-btn" onClick={() => setMinimized(!minimized)} title={minimized ? 'Expand' : 'Minimize'}>
            {minimized ? <Maximize2 size={13} /> : <Minimize2 size={13} />}
          </button>
        </div>
      </div>

      {!minimized && view !== 'dial' && (
        <div className="softphone-view">
          <button className="softphone-view-back" onClick={() => setView('dial')}><ChevronLeft size={14} /> Back to dialer</button>
          {view === 'settings' && callgate && (
            <>
              <CallgateSettings config={callgate} token={token} onSaved={(cfg) => { setCallgate(cfg); if (cfg.url && cfg.webhook === 'ok') setView('dial'); }} />
              <div className="softphone-settings-sep" />
              <RecordingsSettings />
            </>
          )}
          {view === 'recordings' && <RecordingsPanel />}
        </div>
      )}

      {!minimized && view === 'dial' && (
        <>
          {callgate && !phoneReady && (
            <div className="softphone-sms-msg error">
              No phone set up. <button className="btn btn-sm btn-secondary" onClick={() => setView('settings')}>Set up phone</button>
            </div>
          )}
          {errorText && <div className="softphone-sms-msg error">{errorText}</div>}
          {flash && <div className="softphone-sms-msg">{flash}</div>}

          {inCall ? (
            <div className={`softphone-call-banner ${status}`}>
              <div className="softphone-call-banner-top">
                <span className="softphone-call-timer"><Clock size={12} />{formatDuration(talkDuration)}</span>
              </div>
              <div className="softphone-call-number">{remoteParty || 'Unknown'}</div>
              <div className="softphone-call-status-line">
                <span className={`softphone-status-dot${status === 'ringing' ? ' pulsing' : ''}`} style={{ background: STATUS_COLOR[status] }} />
                <span className="softphone-call-status-text">
                  {status === 'incoming' ? 'Incoming — answer on your phone' : `${label} — talk on your phone`}
                </span>
              </div>
            </div>
          ) : (
            <div className="softphone-ready-row">
              <span className="softphone-status-dot" style={{ background: STATUS_COLOR.idle }} />
              <span className="softphone-ready-text">{phoneReady ? 'Ready to dial' : 'Phone not set up'}</span>
              {remoteParty && <span className="softphone-last-number"><User size={11} /> {remoteParty}</span>}
            </div>
          )}

          <div className="softphone-dial-row">
            <input
              type="tel"
              className="softphone-input"
              value={phoneNumber}
              onChange={(e) => setPhoneNumber(e.target.value)}
              placeholder="Enter number…"
              disabled={status !== 'idle'}
            />
          </div>

          {status === 'idle' && (
            <Dialpad onKey={(k) => setPhoneNumber((p) => p + k)} onClear={() => setPhoneNumber('')} canClear={!!phoneNumber} />
          )}

          <div className="softphone-controls">
            {status === 'idle' && (
              <button className="softphone-call-btn dial" onClick={handleDial} disabled={!phoneNumber.trim() || !phoneReady}>
                <Phone size={20} /><span>Call</span>
              </button>
            )}
            {inCall && (
              <button className="softphone-call-btn hangup" onClick={handleHangup}>
                <PhoneOff size={20} /><span>Hang Up</span>
              </button>
            )}
          </div>

          {(status === 'answered' || (status === 'idle' && call.current.startedAt)) && (
            <div className="softphone-notes-section">
              <button className="softphone-notes-toggle" onClick={() => setShowNotes(!showNotes)}>
                <MessageSquare size={12} />
                {showNotes ? 'Hide Notes' : 'Add Notes'}
                <ChevronDown size={12} style={{ transform: showNotes ? 'rotate(180deg)' : 'none' }} />
              </button>
              {showNotes && (
                <div className="softphone-notes-form">
                  <textarea
                    className="softphone-notes-textarea"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Call notes…"
                    rows={3}
                  />
                  <div className="softphone-notes-actions">
                    <select className="softphone-call-state-select" value={callState} onChange={(e) => setCallState(e.target.value)}>
                      <option value="completed">Completed</option>
                      <option value="no_answer">No Answer</option>
                      <option value="busy">Busy</option>
                      <option value="voicemail">Voicemail</option>
                      <option value="failed">Failed</option>
                    </select>
                    <button className="softphone-btn-save" onClick={handleSaveLog}>Save</button>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Call history drawer: slides out of the panel's right edge. */}
      {historyOpen && !minimized && (
        <aside className="softphone-drawer" aria-label="Call history">
          <CallHistory
            spreadsheetId={spreadsheetId}
            sheetId={sheetId}
            rowIndex={selectedRow}
            token={token}
            onClose={() => setHistoryOpen(false)}
            onCallback={(number) => {
              setHistoryOpen(false);
              setView('dial');
              setPhoneNumber(number);
            }}
          />
        </aside>
      )}
    </div>
  );
}
