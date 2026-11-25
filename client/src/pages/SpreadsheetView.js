import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useAuth } from '../AuthContext';
import {
  ArrowLeft, Check, Download, MessageSquare, History, Loader2, AlertTriangle, MessageCircle,
  ListOrdered, CalendarClock, Search,
} from 'lucide-react';
import Softphone from '../components/Softphone';
import SheetTabs from '../components/sheet/SheetTabs';
import SheetGrid from '../components/sheet/SheetGrid';
import CommentsModal from '../components/sheet/CommentsModal';
import ActivityModal from '../components/sheet/ActivityModal';
import LeadQueue from '../components/sheet/LeadQueue';
import FindBar from '../components/sheet/FindBar';
import CallbacksPanel from '../components/sheet/CallbacksPanel';
import { connectSocket } from '../lib/socket';
import { cellRef, clockTime, shortDate } from '../lib/format';
import { downloadSheetAsExcel } from '../lib/excelExport';

// Default grid size for new/empty sheets. FortuneSheet is a canvas grid, so a
// large sheet stays responsive; 10,000 rows is its practical editing limit.
const MIN_ROWS = 100;
const MIN_COLS = 26;
const MAX_ROWS = 10000;
const MAX_COLS = 200;

const HIGHLIGHT_FALLBACK = '#d1fae5';

