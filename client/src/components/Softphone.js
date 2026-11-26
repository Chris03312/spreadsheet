import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  Phone, PhoneOff, Clock, User, ChevronLeft,
  Minimize2, Maximize2, History, Settings,
} from 'lucide-react';
import useDraggablePanel from '../hooks/useDraggablePanel';
import Dialpad from './softphone/Dialpad';
import CallgateSettings from './softphone/CallgateSettings';
import CallHistory from './CallHistory';
import { formatDuration, clockTime } from '../lib/format';

const STATUS_LABEL = { idle: 'Ready', incoming: 'Incoming', ringing: 'Dialing…', answered: 'In Call', error: 'Error' };
const STATUS_COLOR = { idle: 'var(--text-muted)', incoming: 'var(--warning)', ringing: 'var(--warning)', answered: 'var(--success)', error: 'var(--danger)' };
const NO_PHONE = { url: '', username: '', hasPassword: false };

/**
 * Softphone panel. Calls go out through the agent's own gateway phone (Call Gateway app)
 * (set under ⚙): the server tells that phone to dial, and the agent talks on it.
 * Call progress (ringing / answered / ended) comes back over the socket.
 * The call's audio stays on the phone; the PC neither carries nor records it.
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
// Several tabs get the same incoming call; the first to claim it logs it.
// shortcut: two tabs ending the same call within the same instant could both log; use a server-side unique key if that shows up.
function claimInboundLog(startedAt) {
  const key = `call-logged:${startedAt}`;
  try {
    if (localStorage.getItem(key)) return false;
    localStorage.setItem(key, '1');
    setTimeout(() => localStorage.removeItem(key), 60000);
  } catch {
    // No storage: log here rather than lose the call.
  }
  return true;
}

export default function Softphone({
  socket, spreadsheetId, sheetId, token,
  selectedRow, phoneNumber: phoneNumberProp, prefillNumber, dialRequest, dockEl, headerByColRef, callColumns = {},
  onSaveTimeToCell, onCallEnded,
}) {
  const [historyOpen, setHistoryOpen] = useState(false);
  // Bumped when a call log is saved (and again once its recording has had
  // time to upload), so an open call log refreshes itself.
  const [logsVersion, setLogsVersion] = useState(0);
  useEffect(() => {
    if (!socket) return undefined;
    const timers = [];
    const onSaved = () => {
      setLogsVersion((v) => v + 1);
      timers.push(setTimeout(() => setLogsVersion((v) => v + 1), 8000));
    };
    socket.on('call:log-saved', onSaved);
    return () => {
      socket.off('call:log-saved', onSaved);
      timers.forEach(clearTimeout);
    };
  }, [socket]);
  const [minimized, setMinimized] = useState(true); // docked in the toolbar until expanded
  const [view, setView] = useState('dial'); // dial | settings
  const [status, setStatus] = useState('idle'); // idle | ringing | answered | error
  const [phoneNumber, setPhoneNumber] = useState('');
  const [remoteParty, setRemoteParty] = useState('');
  const [talkDuration, setTalkDuration] = useState(0);
  const [errorText, setErrorText] = useState('');
  const [flash, setFlash] = useState('');
  // The agent's gateway phone ({ url, username, hasPassword }); null while loading.
  const [callgate, setCallgate] = useState(null);
  const phoneReady = !!(callgate && callgate.url);

  // Facts about the current/last call, read by socket handlers. `row` is the
  // grid row the call belongs to — captured at dial so auto-filled times land
  // on that row even if the agent clicks elsewhere mid-call.
  // `mine`: this browser tab placed the call. Call events reach every tab the
  // agent has open, so only the dialing tab writes times into its row and saves
  // the log; other tabs just show the call.
  const call = useRef({});
  const timerRef = useRef(null);
  const onCallEndedRef = useRef(onCallEnded);
  onCallEndedRef.current = onCallEnded;
  const handledDialRef = useRef(null);
  const hangupTimerRef = useRef(null);
  const endCallRef = useRef(null); // the call:ended handler, for ending locally

  const { panelRef, position, dragging, onDragStart } = useDraggablePanel('softphone-position', 300, 80);

  useEffect(() => () => {
    clearInterval(timerRef.current);
    clearTimeout(hangupTimerRef.current);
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
    if (!call.current.mine || call.current.row === null) return; // another tab's call, or inbound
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
    };
    const onEnded = (data) => {
      clearInterval(timerRef.current);
      clearTimeout(hangupTimerRef.current);
      // The server may not know the call's timing (e.g. it restarted mid-call).
      const talk = data.talkDuration ?? (call.current.answeredAt
        ? Math.max(0, Math.round((new Date(data.endedAt) - new Date(call.current.answeredAt)) / 1000))
        : 0);
      const direction = data.direction || call.current.direction || 'outbound';
      const row = call.current.row ?? selectedRow;
      const mine = !!call.current.mine;
      Object.assign(call.current, { endedAt: data.endedAt, talkDuration: talk, direction });
      setTalkDuration(talk);
      // Every call is logged once: by the tab that dialed it; an incoming call
      // (no dialing tab) by whichever open tab claims it first.
      if (mine || (direction === 'inbound' && claimInboundLog(call.current.startedAt || data.endedAt))) {
        insertLogRef.current(talk > 0 ? 'completed' : 'no_answer');
      }
      fillRef.current('endTime', clockTime(new Date(data.endedAt)));
      fillRef.current('outcome', talk > 0 ? 'Completed' : 'No Answer');
      setStatus('idle');
      if (mine && direction === 'outbound' && row !== null && row !== undefined && onCallEndedRef.current) {
        onCallEndedRef.current({ row, direction, talkDuration: talk });
      }
      call.current = {}; // the next call's events must not look like this tab's
    };
    const onError = (data) => {
      setStatus('error');
      setErrorText((data && data.message) || 'Call failed');
      setTimeout(() => { setStatus('idle'); setErrorText(''); }, 5000);
    };
    endCallRef.current = onEnded;
    const handlers = { 'call:incoming': onIncoming, 'call:ringing': onRinging, 'call:answered': onAnswered, 'call:ended': onEnded, 'call:error': onError };
    Object.entries(handlers).forEach(([e, fn]) => socket.on(e, fn));
    return () => Object.entries(handlers).forEach(([e, fn]) => socket.off(e, fn));
  }, [socket]);

  const emit = (event, data) => socket && socket.emit(event, data);

  const dial = (rawNumber = phoneNumber, row = selectedRow) => {
    const number = String(rawNumber || '').trim();
    if (!number || !phoneReady || status !== 'idle') return;
    call.current = { number, row, spreadsheetId, sheetId, direction: 'outbound', startedAt: new Date().toISOString(), mine: true };
    setRemoteParty(number);
    setPhoneNumber(number);
    emit('call:dial', { phoneNumber: number, spreadsheetId, sheetId, rowIndex: row });
    fillColumn('dialingTime', clockTime());
  };
  const handleDial = () => dial();
  // If the server never answers (connection lost), end the call here after 8s
  // so the softphone isn't stuck "in call".
  const handleHangup = () => {
    emit('call:hangup', {});
    clearTimeout(hangupTimerRef.current);
    hangupTimerRef.current = setTimeout(() => {
      if (!endCallRef.current) return;
      endCallRef.current({ endedAt: new Date().toISOString() });
      setFlash('No answer from the server. If the call is still going, end it on your phone.');
      setTimeout(() => setFlash(''), 6000);
    }, 8000);
  };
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
  // (selecting a row fills the number). Typing in a cell or a form field keeps Enter.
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

  // Saves the call log. Runs on its own when every call ends.
  const insertLog = (state) => {
    const c = call.current;
    if (!c.startedAt) return;
    emit('call:save-log', {
      spreadsheetId: c.spreadsheetId ?? spreadsheetId,
      sheetId: c.sheetId ?? sheetId,
      rowIndex: c.row ?? -1,
      direction: c.direction || 'outbound',
      phoneNumber: c.number || remoteParty || phoneNumber,
      callState: state,
      ringDuration: 0,
      talkDuration: c.talkDuration ?? talkDuration,
      startedAt: c.startedAt,
      answeredAt: c.answeredAt || null,
      endedAt: c.endedAt || new Date().toISOString(),
    });
  };
  const insertLogRef = useRef(insertLog);
  insertLogRef.current = insertLog;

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
      style={{ /* wider with the history drawer open: keep it on screen */
        left: historyOpen && !minimized ? Math.max(4, Math.min(position.x, window.innerWidth - 624)) : position.x,
        top: position.y,
        right: 'auto',
        bottom: 'auto',
      }}
    >
      {/* Header (drag handle) */}
      <div className="softphone-header" onMouseDown={onDragStart} style={{ cursor: dragging ? 'grabbing' : 'grab' }}>
        <div className="softphone-title">
          <span className="softphone-title-icon"><Phone size={14} /></span>
          <span className="softphone-title-text">Softphone</span>
          <span className={`softphone-header-status ${status}`}>{label}</span>
        </div>
        <div className="softphone-header-actions">
          {!minimized && (
            <button className={`softphone-icon-btn${historyOpen ? ' active' : ''}`} onClick={() => setHistoryOpen((v) => !v)} title="Call log"><History size={13} /></button>
          )}
          {!minimized && (
            <>
              <button className={`softphone-icon-btn${view === 'settings' ? ' active' : ''}`} onClick={() => toggleView('settings')} title="Phone settings"><Settings size={13} /></button>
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
            <CallgateSettings config={callgate} token={token} onSaved={(cfg) => { setCallgate(cfg); if (cfg.url && cfg.webhook === 'ok') setView('dial'); }} />
          )}
        </div>
      )}

      {/* No phone yet: a centered prompt instead of the dialpad. */}
      {!minimized && view === 'dial' && callgate && !phoneReady && (
        <div className="softphone-setup-empty">
          <span className="softphone-setup-empty-icon"><Phone size={22} /></span>
          <p>No phone set up yet.</p>
          <button className="btn btn-primary" onClick={() => setView('settings')}>Set up phone</button>
        </div>
      )}

      {!minimized && view === 'dial' && phoneReady && (
        <>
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

          {!inCall && (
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
          )}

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
            refreshKey={logsVersion}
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
