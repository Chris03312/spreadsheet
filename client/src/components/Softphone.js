import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  Phone, PhoneOff, Clock, User, ChevronLeft,
  Minimize2, Maximize2, History, Settings, ListOrdered, MessageSquare,
} from 'lucide-react';
import useDraggablePanel from '../hooks/useDraggablePanel';
import Dialpad from './softphone/Dialpad';
import CallgateSettings from './softphone/CallgateSettings';
import SmsPhones from './softphone/SmsPhones';
import SmsTab from './softphone/SmsTab';
import CallHistory from './CallHistory';
import { callResultFor, isCompletePtp, PTP_FILL } from '../lib/callResult';
import { formatDuration, clockTime, sheetDate, isoDate } from '../lib/format';
import { officeHour } from '../lib/timezone';
import Skeleton from './Skeleton';
import CallSim from './softphone/CallSim';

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
 *   headerTextRef   – ref: col index -> header text as typed (for the wrap-up labels)
 *   dropdowns       – header (lowercase) -> options, from Admin → Dropdowns
 *   callColumns     – admin mapping: { dialingTime, ringTime, pickupTime, talkStartTime,
 *                     endTime, dialingRounds, outcome, wrapUp }
 *                     wrapUp lists the columns asked after each call, in order.
 *   onSaveTimeToCell(row, col, value) – writes into the grid
 *   onSaveCells(row, [{ col, value }]) – writes several cells in one save
 *   onFillRow(row, color) – fills the whole row (a complete PTP form: yellow)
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

// After a pick in the softphone, hand the keyboard back to the sheet: focus left on a
// dropdown would keep the arrow keys changing it instead of moving between cells.
function backToSheet() {
  const grid = document.querySelector('[data-testid="data-grid-canvas"]');
  if (grid) grid.focus({ preventScroll: true });
  else if (document.activeElement) document.activeElement.blur();
}

// Per browser tab (sessionStorage), kept on refresh.
const remembered = (key) => { try { return sessionStorage.getItem(key); } catch { return null; } };

