import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  Phone, PhoneOff, Mic, MicOff, Pause, Play, Clock, User, ChevronDown, MessageSquare,
  X, Minimize2, Maximize2, History, ArrowDownLeft, ArrowUpRight, CalendarClock, BarChart3, Keyboard,
} from 'lucide-react';
import useDraggablePanel from '../hooks/useDraggablePanel';
import Dialpad from './softphone/Dialpad';
import SmsComposer from './softphone/SmsComposer';
import { HotkeySettings, loadHotkeys, comboFromEvent, cleanNumber } from './softphone/Hotkeys';
import { formatDuration, clockTime } from '../lib/format';
import Webphone from '../lib/webphone';

const STATUS_LABEL = { idle: 'Ready', answered: 'In Call', held: 'On Hold', error: 'Error' };
const STATUS_COLOR = {
  idle: 'var(--text-muted)', ringing: 'var(--warning)', answered: 'var(--success)', held: 'var(--accent)', error: 'var(--danger)',
};

// Outcome written into the admin's "outcome" columns.
function outcomeLabel(cause, talkSeconds) {
  if (cause === 'busy' || cause === 'congestion') return 'Busy';
  if (talkSeconds > 0 && !['no-user-response', 'not-delivered', 'answer'].includes(cause)) return 'Completed';
  return 'No Answer';
}

/**
 * Softphone panel. The agent talks through this browser (lib/webphone.js,
 * WebRTC to Asterisk). Placing a call asks the server to ring this browser
 * phone, which answers by itself, and then the customer; call progress
 * (ringing / answered / ended) comes back over the socket.
 *
 * Props:
 *   socket, spreadsheetId, sheetId, token
 *   extension       – the agent's assigned extension (null = can't place calls)
 *   selectedRow     – selected grid row (0-based)
 *   phoneNumber     – number found in the selected row
 *   prefillNumber   – number to pre-fill when idle ("Call Back" from history)
 *   dockEl          – ref to the toolbar slot for the minimized chip
 *   headerByColRef  – ref: col index -> lowercase header (to find time/outcome columns)
 *   callColumns     – admin mapping: { dialingTime, talkStartTime, endTime, outcome } header fragments
 *   onSaveTimeToCell(row, col, value) – writes into the grid
 *   onOpenCallHistory / onOpenScheduled / onOpenAnalytics
 */