export default function SpreadsheetView() {
  const { id } = useParams();
  const spreadsheetId = parseInt(id, 10);
  const { user, token } = useAuth();
  const navigate = useNavigate();
  const gridRef = useRef(null);
  const toolbarDockRef = useRef(null); // where the minimized softphone docks

  const [socket, setSocket] = useState(null);
  const [spreadsheet, setSpreadsheet] = useState(null);
  const [access, setAccess] = useState(null);
  const [sheets, setSheets] = useState([]);
  const [activeSheetId, setActiveSheetId] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [onlineUsers, setOnlineUsers] = useState([]);
  const [comments, setComments] = useState([]);
  const [commentCell, setCommentCell] = useState(null); // { row, col }
  const [modal, setModal] = useState(null); // 'comments' | 'activity'
  const [error, setError] = useState('');
  const [saveStatus, setSaveStatus] = useState('saved'); // 'saving' | 'saved' | 'error'
  const [selection, setSelection] = useState({ row: 1, col: 0 });
  const [dropdownSource, setDropdownSource] = useState({}); // header (lowercase) -> options
  const [callColumns, setCallColumns] = useState({});
  const [selectedRowForCall, setSelectedRowForCall] = useState(null);
  const [pendingDial, setPendingDial] = useState(null);
  const [callLogRows, setCallLogRows] = useState(new Set());
  const [sheetModel, setSheetModel] = useState(null);
  const [sheetLoading, setSheetLoading] = useState(true);
  const [gridRows, setGridRows] = useState([]);
  const [leads, setLeads] = useState([]);
  const [gridVersion, setGridVersion] = useState(0);
  const [queueOpen, setQueueOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [lastCallEnded, setLastCallEnded] = useState(null);
  const [dialRequest, setDialRequest] = useState(null);
  const [callbacks, setCallbacks] = useState([]);
  const [callbacksOpen, setCallbacksOpen] = useState(false);
  const [callbackSeed, setCallbackSeed] = useState(null);
  const [toast, setToast] = useState('');

  const headerByColRef = useRef({}); // col -> lowercase header text of row 0
  const activeSheetIdRef = useRef(null);
  activeSheetIdRef.current = activeSheetId;
  const pendingSaves = useRef(0);
  const timers = useRef({});

  const headers = useMemo(() => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }), [token]);
  // Writes carry our socket id so the server doesn't echo our own change back.
  const writeHeaders = () => (socket && socket.id ? { ...headers, 'X-Socket-Id': socket.id } : headers);
  const sheetUrl = `/api/spreadsheets/${spreadsheetId}/sheets/${activeSheetId}`;

  // Everyone who can open a sheet edits cells (agents: not the header row; the
  // server enforces it). Admins and owners also manage structure and tabs.
  const canEdit = !!access;
  const canManage = access === 'admin' || access === 'owner';
  const isAgent = access === 'agent';

  const flash = (key, setter, msg, ms) => {
    setter(msg);
    clearTimeout(timers.current[key]);
    timers.current[key] = setTimeout(() => setter(''), ms);
  };
  const showError = (msg) => flash('error', setError, msg, 3500);

  const commentsByCell = useMemo(() => {
    const map = {};
    comments.forEach((c) => {
      const key = `${c.row_index}:${c.col_index}`;
      (map[key] = map[key] || []).push(c);
    });
    return map;
  }, [comments]);

  // ---- Initial loads ----

  useEffect(() => {
    fetch(`/api/spreadsheets/${spreadsheetId}`, { headers })
      .then((res) => {
        if (!res.ok) throw new Error('Access denied');
        return res.json();
      })
      .then(setSpreadsheet)
      .catch(() => navigate('/'));
    // Access over REST so editing works even if the websocket is blocked.
    fetch(`/api/spreadsheets/${spreadsheetId}/my-access`, { headers })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => data && data.access && setAccess(data.access))
      .catch(() => {});
  }, [spreadsheetId, headers, navigate]);

  const loadSheets = useCallback(() => {
    fetch(`/api/spreadsheets/${spreadsheetId}/sheets`, { headers })
      .then((res) => res.json())
      .then((data) => {
        const list = Array.isArray(data) ? data : [];
        setSheets(list);
        setActiveSheetId((prev) => (prev && list.some((s) => s.id === prev) ? prev : (list[0] ? list[0].id : null)));
      })
      .catch(() => setSheets([]));
  }, [spreadsheetId, headers]);

  useEffect(() => { loadSheets(); }, [loadSheets]);

  // This spreadsheet's options: its campaign's lists, plus universal ones for other columns.
  useEffect(() => {
    fetch(`/api/spreadsheets/${spreadsheetId}/dropdowns`, { headers })
      .then((res) => res.json())
      .then((data) => {
        const map = {};
        (Array.isArray(data) ? data : []).forEach((d) => {
          map[String(d.column_header || '').trim().toLowerCase()] = d.options || [];
        });
        setDropdownSource(map);
      })
      .catch(() => {});
  }, [headers, spreadsheetId]);

  useEffect(() => {
    fetch('/api/settings/call-columns', { headers })
      .then((res) => res.json())
      .then((data) => setCallColumns(data && typeof data === 'object' ? data : {}))
      .catch(() => {});
  }, [headers]);

  // Everything the active sheet needs, fetched in parallel, then handed to
  // FortuneSheet as one sheet object.
  useEffect(() => {
    if (!activeSheetId) return undefined;
    let cancelled = false;
    setSheetLoading(true);
    const base = `/api/spreadsheets/${spreadsheetId}/sheets/${activeSheetId}`;
    const get = (url) => fetch(url, { headers }).then((r) => r.json());

    (async () => {
      const [cellData, stylesData, commentsData, layoutData] = await Promise.all([
        get(`${base}/cells`),
        get(`${base}/styles`),
        get(`/api/spreadsheets/${spreadsheetId}/comments?sheet_id=${activeSheetId}`),
        get(`${base}/layout`),
      ]).catch(() => [null, null, null, null]);
      if (cancelled) return;
      const cells = cellData && cellData.cells;
      if (!Array.isArray(cells)) {
        showError('Failed to load this sheet.');
        setSheetLoading(false);
        return;
      }

      const styleMap = {};
      (Array.isArray(stylesData) ? stylesData : []).forEach((s) => {
        styleMap[`${s.row_index}:${s.col_index}`] = s;
      });

      headerByColRef.current = {};
      let maxRow = -1;
      let maxCol = -1;
      const celldata = cells.map((c) => {
        if (c.row_index === 0) headerByColRef.current[c.col_index] = String(c.value || '').trim().toLowerCase();
        if (c.row_index > maxRow) maxRow = c.row_index;
        if (c.col_index > maxCol) maxCol = c.col_index;
        const value = c.value ?? '';
        const cell = { v: value, m: value };
        if (c.formula) cell.f = c.formula;
        const style = styleMap[`${c.row_index}:${c.col_index}`];
        if (style) {
          if (style.bold) cell.bl = 1;
          if (style.italic) cell.it = 1;
          if (style.color) cell.fc = style.color;
          if (style.highlighted) cell.bg = style.highlight_color || HIGHLIGHT_FALLBACK;
          else if (style.background) cell.bg = style.background;
        }
        return { r: c.row_index, c: c.col_index, v: cell };
      });

      if (maxRow + 1 > MAX_ROWS) showError(`This sheet has ${maxRow + 1} rows; only the first ${MAX_ROWS} are shown.`);
      const rows = Math.min(Math.max(MIN_ROWS, maxRow + 1), MAX_ROWS);
      const cols = Math.min(Math.max(MIN_COLS, maxCol + 1), MAX_COLS);

      // Admin-configured dropdowns become strict lists on those columns.
      const dataVerification = {};
      const dropdownLimit = Math.min(rows, 5000);
      Object.entries(headerByColRef.current).forEach(([col, header]) => {
        const options = dropdownSource[header];
        if (!options || options.length === 0) return;
        for (let r = 0; r < dropdownLimit; r += 1) {
          dataVerification[`${r}_${Number(col)}`] = { type: 'dropdown', value1: options.join(','), checked: false };
        }
      });

      const config = {};
      const colWidths = (layoutData && layoutData.colWidths) || {};
      const rowHeights = (layoutData && layoutData.rowHeights) || {};
      if (Object.keys(colWidths).length) config.columnlen = colWidths;
      if (Object.keys(rowHeights).length) config.rowlen = rowHeights;

      const activeSheet = sheets.find((s) => s.id === activeSheetId);
      setSheetModel({
        name: (activeSheet && activeSheet.name) || 'Sheet1',
        id: String(activeSheetId),
        celldata,
        row: rows,
        column: cols,
        config,
        dataVerification,
        frozen: { type: 'rangeRow', range: { row_focus: 0, column_focus: 0 } },
      });
      setComments(Array.isArray(commentsData) ? commentsData : []);
      setSheetLoading(false);

      // Phone badges on rows with call history (non-blocking).
      get(`/api/spreadsheets/${spreadsheetId}/call-log-rows?sheet_id=${activeSheetId}`)
        .then((list) => !cancelled && setCallLogRows(new Set(Array.isArray(list) ? list : [])))
        .catch(() => {});
    })();

    return () => { cancelled = true; };
  }, [activeSheetId, spreadsheetId, headers, reloadKey, dropdownSource, sheets]);

  // ---- Live updates ----

  useEffect(() => {
    const s = connectSocket(token);
    setSocket(s);

    s.on('connect', () => {
      if (activeSheetIdRef.current) s.emit('join-spreadsheet', { spreadsheetId, sheetId: activeSheetIdRef.current });
    });
    s.on('access-granted', (data) => setAccess(data.access));
    s.on('users-update', setOnlineUsers);
    s.on('cells-batch-changed', (data) => {
      if (!Array.isArray(data.cells)) return;
      if (gridRef.current) gridRef.current.applyRemoteCells(data.cells);
      setTimeout(() => setGridVersion((v) => v + 1), 350);
    });
    s.on('styles-changed', (data) => {
      if (gridRef.current) gridRef.current.applyRemoteStyles(data.styles);
    });
    s.on('comment-added', (data) => {
      if (data.sheetId === activeSheetIdRef.current) setComments((prev) => [...prev, data.comment]);
    });
    s.on('comment-deleted', (data) => {
      if (data.sheetId === activeSheetIdRef.current) setComments((prev) => prev.filter((c) => c.id !== data.commentId));
    });
    // Rows or columns were inserted/deleted: reload.
    s.on('sheet-reload', (data) => {
      setReloadKey((k) => k + 1);
      if (data && data.updatedBy) showError(`${data.updatedBy} inserted or deleted rows/columns — sheet reloaded.`);
    });
    s.on('sheets-changed', loadSheets);
    s.on('error', (data) => showError(data.message));

    return () => s.disconnect();
  }, [spreadsheetId, token, loadSheets]);

  // (Re)join the room when switching sheets or after a reload.
  useEffect(() => {
    if (socket && socket.connected && activeSheetId) {
      socket.emit('join-spreadsheet', { spreadsheetId, sheetId: activeSheetId });
    }
  }, [socket, activeSheetId, spreadsheetId, reloadKey]);

  // ---- Saving ----

  // Runs a write request, tracking the "Saving… / Saved" indicator.
  const save = useCallback(async (url, method, body, failMsg) => {
    pendingSaves.current += 1;
    setSaveStatus('saving');
    try {
      const res = await fetch(url, { method, headers: writeHeaders(), body: JSON.stringify(body) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || failMsg);
      pendingSaves.current -= 1;
      if (pendingSaves.current === 0) setSaveStatus('saved');
      return true;
    } catch (err) {
      pendingSaves.current -= 1;
      setSaveStatus('error');
      showError(err.message || failMsg);
      return false;
    }
  }, [headers, socket]);

  const onSaveCells = useCallback((cells) => {
    save(`${sheetUrl}/cells`, 'PUT', { cells }, 'Failed to save your edit.')
      .then(() => setGridVersion((v) => v + 1));
  }, [save, sheetUrl]);

  const onSaveStyles = useCallback((styles) => {
    save(`${sheetUrl}/styles`, 'PUT', { styles }, 'Failed to save formatting.');
  }, [save, sheetUrl]);

  // Insert/delete rows or columns made in the grid. The server shifts cells,
  // formatting, comments and call history, then everyone reloads.
  const onStructureChange = useCallback(async (axis, index, count) => {
    if (!canManage) return;
    const ok = await save(`${sheetUrl}/structure`, 'POST', { axis, index, count }, 'Failed to update rows/columns.');
    setReloadKey((k) => k + 1);
    if (ok) setSaveStatus('saved');
  }, [canManage, save, sheetUrl]);

  // Softphone writes times/outcomes into the grid; saved like any edit.
  const onSaveTimeToCell = useCallback((row, col, value) => {
    if (canEdit && gridRef.current && row !== null && row !== undefined) {
      gridRef.current.setCellValue(row, col, value);
    }
  }, [canEdit]);

  const onSelection = useCallback((row, col) => {
    // FortuneSheet can report the same selection on every redraw; keep the
    // state identity stable so a selection event can't re-render in a loop.
    setSelection((prev) => (prev.row === row && prev.col === col ? prev : { row, col }));
    if (row > 0) setSelectedRowForCall((prev) => (prev === row ? prev : row));
  }, []);

  // ---- Lead queue, find & callbacks ----

  // Build the queue from the current grid snapshot. Rebuilt after local saves,
  // remote edits and sheet switches so results/phone numbers stay fresh.
  useEffect(() => {
    if (sheetLoading || !sheetModel || !gridRef.current) return;
    const rows = gridRef.current.exportRows();
    setGridRows(rows);
    const byHeader = headerByColRef.current || {};
    const colsFor = (field, fallback = []) => Object.entries(byHeader)
      .filter(([, header]) => (callColumns[field] || fallback).some((f) => header.includes(f)))
      .map(([col]) => Number(col));
    const phoneCols = colsFor('phone', ['phone', 'mobile', 'cell', 'number']);
    const outcomeCols = colsFor('outcome', ['call result', 'call status', 'outcome']);
    const nameCols = Object.entries(byHeader)
      .filter(([, header]) => ['name', 'lead', 'customer', 'contact'].some((f) => header.includes(f)))
      .map(([col]) => Number(col));
    // Columns that say who the row belongs to, so the queue can show only mine.
    const assigneeCols = Object.entries(byHeader)
      .filter(([, header]) => ['agent', 'assigned', 'assignee', 'owner', 'rep'].some((f) => header.includes(f)))
      .map(([col]) => Number(col));
    const myNames = [user && user.full_name, user && user.username]
      .map((n) => String(n || '').trim().toLowerCase())
      .filter(Boolean);

    const list = [];
    for (let r = 1; r < rows.length; r += 1) {
      const values = rows[r] || [];
      if (!values.some((v) => String(v ?? '').trim())) continue;
      const pick = (cols) => {
        for (const c of cols) {
          const v = String(values[c] ?? '').trim();
          if (v) return v;
        }
        return '';
      };
      const owner = pick(assigneeCols).toLowerCase();
      list.push({
        row: r,
        phone: pick(phoneCols),
        name: pick(nameCols) || String(values[0] ?? '').trim(),
        outcome: pick(outcomeCols),
        // Row is assigned to the signed-in agent (full name or username).
        mine: !!owner && myNames.some((n) => owner.includes(n)),
      });
    }
    setLeads(list);
  }, [gridVersion, sheetLoading, sheetModel, callColumns, activeSheetId, user]);

  const loadCallbacks = useCallback(() => {
    if (!activeSheetId) return;
    const q = new URLSearchParams({ spreadsheetId: String(spreadsheetId), sheetId: String(activeSheetId) });
    fetch(`/api/scheduled-calls?${q}`, { headers })
      .then((res) => (res.ok ? res.json() : []))
      .then((data) => setCallbacks(Array.isArray(data) ? data : []))
      .catch(() => {});
  }, [activeSheetId, spreadsheetId, headers]);

  useEffect(() => {
    loadCallbacks();
    const id = setInterval(loadCallbacks, 60000);
    return () => clearInterval(id);
  }, [loadCallbacks]);

  const outcomeForRow = useCallback((row) => {
    if (!gridRef.current || row === null || row === undefined) return '';
    for (const [col, header] of Object.entries(headerByColRef.current || {})) {
      if ((callColumns.outcome || []).some((f) => header.includes(f))) {
        const val = gridRef.current.getCellValue(row, Number(col));
        if (String(val ?? '').trim()) return String(val);
      }
    }
    return '';
  }, [callColumns]);

  const selectLead = useCallback((row, phone) => {
    setSelectedRowForCall(row);
    if (gridRef.current) gridRef.current.selectCell(row, 0);
    if (phone) setPendingDial({ number: phone, at: Date.now() });
  }, []);

  const dialLead = useCallback((lead) => {
    if (!lead || !lead.phone) {
      showError('This lead has no phone number. Check the configured phone column.');
      return;
    }
    setSelectedRowForCall(lead.row);
    if (gridRef.current) gridRef.current.selectCell(lead.row, 0);
    setDialRequest({ number: lead.phone, row: lead.row, at: Date.now() });
  }, []);

  // Ctrl+; / Ctrl+Shift+; stamp into the selected cell.
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'f') {
        e.preventDefault();
        setFindOpen(true);
      }
      if (e.key === 'Escape') setFindOpen(false);

      // Ctrl+; stamps a short date; Ctrl+Shift+; stamps the current time, and
      // only in the columns chosen under Admin → Call Settings. Shift turns
      // the key into ':', so match the physical key as well.
      const isSemicolon = e.code === 'Semicolon' || e.key === ';' || e.key === ':';
      if (!isSemicolon || !(e.ctrlKey || e.metaKey) || !canEdit || !gridRef.current) return;
      const active = document.activeElement;
      const typing = active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable);
      if (typing) return; // let the cell editor handle its own keys

      const at = gridRef.current.getSelection() || selection;
      if (!at || !Number.isInteger(at.row) || at.row < 1 || !Number.isInteger(at.col)) return;
      e.preventDefault();

      if (e.shiftKey) {
        const header = (headerByColRef.current || {})[at.col] || '';
        const isTimeColumn = ((callColumns || {}).timeShortcut || []).some((f) => header.includes(f));
        if (!isTimeColumn) {
          showError('Ctrl+Shift+; only fills the time columns set in Admin → Call Settings.');
          return;
        }
        gridRef.current.setCellValue(at.row, at.col, clockTime());
      } else {
        gridRef.current.setCellValue(at.row, at.col, shortDate());
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canEdit, selection, callColumns]);

  // ---- Comments ----

  const openCommentOnCell = (row, col) => {
    setCommentCell({ row, col });
    setModal('comments');
  };

  const addComment = async (text) => {
    const res = await fetch(`/api/spreadsheets/${spreadsheetId}/comments`, {
      method: 'POST',
      headers: writeHeaders(),
      body: JSON.stringify({ sheet_id: activeSheetId, row_index: commentCell.row, col_index: commentCell.col, comment: text }),
    });
    const data = await res.json();
    if (!res.ok) {
      showError(data.error || 'Failed to add comment.');
      return false;
    }
    setComments((prev) => [...prev, data]);
    setCommentCell(null);
    return true;
  };

  const deleteComment = async (comment) => {
    if (!window.confirm('Delete this comment?')) return;
    const res = await fetch(`/api/spreadsheets/${spreadsheetId}/comments/${comment.id}`, { method: 'DELETE', headers: writeHeaders() });
    if (res.ok) setComments((prev) => prev.filter((c) => c.id !== comment.id));
    else showError((await res.json()).error || 'Failed to delete comment.');
  };

  // ---- Softphone helpers ----

  // Phone number from a row's first phone-like column.
  const phoneForRow = (row) => {
    if (row === null || row === undefined || !gridRef.current) return '';
    for (const [col, header] of Object.entries(headerByColRef.current)) {
      if ((callColumns.phone || []).some((h) => header.includes(h))) {
        const val = gridRef.current.getCellValue(row, Number(col));
        if (val) return String(val);
      }
    }
    return '';
  };

  const download = () => {
    if (!gridRef.current) return;
    const activeSheet = sheets.find((s) => s.id === activeSheetId);
    downloadSheetAsExcel(gridRef.current.exportRows(), activeSheet && activeSheet.name, spreadsheet.name);
  };

  if (!spreadsheet) return <div className="loading">Loading spreadsheet...</div>;

  const activeSheet = sheets.find((s) => s.id === activeSheetId);
  const closeModal = () => setModal(null);
  const dueCallbacks = callbacks.filter((c) => c.status === 'scheduled' && new Date(c.call_at).getTime() <= Date.now()).length;
  const uncalledLeads = leads.filter((l) => !String(l.outcome || '').trim()).length;

  return (
    <div className="spreadsheet-view">
      <div className="spreadsheet-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <button className="back-btn" onClick={() => navigate('/')}>
            <ArrowLeft size={16} /> Back
          </button>
          <strong>{spreadsheet.name}</strong>
          <span style={{ fontSize: 12, color: saveStatus === 'saved' ? 'var(--text-muted)' : saveStatus === 'error' ? 'var(--danger)' : 'var(--warning)', transition: 'color 0.3s', display: 'flex', alignItems: 'center', gap: 4 }}>
            {saveStatus === 'saving' && <><Loader2 size={13} className="spin" /> Saving…</>}
            {saveStatus === 'saved' && <><Check size={13} /> Saved</>}
            {saveStatus === 'error' && <><AlertTriangle size={13} /> Not saved</>}
          </span>
          {access && <span className={`role-badge role-${access}`}>{access}</span>}
          {spreadsheet.campaign_name && <span className="campaign-badge" style={{ marginBottom: 0 }}>{spreadsheet.campaign_name}</span>}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button className={`btn btn-sm ${queueOpen ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setQueueOpen((v) => !v)} title="Calling queue with the next uncalled lead">
            <ListOrdered size={14} /> Queue {uncalledLeads > 0 && <span className="toolbar-badge">{uncalledLeads}</span>}
          </button>
          <button className="btn btn-sm btn-secondary" onClick={() => setCallbacksOpen(true)} title="Scheduled callbacks">
            <CalendarClock size={14} /> Callbacks {dueCallbacks > 0 && <span className="toolbar-badge due">{dueCallbacks}</span>}
          </button>
          <button className="btn btn-sm btn-secondary" onClick={download} title="Download this sheet as Excel (.xlsx)">
            <Download size={14} /> Download
          </button>
          <span ref={toolbarDockRef} className="softphone-dock" />
          <div className="online-users">
            <span className="online-dot" />
            <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>{onlineUsers.length} online</span>
            {onlineUsers.slice(0, 12).map((u) => (
              <div key={u.id} className="user-avatar" title={u.username}>
                {u.username[0].toUpperCase()}
                <div className="tooltip">{u.username} ({u.access || u.role})</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="spreadsheet-formatbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="grid-selection-badge">{cellRef(selection.row || 0, selection.col || 0)}</span>
          <button
            className="btn btn-sm btn-secondary"
            onClick={() => openCommentOnCell(selection.row || 0, selection.col || 0)}
            title="Comment on the selected cell"
            disabled={!canEdit}
          >
            <MessageCircle size={14} /> Comment
          </button>
          <button className={`btn btn-sm ${findOpen ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setFindOpen((v) => !v)} title="Find in sheet (Ctrl+F)">
            <Search size={14} /> Find
          </button>
          <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
            {canEdit ? 'Ctrl+F to find, or use the grid toolbar to format.' : 'Read-only'}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button className="btn btn-sm btn-secondary" onClick={() => { setCommentCell(null); setModal('comments'); }} title="Comments">
            <MessageSquare size={14} /> {comments.length}
          </button>
          <button className="btn btn-sm btn-secondary" onClick={() => setModal('activity')} title="Activity log">
            <History size={14} /> Activity
          </button>
        </div>
      </div>

      {error && <div className="access-banner readonly">{error}</div>}
      {toast && <div className="spreadsheet-toast">{toast}</div>}
      <Softphone
        socket={socket}
        spreadsheetId={spreadsheetId}
        sheetId={activeSheetId}
        selectedRow={selectedRowForCall}
        phoneNumber={phoneForRow(selectedRowForCall)}
        prefillNumber={pendingDial && pendingDial.number}
        dialRequest={dialRequest}
        dockEl={toolbarDockRef}
        headerByColRef={headerByColRef}
        callColumns={callColumns}
        onSaveTimeToCell={onSaveTimeToCell}
        onCallEnded={(info) => setLastCallEnded({ ...info, at: Date.now() })}
        token={token}
      />

      {queueOpen && (
        <LeadQueue
          open={queueOpen}
          onClose={() => setQueueOpen(false)}
          leads={leads}
          selectedRow={selectedRowForCall}
          onSelect={selectLead}
          onDial={dialLead}
          getOutcome={outcomeForRow}
          lastCallEnded={lastCallEnded}
          onToast={(msg) => flash('toast', setToast, msg, 5000)}
          callbacks={callbacks}
          onScheduleCallback={(lead) => {
            setCallbackSeed({ phone: lead ? lead.phone : phoneForRow(selectedRowForCall), row: lead ? lead.row : selectedRowForCall });
            setCallbacksOpen(true);
          }}
        />
      )}

      {findOpen && (
        <FindBar
          rows={gridRows}
          onJump={(row, col) => { if (gridRef.current) gridRef.current.selectCell(row, col); }}
          onClose={() => setFindOpen(false)}
        />
      )}

      {callbacksOpen && (
        <CallbacksPanel
          spreadsheetId={spreadsheetId}
          sheetId={activeSheetId}
          headers={headers}
          seed={callbackSeed}
          onClose={() => { setCallbacksOpen(false); setCallbackSeed(null); }}
          onDial={(item) => {
            setCallbacksOpen(false);
            setCallbackSeed(null);
            if (item.row !== null && item.row !== undefined) setSelectedRowForCall(item.row);
            setDialRequest({ number: item.number, row: item.row, at: Date.now() });
          }}
          onChanged={loadCallbacks}
        />
      )}

      <div className="spreadsheet-container">
        {sheetLoading || !sheetModel ? (
          <div className="grid-loading"><Loader2 size={18} className="spin" /> Loading sheet…</div>
        ) : (
          <SheetGrid
            key={`${activeSheetId}-${reloadKey}`}
            ref={gridRef}
            sheet={sheetModel}
            sheetId={activeSheetId}
            canEdit={canEdit}
            isAgent={isAgent}
            callLogRows={callLogRows}
            commentsByCell={commentsByCell}
            onSaveCells={onSaveCells}
            onSaveStyles={onSaveStyles}
            onSelect={onSelection}
            onStructureChange={onStructureChange}
          />
        )}
      </div>

      <SheetTabs
        spreadsheetId={spreadsheetId}
        headers={headers}
        sheets={sheets}
        setSheets={setSheets}
        activeSheetId={activeSheetId}
        setActiveSheetId={setActiveSheetId}
        canEdit={canManage}
        showError={showError}
      />

      {modal === 'activity' && <ActivityModal spreadsheetId={spreadsheetId} headers={headers} onClose={closeModal} />}
      {modal === 'comments' && (
        <CommentsModal
          comments={comments}
          cell={commentCell}
          canComment={canEdit}
          user={user}
          onAdd={addComment}
          onDelete={deleteComment}
          onJump={(c) => {
            if (gridRef.current) gridRef.current.selectCell(c.row_index, c.col_index);
            closeModal();
          }}
          onClose={() => { closeModal(); setCommentCell(null); }}
        />
      )}
    </div>
  );
}