export default function Softphone({
  socket, spreadsheetId, sheetId, token,
  callsOn = true, smsOn = true, // admin switches: off hides that part
  selectedRow, phoneNumber: phoneNumberProp, prefillNumber, dialRequest, dockEl, headerByColRef, headerTextRef, dropdowns = {}, callColumns = {},
  onSaveTimeToCell, onSaveCells, onFillRow, onCallEnded,
  resolveRow,           // (number, pickedRow) -> the row holding that number, or null
  getCellValue,         // (row, col) -> the cell's value, undefined while not loaded
  getLead,             // row -> { name, phone } from the queue, for the call screen
  outcomeOptions = [],  // call results the agent picks after a call
  queueCount,           // uncalled leads, shown on the Queue tab
  onCallbacksChanged,   // a callback was scheduled from the result step
  onPickCallback,       // ({ row, phone }) open the full callback form
  children, // the Queue tab: the calling queue (one agent console)
}) {
  // Tabs: Queue | Dialer (Call while talking, Result after) | History.
  // The Queue tab is always there; outside a spreadsheet it says so.
  const [tab, setTab] = useState(() => { const t = remembered('softphoneTab'); return ['queue', 'dialer', 'sms', 'history'].includes(t) ? t : 'queue'; });
  // After an outbound call from a row: the agent must pick a result before the next call.
  const [wrapUp, setWrapUp] = useState(null); // { row, number, talk } | null
  const [result, setResult] = useState('');
  const [fieldValues, setFieldValues] = useState({}); // wrap-up columns: col -> typed value
  const [callbackAt, setCallbackAt] = useState(null); // Date | null
  const [notes, setNotes] = useState('');
  const [savingResult, setSavingResult] = useState(false);
  const lastLogIdRef = useRef(null);
  // Bumped when a call log is saved (and again once its recording has had
  // time to upload), so an open call log refreshes itself.
  const [logsVersion, setLogsVersion] = useState(0);
  useEffect(() => {
    if (!socket) return undefined;
    const timers = [];
    const onSaved = (log) => {
      if (log && log.id) lastLogIdRef.current = log.id;
      setLogsVersion((v) => v + 1);
      timers.push(setTimeout(() => setLogsVersion((v) => v + 1), 8000));
    };
    socket.on('call:log-saved', onSaved);
    return () => {
      socket.off('call:log-saved', onSaved);
      timers.forEach(clearTimeout);
    };
  }, [socket]);
  const [minimized, setMinimized] = useState(() => remembered('softphoneOpen') !== '1'); // docked in the toolbar until expanded
  // A refresh leaves the softphone as it was: open or minimized, on the same tab.
  useEffect(() => {
    try {
      sessionStorage.setItem('softphoneOpen', minimized ? '0' : '1');
      sessionStorage.setItem('softphoneTab', tab);
    } catch { /* storage off: not remembered */ }
  }, [minimized, tab]);
  const [historyOpen, setHistoryOpen] = useState(false); // History drawer, left of the docked softphone
  // On a spreadsheet the open softphone docks as a full-height column on the
  // right (the sheet narrows, nothing hides behind it); its History opens as a
  // drawer on the softphone's left edge.
  const docked = !!spreadsheetId && !minimized;
  const historyDocked = docked && historyOpen && callsOn;
  useEffect(() => {
    document.body.classList.toggle('softphone-docked', docked);
    document.body.classList.toggle('softphone-history-docked', historyDocked);
    return () => document.body.classList.remove('softphone-docked', 'softphone-history-docked');
  }, [docked, historyDocked]);
  // Docking while the History tab is showing: History moves to its left panel.
  useEffect(() => {
    if (docked && tab === 'history') { setTab('queue'); setHistoryOpen(true); }
  }, [docked, tab]);
  const [view, setView] = useState('dial'); // dial | settings (settings covers the tabs)
  const [status, setStatus] = useState('idle'); // idle | ringing | answered | error
  const [phoneNumber, setPhoneNumber] = useState('');
  const [remoteParty, setRemoteParty] = useState('');
  const [talkDuration, setTalkDuration] = useState(0);
  const [errorText, setErrorText] = useState('');
  const [flash, setFlash] = useState('');
  // The agent's gateway phone ({ url, username, hasPassword }); null while loading.
  const [callgate, setCallgate] = useState(null);
  const phoneReady = !!(callgate && callgate.url);
  // Settings view: 'call' or 'sms' setup; the SMS login is loaded when its form opens.
  const [setupKind, setSetupKind] = useState('call');
  // An admin turned calls or SMS off: leave the hidden tab / setup for one still on.
  useEffect(() => {
    if (!callsOn && ['queue', 'dialer', 'history'].includes(tab)) setTab('sms');
    if (!smsOn && tab === 'sms') setTab('queue');
    if (!callsOn && setupKind === 'call') setSetupKind('sms');
    if (!smsOn && setupKind === 'sms') setSetupKind('call');
  }, [callsOn, smsOn, tab, setupKind]);
  const [smsVersion, setSmsVersion] = useState(0); // remounts the SMS tab after its setup is saved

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
  // A call belongs to the sheet it was dialed from (`link`, captured at dial:
  // its ids, header names and result form), so the agent can open another page
  // mid-call. Writes go through the grid while that sheet is open here, else
  // straight to the server.
  const isOpenSheet = (link) => !!link && link.spreadsheetId === spreadsheetId && link.sheetId === sheetId;
  const writeRow = (link, row, cells) => {
    if (!link || row === null || row === undefined || !cells.length) return;
    if (isOpenSheet(link) && onSaveCells) { onSaveCells(row, cells); return; }
    fetch(`/api/spreadsheets/${link.spreadsheetId}/sheets/${link.sheetId}/cells`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'softphone', cells: cells.map((c) => ({ row_index: row, col_index: c.col, value: c.value })) }),
    }).catch(() => {});
  };
  // The cells of `link`'s row whose header matches one of the admin's fragments for `field`.
  const cellsFor = (link, field, value) => {
    const fragments = ((link && link.callColumns) || {})[field] || [];
    return Object.entries((link && link.headers) || {})
      .filter(([, header]) => fragments.some((f) => header.includes(f)))
      .map(([col]) => ({ col: Number(col), value }));
  };
  const fillColumn = (field, value) => {
    const c = call.current;
    if (!c.mine || c.row === null || c.row === undefined) return; // another tab's call, inbound, or no row
    writeRow(c.link, c.row, cellsFor(c.link, field, value));
  };
  const fillRef = useRef(fillColumn);
  fillRef.current = fillColumn;
  const isOpenSheetRef = useRef(isOpenSheet);
  isOpenSheetRef.current = isOpenSheet;
  // Same, for a row whose call has already ended (the result step).
  const fillRow = (link, row, field, value) => writeRow(link, row, cellsFor(link, field, value));
  const hasOutcomeColumn = (callColumns.outcome || []).length > 0;

  // The end-of-call form: the admin's wrap-up column names (Admin → Call
  // Settings), matched to this tab's headers. A column with a Dropdowns list
  // gets a select; the others get a text field. The Call outcome column (Call
  // Result) is set by the softphone, so it is left out. The first Call
  // Disposition column (else a "result" column) is the required pick the queue
  // waits for before it moves on.
  const sheetWrapUpFields = (() => {
    const names = Array.isArray(callColumns.wrapUp) ? callColumns.wrapUp : [];
    // Never saved (older settings): only the disposition is required, as before.
    const requiredNames = Array.isArray(callColumns.wrapUpRequired) ? new Set(callColumns.wrapUpRequired.map((n) => String(n).toLowerCase())) : null;
    const headers = (headerByColRef && headerByColRef.current) || {};
    const texts = (headerTextRef && headerTextRef.current) || {};
    const seen = new Set();
    const fields = [];
    for (const name of names) {
      const key = String(name).replace(/[\s\u00a0]+/g, ' ').trim().toLowerCase();
      if (!key) continue;
      const entry = Object.entries(headers).find(([, h]) => h === key)
        || Object.entries(headers).find(([, h]) => h && (h.includes(key) || key.includes(h)));
      if (!entry) continue;
      if ((callColumns.outcome || []).some((f) => entry[1].includes(f))) continue; // set by the softphone
      const col = Number(entry[0]);
      if (seen.has(col)) continue;
      seen.add(col);
      fields.push({ col, header: entry[1], label: texts[col] || name, options: dropdowns[entry[1]] || [], required: requiredNames ? requiredNames.has(String(name).toLowerCase()) : null });
    }
    let outcomeIndex = fields.findIndex((f) => /disposition/i.test(f.header));
    if (outcomeIndex < 0) outcomeIndex = fields.findIndex((f) => /result/i.test(f.header));
    fields.forEach((f, i) => { f.isOutcome = i === outcomeIndex; if (f.required === null) f.required = f.isOutcome; });
    return fields;
  })();
  // The form on screen: the ended call's (from its sheet), else this sheet's.
  const wrapUpFields = wrapUp && wrapUp.link ? wrapUp.link.fields : sheetWrapUpFields;
  const outcomeCol = wrapUpFields.find((f) => f.isOutcome) || null;
  const outcomeColRef = useRef(outcomeCol ? outcomeCol.col : null);
  outcomeColRef.current = outcomeCol ? outcomeCol.col : null;
  const resultMissing = wrapUpFields.length
    ? wrapUpFields.some((f) => f.required && !String((f.isOutcome ? result : fieldValues[f.col]) || '').trim())
    : !result;

  useEffect(() => {
    if (!socket) return undefined;
    const onRinging = (data) => {
      setStatus('ringing');
      setTab('dialer');
      if (data.phoneNumber) setRemoteParty(data.phoneNumber);
      call.current.startedAt = call.current.startedAt || data.startedAt;
      if (!call.current.rangAt) { // ringing can be reported more than once per call
        call.current.rangAt = Date.now();
        fillRef.current('ringTime', clockTime());
      }
    };
    const onIncoming = (data) => {
      setStatus('incoming');
      setTab('dialer');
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
      const answered = clockTime(new Date(data.answeredAt || Date.now()));
      fillRef.current('pickupTime', answered);
      fillRef.current('talkStartTime', answered);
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
      fillRef.current('outcome', callResultFor({ answered: talk > 0 || !!call.current.answeredAt, rang: !!call.current.rangAt, agentHungUp: !!call.current.agentHungUp }));
      setStatus('idle');
      const { link } = call.current;
      const fromRow = mine && direction === 'outbound' && !!link && row !== null && row !== undefined;
      if (fromRow && (link.fields.length > 0 || link.hasOutcome)) {
        // The result step: the queue moves on once the agent saves the form.
        setWrapUp({ row, number: call.current.number, talk, link });
        setResult(''); // the agent always picks the result

        setFieldValues({});
        setCallbackAt(null);
        setTab('dialer');
      } else {
        if (fromRow && isOpenSheetRef.current(link) && onCallEndedRef.current) onCallEndedRef.current({ row, direction, talkDuration: talk });
        setNotes('');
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

  const dial = (rawNumber = phoneNumber, pickedRow = selectedRow) => {
    const number = String(rawNumber || '').trim();
    // Times and the result go to the row holding the dialed number (a typed
    // number may belong to another row, or to none).
    const row = resolveRow ? resolveRow(number, pickedRow) : pickedRow;
    if (!number || !phoneReady || status !== 'idle') return;
    if (wrapUp) {
      setTab('dialer');
      setMinimized(false);
      setFlash('Pick a call result first.');
      setTimeout(() => setFlash(''), 4000);
      return;
    }
    lastLogIdRef.current = null;
    setNotes('');
    const link = spreadsheetId && sheetId ? {
      spreadsheetId, sheetId, headers: { ...((headerByColRef && headerByColRef.current) || {}) }, fields: sheetWrapUpFields, hasOutcome: hasOutcomeColumn, callColumns,
    } : null;
    call.current = { number, row, spreadsheetId, sheetId, link, direction: 'outbound', startedAt: new Date().toISOString(), mine: true };
    setRemoteParty(number);
    setPhoneNumber(number);
    emit('call:dial', { phoneNumber: number, spreadsheetId, sheetId, rowIndex: row });
    fillColumn('dialingTime', clockTime());
    countDialingRound(row);
  };
  // Dialing Rounds: one more than the cell holds. Skipped while the row's cells
  // aren't loaded, so an unknown count is never reset to 1.
  const countDialingRound = (row) => {
    const fragments = callColumns.dialingRounds || [];
    if (!fragments.length || !getCellValue || !onSaveTimeToCell || row === null || row === undefined || !headerByColRef || !headerByColRef.current) return;
    Object.entries(headerByColRef.current).forEach(([col, header]) => {
      if (!fragments.some((f) => header.includes(f))) return;
      const current = getCellValue(row, Number(col));
      if (current === undefined) return;
      onSaveTimeToCell(row, Number(col), String((parseInt(current, 10) || 0) + 1));
    });
  };
  const handleDial = () => dial();
  // If the server never answers (connection lost), end the call here after 8s
  // so the softphone isn't stuck "in call".
  const handleHangup = () => {
    call.current.agentHungUp = true; // for the Call Result: Hang_up_by_Agent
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
  const canDial = !minimized && view === 'dial' && tab === 'dialer' && !wrapUp && status === 'idle' && !!phoneNumber.trim() && phoneReady;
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
      notes,
    });
  };
  const insertLogRef = useRef(insertLog);
  insertLogRef.current = insertLog;

  // Saves the result step: every filled wrap-up column into its mapped cell,
  // the note onto the call log, an optional callback; then the queue moves on.
  const saveResult = async (dialNext) => {
    if (!wrapUp || savingResult) return;
    const { link } = wrapUp;
    const fields = link.fields;
    if (resultMissing) return;
    setSavingResult(true);
    const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const cells = [];
    fields.forEach((f) => {
      const value = (f.isOutcome ? result : (fieldValues[f.col] || '')).trim();
      if (value) cells.push({ col: f.col, value });
    });
    if (cells.length) writeRow(link, wrapUp.row, cells);
    else if (fields.length === 0) fillRow(link, wrapUp.row, 'outcome', result);
    // shortcut: the PTP row colour needs the sheet's grid, so it is skipped when the call's sheet isn't open; open it to colour by hand.
    if (onFillRow && isOpenSheet(link) && isCompletePtp(fields, (f) => (f.isOutcome ? result : fieldValues[f.col]))) onFillRow(wrapUp.row, PTP_FILL);
    const jobs = [];
    if (lastLogIdRef.current) {
      jobs.push(fetch(`/api/spreadsheets/${link.spreadsheetId}/call-logs/${lastLogIdRef.current}`, {
        method: 'PUT', headers: auth, body: JSON.stringify({ notes }),
      }));
    }
    if (callbackAt) {
      jobs.push(fetch('/api/scheduled-calls', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ spreadsheetId: link.spreadsheetId, sheetId: link.sheetId, rowIndex: wrapUp.row, phone_number: wrapUp.number, call_at: callbackAt.toISOString(), notes: notes || null }),
      }).then((r) => { if (!r.ok) throw new Error('callback'); if (onCallbacksChanged) onCallbacksChanged(); }));
    }
    const failed = (await Promise.allSettled(jobs)).some((j) => j.status === 'rejected' || (j.value && j.value.ok === false));
    setSavingResult(false);
    if (failed) {
      setFlash('The result is saved, but the note or callback could not be saved.');
      setTimeout(() => setFlash(''), 6000);
    }
    const done = wrapUp;
    setWrapUp(null);
    backToSheet();
    setNotes('');
    setFieldValues({});
    if (isOpenSheet(link) && onCallEndedRef.current) onCallEndedRef.current({ row: done.row, direction: 'outbound', talkDuration: done.talk, outcome: result, dialNext });
    if (!dialNext) setTab('queue');
  };

  const inCall = status === 'incoming' || status === 'ringing' || status === 'answered';
  const label = wrapUp ? 'Result needed' : STATUS_LABEL[status];
  const toggleView = (v) => setView(view === v ? 'dial' : v);
  const callLead = getLead && wrapUp ? getLead(wrapUp.row) : (getLead && inCall && Number.isInteger(call.current.row) ? getLead(call.current.row) : null);
  const callRow = wrapUp ? wrapUp.row : call.current.row;
  const isCallback = /call\s*-?\s*back/i.test(result);
  const callbackChoices = (() => {
    const now = new Date();
    const list = [['In 1 hour', new Date(now.getTime() + 3600e3)]];
    if (now < officeHour(17)) list.push(['Today 5:00 PM', officeHour(17)]);
    list.push(['Tomorrow 9:00 AM', officeHour(9, 1)]);
    return list;
  })();
  const dialerTabLabel = wrapUp ? 'Result' : inCall ? 'Call' : 'Dialer';
  const notSetUp = !!callgate && !phoneReady;

  // Minimized: a compact chip docked in the spreadsheet toolbar.
  const chipState = wrapUp ? 'wrapup' : inCall ? status : notSetUp ? 'setup' : 'idle';
  // Minimized: a chip docked in the sheet toolbar, or in the page header elsewhere.
  if (minimized && dockEl && dockEl.current) {
    const chip = (
      <div className={`softphone-minibar chip-${chipState}`}>
        <span className="softphone-minibar-phone"><Phone size={13} /></span>
        <span className="softphone-minibar-label">{notSetUp && !inCall ? 'Set up phone' : 'Softphone'}</span>
        {inCall && remoteParty && <span className="softphone-minibar-number">{remoteParty}</span>}
        {status === 'answered' && <span className="softphone-minibar-timer">{formatDuration(talkDuration)}</span>}
        {!notSetUp && <span className={`softphone-header-status ${wrapUp ? 'wrapup' : status}`}>{label}</span>}
        {inCall && (
          <button className="softphone-minibar-btn hangup" onClick={handleHangup} title="End call" aria-label="End call"><PhoneOff size={13} /></button>
        )}
        <button className="softphone-minibar-btn" onClick={() => setMinimized(false)} title="Expand softphone" aria-label="Expand softphone"><Maximize2 size={13} /></button>
      </div>
    );
    return createPortal(chip, dockEl.current);
  }

  const tabs = [
    ...(callsOn ? [['queue', <><ListOrdered size={13} /> Queue{children && queueCount > 0 && <span className="softphone-tab-count" title={`${queueCount.toLocaleString()} uncalled`}>{queueCount >= 10000 ? `${Math.round(queueCount / 1000)}k` : queueCount.toLocaleString()}</span>}</>],
    ['dialer', <><Phone size={13} /> {dialerTabLabel}</>]] : []),
    ...(smsOn ? [['sms', <><MessageSquare size={13} /> SMS</>]] : []),
    ...(callsOn ? [['history', <><History size={13} /> History</>]] : []),
  ];

  return (
    <div
      ref={panelRef}
      className={`softphone-panel tabbed state-${chipState}${minimized ? ' minimized' : ''}${dragging ? ' dragging' : ''}${docked ? ' docked' : ''}`}
      style={docked ? undefined : { left: position.x, top: position.y, right: 'auto', bottom: 'auto' }}
    >
      {/* Header (drag handle, except when docked) */}
      <div className="softphone-header" onMouseDown={docked ? undefined : onDragStart} style={{ cursor: docked ? 'default' : dragging ? 'grabbing' : 'grab' }}>
        <div className="softphone-title">
          <span className="softphone-title-icon"><Phone size={14} /></span>
          <span className="softphone-title-text">Softphone</span>
          <span className={`softphone-header-status ${wrapUp ? 'wrapup' : status}`}>{label}</span>
          {status === 'answered' && <span className="softphone-header-timer">{formatDuration(talkDuration)}</span>}
        </div>
        <div className="softphone-header-actions">
          {!minimized && (
            <button className={`softphone-icon-btn${view === 'settings' ? ' active' : ''}`} onClick={() => toggleView('settings')} title="Phone settings" aria-label="Phone settings"><Settings size={13} /></button>
          )}
          <button className="softphone-icon-btn" onClick={() => setMinimized(!minimized)} title={minimized ? 'Expand' : 'Minimize'} aria-label={minimized ? 'Expand softphone' : 'Minimize softphone'}>
            {minimized ? <Maximize2 size={13} /> : <Minimize2 size={13} />}
          </button>
        </div>
      </div>

      {!minimized && view === 'settings' && (
        <div className="softphone-view softphone-tabbody">
          <button className="softphone-view-back" onClick={() => setView('dial')}><ChevronLeft size={14} /> Back</button>
          <div className="softphone-setup-switch" role="tablist" aria-label="Setup">
            {[...(callsOn ? [['call', 'Call setup']] : []), ...(smsOn ? [['sms', 'SMS setup']] : [])].map(([key, text]) => (
              <button key={key} type="button" role="tab" aria-selected={setupKind === key} className={setupKind === key ? 'active' : ''} onClick={() => setSetupKind(key)}>{text}</button>
            ))}
          </div>
          {callsOn && setupKind === 'call' && !callgate && <Skeleton kind="form" rows={3} />}
          {callsOn && setupKind === 'call' && callgate && (
            <CallgateSettings config={callgate} token={token} onSaved={(cfg) => { setCallgate(cfg); if (cfg.url && cfg.webhook === 'ok') setView('dial'); }} />
          )}
          {smsOn && setupKind === 'sms' && <SmsPhones token={token} onChanged={() => setSmsVersion((v) => v + 1)} />}
        </div>
      )}

      {!minimized && view === 'dial' && (
        <>
          <div className="softphone-tabs" role="tablist" aria-label="Softphone">
            {tabs.map(([key, content]) => (
              <button
                key={key}
                role="tab"
                aria-selected={key === 'history' && docked ? historyOpen : tab === key}
                className={`softphone-tab${(key === 'history' && docked ? historyOpen : tab === key) ? ' active' : ''}${key === 'dialer' && (wrapUp || inCall) ? ' attention' : ''}`}
                onClick={() => (key === 'history' && docked ? setHistoryOpen((o) => !o) : setTab(key))}
              >
                {content}
              </button>
            ))}
          </div>

          {errorText && <div className="softphone-sms-msg error">{errorText}</div>}
          {flash && <div className="softphone-sms-msg note">{flash}</div>}

          {/* Queue: kept mounted (hidden) so it can move on after a call from any tab. */}
          <div className="softphone-tabbody softphone-queue" hidden={tab !== 'queue' || !callsOn}>
            {children || <p className="softphone-empty">No spreadsheet available.</p>}
          </div>

          {callsOn && tab === 'dialer' && (
            <div className="softphone-tabbody">
              {notSetUp && (
                <div className="softphone-setup-empty">
                  <span className="softphone-setup-empty-icon"><Phone size={22} /></span>
                  <p><strong>Connect your phone to start calling</strong></p>
                  <ol className="softphone-setup-steps">
                    <li>Open the Call Gateway app on your phone</li>
                    <li>Join the office Wi-Fi</li>
                    <li>Enter the address and login shown in the app</li>
                  </ol>
                  <button className="btn btn-primary" onClick={() => setView('settings')}>Set up phone</button>
                </div>
              )}

              {phoneReady && wrapUp && (
                <div className="softphone-wrapup">
                  <div className="softphone-wrapup-who">
                    <strong>{(callLead && callLead.name) || wrapUp.number}</strong>
                    <span><span className="mono">{wrapUp.number}</span> · Row {wrapUp.row + 1} · {wrapUp.talk > 0 ? `talked ${formatDuration(wrapUp.talk)}` : 'not answered'}</span>
                  </div>
                  <div className="softphone-wrapup-head">
                    <strong>{wrapUpFields.length ? 'Finish this call' : 'How did the call go?'}</strong>
                    {(!wrapUpFields.length || (outcomeCol && outcomeCol.required)) && <span className="softphone-required">Result required</span>}
                  </div>
                  {wrapUpFields.length > 0 ? (
                    <div className="softphone-wrapup-fields">
                      {wrapUpFields.map((f) => {
                        const value = f.isOutcome ? result : (fieldValues[f.col] || '');
                        const setValue = (v) => (f.isOutcome ? setResult(v) : setFieldValues((prev) => ({ ...prev, [f.col]: v })));
                        return (
                          <label className="softphone-wrapup-field" key={f.col}>
                            <span>{f.label}{f.required && <span className="softphone-required">Required</span>}</span>
                            {f.options.length > 0 ? (
                              <select value={value} onChange={(e) => { setValue(e.target.value); backToSheet(); }}>
                                <option value="">Choose…</option>
                                {value && !f.options.includes(value) && <option value={value}>{value}</option>}
                                {f.options.map((o) => <option key={o} value={o}>{o}</option>)}
                              </select>
                            ) : /date/i.test(f.header) ? (
                              <input type="date" value={isoDate(value)} onChange={(e) => setValue(sheetDate(e.target.value))} />
                            ) : /amount/i.test(f.header) ? (
                              <input type="number" inputMode="decimal" min="0" step="0.01" value={value} onChange={(e) => setValue(e.target.value)} placeholder="0.00" />
                            ) : (
                              <input value={value} onChange={(e) => setValue(e.target.value)} placeholder="Type…" />
                            )}
                          </label>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="softphone-results">
                      {outcomeOptions.map((o) => (
                        <button key={o} className={`softphone-result${result === o ? ' picked' : ''}`} aria-pressed={result === o} onClick={() => { setResult(o); backToSheet(); }}>{o}</button>
                      ))}
                    </div>
                  )}
                  {isCallback && (
                    <div className="softphone-callback-pick">
                      <span>Callback: when?</span>
                      <div className="softphone-callback-times">
                        {callbackChoices.map(([text, when]) => (
                          <button
                            key={text}
                            className={`softphone-chip${callbackAt && callbackAt.getTime() === when.getTime() ? ' picked' : ''}`}
                            aria-pressed={!!callbackAt && callbackAt.getTime() === when.getTime()}
                            onClick={() => setCallbackAt(when)}
                          >{text}</button>
                        ))}
                        {onPickCallback && (
                          <button className="softphone-chip" onClick={() => onPickCallback({ row: wrapUp.row, phone: wrapUp.number })}>Pick…</button>
                        )}
                      </div>
                    </div>
                  )}
                  <label className="softphone-notes">
                    Note (saved with the call)
                    <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What was agreed?" />
                  </label>
                  <div className="softphone-wrapup-actions">
                    <button className="softphone-call-btn dial wide" onClick={() => saveResult(true)} disabled={resultMissing || savingResult}>
                      <Phone size={16} /><span>Save and call next</span>
                    </button>
                    <button className="btn btn-secondary" onClick={() => saveResult(false)} disabled={resultMissing || savingResult}>Save and pause</button>
                  </div>
                </div>
              )}

              {phoneReady && !wrapUp && (
                <>
                  {inCall ? (
                    <div className={`softphone-call-banner ${status}`}>
                      <div className="softphone-call-banner-top">
                        <span className="softphone-call-timer"><Clock size={12} />{formatDuration(talkDuration)}</span>
                      </div>
                      {callLead && callLead.name && <div className="softphone-call-name">{callLead.name}</div>}
                      <div className="softphone-call-number">{remoteParty || 'Unknown'}</div>
                      {Number.isInteger(callRow) && <div className="softphone-call-row">Row {callRow + 1}</div>}
                      <div className="softphone-call-status-line">
                        <span className={`softphone-status-dot${status === 'ringing' ? ' pulsing' : ''}`} style={{ background: STATUS_COLOR[status] }} />
                        <span className="softphone-call-status-text">
                          {status === 'incoming' ? 'Incoming — answer on your phone' : `${STATUS_LABEL[status]} — talk on your phone`}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="softphone-ready-row">
                      <span className="softphone-status-dot" style={{ background: STATUS_COLOR.idle }} />
                      <span className="softphone-ready-text">Ready to dial</span>
                      {remoteParty && <span className="softphone-last-number"><User size={11} /> {remoteParty}</span>}
                    </div>
                  )}

                  {inCall && (
                    <label className="softphone-notes">
                      Notes while talking
                      <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Saved with the call" />
                    </label>
                  )}

                  <CallSim token={token} socket={socket} />

                  {!inCall && (
                    <div className="softphone-dial-row">
                      <input
                        type="tel"
                        className="softphone-input"
                        aria-label="Number to call"
                        value={phoneNumber}
                        onChange={(e) => setPhoneNumber(e.target.value)}
                        placeholder="09…, 639… or +639…"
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
            </div>
          )}

          {smsOn && tab === 'sms' && (
            <SmsTab key={smsVersion} token={token} socket={socket} spreadsheetId={spreadsheetId} sheetId={sheetId} onSetup={() => { setSetupKind('sms'); setView('settings'); }} />
          )}

          {callsOn && tab === 'history' && !spreadsheetId && (
            <div className="softphone-tabbody softphone-history">
              <p className="softphone-empty">Open a spreadsheet to see its call history.</p>
            </div>
          )}
          {/* The drawer is part of the softphone: it hangs off its left edge. */}
          {historyDocked && (
            <aside className="softphone-history-dock" aria-label="Call history">
              <CallHistory
                spreadsheetId={spreadsheetId}
                sheetId={sheetId}
                rowIndex={selectedRow}
                token={token}
                refreshKey={logsVersion}
                onClose={() => setHistoryOpen(false)}
                onCallback={(number) => {
                  setTab('dialer');
                  setPhoneNumber(number);
                }}
              />
            </aside>
          )}
          {callsOn && tab === 'history' && spreadsheetId && !docked && (
            <div className="softphone-tabbody softphone-history">
              <CallHistory
                spreadsheetId={spreadsheetId}
                sheetId={sheetId}
                rowIndex={selectedRow}
                token={token}
                refreshKey={logsVersion}
                onClose={() => setTab('queue')}
                onCallback={(number) => {
                  setTab('dialer');
                  setPhoneNumber(number);
                }}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}