export default function Softphone({
  socket, spreadsheetId, sheetId, token, extension,
  selectedRow, phoneNumber: phoneNumberProp, prefillNumber, dockEl, headerByColRef, callColumns = {},
  onSaveTimeToCell, onOpenCallHistory, onOpenScheduled, onOpenAnalytics,
}) {
  const [minimized, setMinimized] = useState(false);
  const [status, setStatus] = useState('idle'); // idle | ringing | answered | held | error
  const [direction, setDirection] = useState(null); // outbound | inbound
  const [phoneNumber, setPhoneNumber] = useState('');
  const [remoteParty, setRemoteParty] = useState('');
  const [muted, setMuted] = useState(false);
  const [held, setHeld] = useState(false);
  const [ringDuration, setRingDuration] = useState(0);
  const [talkDuration, setTalkDuration] = useState(0);
  const [errorText, setErrorText] = useState('');
  const [hotkeys, setHotkeys] = useState(loadHotkeys);
  const [showHotkeys, setShowHotkeys] = useState(false);
  const [flash, setFlash] = useState(''); // short "Pasted" / "Copied" note
  const [notes, setNotes] = useState('');
  const [showNotes, setShowNotes] = useState(false);
  const [showSms, setShowSms] = useState(false);
  const [callState, setCallState] = useState('completed');
  const [recentCalls, setRecentCalls] = useState([]);
  const [inboundChannelId, setInboundChannelId] = useState(null);
  const [phone, setPhone] = useState({ status: 'connecting', message: '' }); // browser phone registration
  const [phoneStart, setPhoneStart] = useState(0); // bump to reconnect
  const webphone = useRef(null);
  const sipIncoming = useRef(false); // ringing call came straight to the browser (agent to agent)

  // Facts about the current/last call, read by socket handlers. `row` is the
  // grid row the call belongs to — captured at dial/answer so auto-filled
  // times land on that row even if the agent clicks elsewhere mid-call.
  const call = useRef({});
  const selectedRowRef = useRef(null);
  selectedRowRef.current = selectedRow;
  const timerRef = useRef(null);

  const { panelRef, position, dragging, onDragStart } = useDraggablePanel('softphone-position', 300, 80);

  useEffect(() => () => clearInterval(timerRef.current), []);
  useEffect(() => { if (phoneNumberProp) setPhoneNumber(phoneNumberProp); }, [phoneNumberProp]);
  useEffect(() => { if (prefillNumber && status === 'idle') setPhoneNumber(prefillNumber); }, [prefillNumber, status]);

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
    const row = call.current.row ?? selectedRowRef.current;
    const fragments = callColumns[field] || [];
    if (!onSaveTimeToCell || row === null || row === undefined || !headerByColRef.current) return;
    Object.entries(headerByColRef.current).forEach(([col, header]) => {
      if (fragments.some((f) => header.includes(f))) onSaveTimeToCell(row, Number(col), value);
    });
  };
  const fillRef = useRef(fillColumn);
  fillRef.current = fillColumn;

  // Browser phone: registers while the panel is open.
  useEffect(() => {
    if (!extension || !token) return undefined;
    const wp = new Webphone({
      onStatus: (status, message) => setPhone({ status, message }),
      onIncoming: (number) => {
        sipIncoming.current = true;
        call.current = { direction: 'inbound', number, startedAt: new Date().toISOString(), row: null };
        setStatus('ringing');
        setDirection('inbound');
        setRemoteParty(number);
        startTimer(setRingDuration);
      },
      onAnswered: () => {
        setStatus('answered');
        startTimer(setTalkDuration);
      },
      onEnded: () => {
        sipIncoming.current = false;
        clearInterval(timerRef.current);
        setStatus('idle');
        setMuted(false);
        setHeld(false);
      },
    });
    webphone.current = wp;
    wp.start(token).catch(() => setPhone({ status: 'offline', message: 'Could not start the browser phone.' }));
    return () => { webphone.current = null; wp.stop(); };
  }, [extension, token, phoneStart]);

  useEffect(() => {
    if (!socket) return undefined;

    const onRinging = (data) => {
      setStatus('ringing');
      setDirection(data.direction || 'outbound');
      if (data.phoneNumber) setRemoteParty(data.phoneNumber);
      call.current.startedAt = call.current.startedAt || data.startedAt;
      startTimer(setRingDuration);
    };
    const onInbound = (data) => {
      setStatus('ringing');
      setDirection('inbound');
      setRemoteParty(data.callerNumber || 'Unknown');
      setPhoneNumber(data.callerNumber || '');
      setInboundChannelId(data.channelId);
      call.current = { direction: 'inbound', number: data.callerNumber || '', startedAt: new Date().toISOString(), row: null };
      startTimer(setRingDuration);
    };
    const onAnswered = (data) => {
      setStatus('answered');
      setMuted(false);
      setHeld(false);
      setRingDuration(data.ringDuration || 0);
      call.current.answeredAt = data.answeredAt;
      startTimer(setTalkDuration);
      fillRef.current('talkStartTime', clockTime());
    };
    const onEnded = (data) => {
      clearInterval(timerRef.current);
      const talk = data.talkDuration || 0;
      const cause = data.hangupCause || 'normal';
      Object.assign(call.current, { endedAt: data.endedAt, ringDuration: data.ringDuration || 0, talkDuration: talk, recording: data.recording || null });
      setRingDuration(data.ringDuration || 0);
      setTalkDuration(talk);
      setCallState(talk > 0 && cause !== 'no-user-response' && cause !== 'not-delivered' ? 'completed' : 'no_answer');

      if (cause === 'agent-no-answer') {
        // The browser phone didn't pick up, so the customer was never called.
        setErrorText('Your browser phone did not answer — the customer was not called. Check that the phone shows Registered.');
        setTimeout(() => setErrorText(''), 6000);
      } else if (cause !== 'no-dial') { // no-dial: e.g. the 600 echo test
        fillRef.current('endTime', clockTime(new Date(data.endedAt)));
        fillRef.current('outcome', outcomeLabel(cause, talk));
      }

      setStatus('idle');
      setMuted(false);
      setHeld(false);
      setInboundChannelId(null);
      setRecentCalls((prev) => [{
        direction: call.current.direction || 'outbound',
        phoneNumber: call.current.number,
        talkDuration: talk,
        callState: talk > 0 ? 'completed' : 'no_answer',
      }, ...prev].slice(0, 5));
    };
    const onError = (data) => {
      setStatus('error');
      setErrorText((data && data.message) || 'Call failed');
      setTimeout(() => { setStatus('idle'); setErrorText(''); }, 4000);
    };

    const handlers = {
      'call:ringing': onRinging, 'call:inbound': onInbound, 'call:answered': onAnswered,
      'call:ended': onEnded, 'call:error': onError,
    };
    Object.entries(handlers).forEach(([e, fn]) => socket.on(e, fn));
    return () => Object.entries(handlers).forEach(([e, fn]) => socket.off(e, fn));
  }, [socket]);

  const emit = (event, data) => socket && socket.emit(event, data);

  // The agent's own hotkeys work anywhere on the page, ahead of the spreadsheet.
  useEffect(() => {
    const actions = Object.entries(hotkeys);
    if (!actions.length || showHotkeys) return undefined; // off while setting them
    const note = (text) => { setFlash(text); setTimeout(() => setFlash(''), 2000); };
    const onKey = async (e) => {
      const combo = comboFromEvent(e);
      const action = combo && (actions.find(([, key]) => key === combo) || [])[0];
      if (!action) return;
      e.preventDefault();
      e.stopPropagation();
      try {
        if (action === 'paste') {
          if (status !== 'idle') { note('Finish the current call first.'); return; }
          const number = cleanNumber(await navigator.clipboard.readText());
          if (!number) { note('Nothing to paste — copy a number first.'); return; }
          setPhoneNumber(number);
          setMinimized(false);
          note(`Pasted ${number}`);
        } else if (action === 'copy') {
          const number = phoneNumber.trim() || remoteParty;
          if (!number) { note('No number to copy.'); return; }
          await navigator.clipboard.writeText(number);
          note(`Copied ${number}`);
        }
      } catch (err) {
        note('The browser blocked the clipboard — allow it (lock icon in the address bar).');
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [hotkeys, showHotkeys, status, phoneNumber, remoteParty]);

  const handleDial = () => {
    const number = phoneNumber.trim();
    if (!number || !extension) return;
    call.current = { direction: 'outbound', number, row: selectedRow, startedAt: new Date().toISOString() };
    setRemoteParty(number);
    setDirection('outbound');
    emit('call:dial', { phoneNumber: number, spreadsheetId, sheetId, rowIndex: selectedRow });
    fillColumn('dialingTime', clockTime());
  };

  const wp = webphone.current;
  const handleAnswer = () => {
    if (sipIncoming.current) {
      wp && wp.answer();
      return;
    }
    call.current.row = selectedRowRef.current;
    emit('call:answer', { channelId: inboundChannelId });
  };
  const handleHangup = () => {
    if (wp && wp.inCall) wp.hangup();
    else emit('call:hangup', { channelId: inboundChannelId || undefined });
  };
  const handleToggleMute = () => {
    setMuted(!muted);
    wp && wp.setMuted(!muted);
  };
  const handleToggleHold = () => {
    setHeld(!held);
    setStatus(held ? 'answered' : 'held');
    wp && wp.setHeld(!held);
  };
  const phoneReady = phone.status === 'registered';

  const handleSaveLog = () => {
    const c = call.current;
    if (c.startedAt) {
      emit('call:save-log', {
        spreadsheetId,
        sheetId,
        rowIndex: c.row ?? selectedRow,
        direction: c.direction || 'outbound',
        phoneNumber: c.number || remoteParty || phoneNumber,
        callState,
        ringDuration: c.ringDuration ?? ringDuration,
        talkDuration: c.talkDuration ?? talkDuration,
        notes,
        startedAt: c.startedAt,
        answeredAt: c.answeredAt || null,
        endedAt: c.endedAt || new Date().toISOString(),
        recordingUrl: c.recording || null,
      });
    }
    setNotes('');
    setShowNotes(false);
  };

  const inCall = status === 'ringing' || status === 'answered' || status === 'held';
  const label = status === 'ringing' ? (direction === 'inbound' ? 'Incoming Call' : 'Ringing…') : STATUS_LABEL[status];

  // Minimized: a compact chip docked in the spreadsheet toolbar.
  if (minimized && dockEl && dockEl.current) {
    return createPortal(
      <div className="softphone-minibar">
        <span className="softphone-minibar-phone"><Phone size={13} /></span>
        <span className="softphone-minibar-label">Softphone</span>
        <span className={`softphone-header-status ${status}`}>{label}</span>
        {status === 'ringing' && direction === 'inbound' && (
          <button className="softphone-minibar-btn answer" onClick={handleAnswer} title="Answer call"><Phone size={13} /></button>
        )}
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
      className={`softphone-panel${minimized ? ' minimized' : ''}${dragging ? ' dragging' : ''}`}
      style={{ left: position.x, top: position.y, right: 'auto', bottom: 'auto' }}
    >
      {/* Header (drag handle) */}
      <div className="softphone-header" onMouseDown={onDragStart} style={{ cursor: dragging ? 'grabbing' : 'grab' }}>
        <div className="softphone-title">
          <span className="softphone-title-icon"><Phone size={14} /></span>
          <span>Softphone{extension ? ` · ${extension}` : ''}</span>
          <span className={`softphone-header-status ${status}`}>{label}</span>
        </div>
        <div className="softphone-header-actions">
          {inCall && (
            <button className="softphone-end-call-header-btn" onClick={handleHangup} title="End Call"><PhoneOff size={13} /></button>
          )}
          {selectedRow !== null && selectedRow !== undefined && !minimized && (
            <button className="softphone-icon-btn" onClick={onOpenCallHistory} title="View call history for selected row"><History size={13} /></button>
          )}
          {!minimized && (
            <>
              <button className={`softphone-icon-btn${showHotkeys ? ' active' : ''}`} onClick={() => setShowHotkeys(!showHotkeys)} title="Hotkeys"><Keyboard size={13} /></button>
              <button className="softphone-icon-btn" onClick={onOpenScheduled} title="Call backs & batch dial"><CalendarClock size={13} /></button>
              <button className="softphone-icon-btn" onClick={onOpenAnalytics} title="Call analytics"><BarChart3 size={13} /></button>
            </>
          )}
          <button className="softphone-icon-btn" onClick={() => setMinimized(!minimized)} title={minimized ? 'Expand' : 'Minimize'}>
            {minimized ? <Maximize2 size={13} /> : <Minimize2 size={13} />}
          </button>
          {!minimized && (
            <button className="softphone-icon-btn" onClick={() => setMinimized(true)} title="Close"><X size={13} /></button>
          )}
        </div>
      </div>

      {!minimized && (
        <>
          {!extension && (
            <div className="softphone-sms-msg error">No phone extension is assigned to your account. Ask an admin to set one.</div>
          )}
          {extension && !phoneReady && (
            <div className="softphone-sms-msg error">
              {phone.status === 'connecting' ? 'Connecting your browser phone…' : phone.message || 'Browser phone is not connected.'}
              {phone.status === 'cert' && wp && wp.certUrl && (
                <> <a href={wp.certUrl} target="_blank" rel="noreferrer">Open phone server</a></>
              )}
              {phone.status !== 'connecting' && phone.status !== 'no-extension' && phone.status !== 'insecure' && (
                <> <button className="btn btn-sm btn-secondary" onClick={() => setPhoneStart((n) => n + 1)}>Retry</button></>
              )}
            </div>
          )}
          {errorText && <div className="softphone-sms-msg error">{errorText}</div>}

          {inCall ? (
            <div className={`softphone-call-banner ${status}`}>
              <div className="softphone-call-banner-top">
                <span className="softphone-direction-badge">
                  {direction === 'inbound' ? <ArrowDownLeft size={12} /> : <ArrowUpRight size={12} />}
                  {direction === 'inbound' ? 'Inbound' : 'Outbound'}
                </span>
                <span className="softphone-call-timer">
                  <Clock size={12} />
                  {formatDuration(status === 'ringing' ? ringDuration : talkDuration)}
                </span>
              </div>
              <div className="softphone-call-number">{remoteParty || 'Unknown'}</div>
              <div className="softphone-call-status-line">
                <span className={`softphone-status-dot${status === 'ringing' ? ' pulsing' : ''}`} style={{ background: STATUS_COLOR[status] }} />
                <span className="softphone-call-status-text">{label}</span>
                {status === 'held' && <span className="softphone-hold-tag">On Hold</span>}
                <button className="softphone-end-call-banner-btn" onClick={handleHangup} title="End Call">
                  <PhoneOff size={14} /><span>End Call</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="softphone-ready-row">
              <span className="softphone-status-dot" style={{ background: STATUS_COLOR.idle }} />
              <span className="softphone-ready-text">{phoneReady ? 'Ready to dial' : 'Phone offline'}</span>
              {remoteParty && <span className="softphone-last-number"><User size={11} /> {remoteParty}</span>}
            </div>
          )}

          {showHotkeys && <HotkeySettings hotkeys={hotkeys} onChange={setHotkeys} />}
          {flash && <div className="softphone-sms-msg">{flash}</div>}

          <div className="softphone-dial-row">
            <input
              type="tel"
              className="softphone-input"
              value={phoneNumber}
              onChange={(e) => setPhoneNumber(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && status === 'idle' && handleDial()}
              placeholder="Enter number…"
              disabled={status !== 'idle'}
            />
          </div>

          {status === 'idle' && (
            <Dialpad onKey={(k) => setPhoneNumber((p) => p + k)} onClear={() => setPhoneNumber('')} canClear={!!phoneNumber} />
          )}

          <div className="softphone-controls">
            {status === 'answered' && (
              <button className={`softphone-round-btn${muted ? ' active' : ''}`} onClick={handleToggleMute} title={muted ? 'Unmute' : 'Mute'}>
                {muted ? <MicOff size={16} /> : <Mic size={16} />}
                <span>{muted ? 'Unmute' : 'Mute'}</span>
              </button>
            )}
            {status === 'idle' && (
              <>
                <button className="softphone-call-btn dial" onClick={handleDial} disabled={!phoneNumber.trim() || !extension || !phoneReady}>
                  <Phone size={20} /><span>Call</span>
                </button>
                <button className="softphone-call-btn sms" onClick={() => setShowSms(!showSms)} title="Send SMS">
                  <MessageSquare size={18} /><span>SMS</span>
                </button>
              </>
            )}
            {status === 'ringing' && direction === 'inbound' && (
              <button className="softphone-call-btn answer" onClick={handleAnswer}>
                <Phone size={20} /><span>Answer</span>
              </button>
            )}
            {inCall && (
              <button className="softphone-call-btn hangup" onClick={handleHangup}>
                <PhoneOff size={20} /><span>Hang Up</span>
              </button>
            )}
            {(status === 'answered' || status === 'held') && (
              <button className={`softphone-round-btn${held ? ' active' : ''}`} onClick={handleToggleHold} title={held ? 'Resume' : 'Hold'}>
                {held ? <Play size={16} /> : <Pause size={16} />}
                <span>{held ? 'Resume' : 'Hold'}</span>
              </button>
            )}
          </div>

          {showSms && <SmsComposer to={remoteParty || phoneNumber} token={token} />}

          {(status === 'answered' || status === 'held' || (status === 'idle' && call.current.startedAt)) && (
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

          {recentCalls.length > 0 && (
            <div className="softphone-history">
              <div className="softphone-history-header"><Clock size={12} /><span>Recent Calls</span></div>
              <div className="softphone-history-list">
                {recentCalls.map((c, i) => (
                  <div key={i} className="softphone-history-item">
                    <span className="softphone-history-direction">{c.direction === 'outbound' ? '↑' : '↓'}</span>
                    <span className="softphone-history-number">{c.phoneNumber}</span>
                    <span className="softphone-history-duration">{formatDuration(c.talkDuration)}</span>
                    <span className={`softphone-history-state state-${c.callState}`}>{c.callState}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
