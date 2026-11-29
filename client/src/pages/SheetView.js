import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import DataEditor, { GridCellKind, CompactSelection } from '@glideapps/glide-data-grid';
import '@glideapps/glide-data-grid/dist/index.css';
import { ArrowLeft, CalendarClock, Search, Download, MessageSquare, Clock, History } from 'lucide-react';
import { useAuth } from '../AuthContext';
import { connectSocket } from '../lib/socket';
import { colLabel, cellRef, clockTime, shortDate, phoneKey } from '../lib/format';
import { useSheetSoftphone } from '../components/SoftphoneHost';
import LeadQueue from '../components/sheet/LeadQueue';
import CallbacksPanel from '../components/sheet/CallbacksPanel';
import ServerFindBar from '../components/sheet/ServerFindBar';
import { startServerJob } from '../lib/backgroundTasks';
import FormatToolbar from '../components/sheet/FormatToolbar';
import GridContextMenu from '../components/sheet/GridContextMenu';
import SheetTabs from '../components/sheet/SheetTabs';
import CommentsModal from '../components/sheet/CommentsModal';
import CellHistoryModal from '../components/sheet/CellHistoryModal';
import VersionHistoryModal from '../components/sheet/VersionHistoryModal';
import ActivityModal from '../components/sheet/ActivityModal';
import { useConfirm } from '../components/ConfirmDialog';
import { cellLook, displayValue, applyPatch, applyRemote, HIGHLIGHT_FALLBACK } from '../lib/sheetStyles';
import { jumpEdge } from '../lib/gridJump';

// Google-Sheets-style grid for very big tabs (docs/REFACTOR-BIG-SHEETS.md).
// Only the rows near the scroll position are in the browser: rows are fetched
// in PAGE-row pages as they come into view and pages far away are dropped, so
// a 100k-row tab costs the same memory as a small one and never freezes the
// page (the softphone keeps working). Glide Data Grid draws only the visible
// cells on a canvas. Whole-sheet data (the calling queue) comes from the server.
// shortcut: phase 1 of the plan; formatting, find, download, structure edits
// and comments are later phases (see the doc's feature table).
// Small pages (1,000 rows ≈ 60k cells on a wide tab) so the rows you scroll to show fast;
// 10,000-row pages took seconds each to download and unpack.
const PAGE = 1000;
const MIN_ROWS = 1000;
const MIN_COLS = 26;
const ROW_BUFFER = 10; // a few empty rows below the data to type into (100 made the bottom look empty)
const ADD_ROWS = 1000; // the "Add 1,000 more rows" button at the bottom
const ROW_HEIGHT = 19; // the app's 90% scale (was 21)
const PLAIN_NUMBER = /^-?(?:0|[1-9][0-9]{0,14})(?:[.][0-9]+)?$/;
// Column names are compared without regard to capitals or spacing.
const DEFAULT_OUTCOMES = ['Completed', 'Callback', 'No Answer', 'Busy', 'Wrong Number', 'Refused'];
const headerKey = (v) => String(v ?? '').replace(/[\s ]+/g, ' ').trim().toLowerCase();
const EMPTY_SELECTION = { columns: CompactSelection.empty(), rows: CompactSelection.empty() };
const CALLED_ROW_THEME = { bgCell: '#e6f4ea' }; // phone cells of rows with call history
const MAX_FORMAT_CELLS = 20000; // one formatting change at most (a whole column of a big tab is more)
const MAX_PASTE_CELLS = 20000; // one paste at most (one save request)
const MAX_EDIT_CELLS = 100000; // one Delete at most (one save request, one undo step)
const UNDO_LIMIT = 50; // your own last edits, this tab only

const theme = {
  accentColor: '#1a73e8',
  accentLight: 'rgba(26, 115, 232, 0.12)',
  borderColor: '#e2e3e3',
  horizontalBorderColor: '#e2e3e3',
  bgHeader: '#f8f9fa',
  bgHeaderHasFocus: '#d3e3fd',
  bgHeaderHovered: '#eef0f2',
  textHeader: '#444746',
  textHeaderSelected: '#0b57d0',
  fontFamily: 'Arial, Roboto, sans-serif',
  baseFontStyle: '12px',
  headerFontStyle: '12px',
  cellHorizontalPadding: 6,
};

export default function SheetView() {
  const { id } = useParams();
  const spreadsheetId = parseInt(id, 10);
  const navigate = useNavigate();
  const { user, token } = useAuth();
  const confirm = useConfirm();
  const headers = useMemo(() => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }), [token]);

  const [spreadsheet, setSpreadsheet] = useState(null);
  const [access, setAccess] = useState(null);
  const [sheets, setSheets] = useState([]);
  const [sheetId, setSheetId] = useState(null);
  const [size, setSize] = useState(null); // { rows, cols }
  // Glide needs the selection held here once onGridSelectionChange is passed.
  const [gridSelection, setGridSelection] = useState(EMPTY_SELECTION);
  // Copied cells get a dashed outline (like Excel) until Esc or the next edit.
  const [copiedRegions, setCopiedRegions] = useState(undefined);
  const selectionRef = useRef(gridSelection);
  selectionRef.current = gridSelection;
  const selected = gridSelection.current ? { col: gridSelection.current.cell[0], row: gridSelection.current.cell[1] } : { row: 0, col: 0 };
  const [status, setStatus] = useState('');
  const [socket, setSocket] = useState(null);
  const [callColumns, setCallColumns] = useState({});
  const [leads, setLeads] = useState([]);
  const [callLogRows, setCallLogRows] = useState(new Set());
  const [selectedRowForCall, setSelectedRowForCall] = useState(null);
  const [pendingDial, setPendingDial] = useState(null);
  const [dialRequest, setDialRequest] = useState(null);
  const [lastCallEnded, setLastCallEnded] = useState(null);
  const [callbacks, setCallbacks] = useState([]);
  const [callbacksOpen, setCallbacksOpen] = useState(false);
  const [callbackSeed, setCallbackSeed] = useState(null);
  const [widths, setWidths] = useState({});
  const [findOpen, setFindOpen] = useState(false);
  const [menu, setMenu] = useState(null); // { x, y, row, col } for the right-click menu
  const [modal, setModal] = useState(null); // 'comments' | 'cellHistory' | 'versions' | 'activity'
  const [modalCell, setModalCell] = useState(null); // { row, col } for comments / cell history
  const [comments, setComments] = useState([]);
  const [dropdowns, setDropdowns] = useState({}); // column header (headerKey) -> options
  const [picker, setPicker] = useState(null); // { x, y, row, col, options } open dropdown list
  const [onlineUsers, setOnlineUsers] = useState([]);
  const [, setPagesVersion] = useState(0); // re-render (formula bar, softphone number) when rows arrive

  const gridRef = useRef(null);
  const gridBoxRef = useRef(null);
  const toolbarDockRef = useRef(null); // where the minimized softphone docks
  // pageIndex -> array of row arrays (row arrays hold strings; holes are empty cells).
  const pagesRef = useRef(new Map());
  // pageIndex -> Map('row:col' -> style), loaded and dropped with its page.
  const stylesRef = useRef(new Map());
  const colStylesRef = useRef(new Map()); // col -> whole-column format (rows below the header)
  // Merged cells from an Excel import: 'row:col' -> { r, c, rs, cs } for every cell they cover.
  const [merges, setMerges] = useState(() => new Map());
  const layoutRef = useRef({ colWidths: {}, rowHeights: {} });
  const saveWidthsTimer = useRef(null);
  const undoRef = useRef([]); // [{ cells: [{ row, col, before, after }] }]
  const redoRef = useRef([]);
  const loadingRef = useRef(new Map()); // page -> AbortController of its request
  const visibleRef = useRef({ x: 0, y: 0, width: 0, height: 0 });
  const baseRef = useRef(null);
  const sizeRef = useRef(null);
  sizeRef.current = size;
  const headerByColRef = useRef({}); // col -> header text of row 0 (headerKey form); kept even when page 0 is dropped
  const headerTextRef = useRef({}); // col -> header text of row 0 as typed, for the sticky column header
  const leadColumnsRef = useRef({ phone: [], outcome: [], name: [], assignee: [] });
  const socketRef = useRef(null);
  socketRef.current = socket;

  const canEdit = !!access; // the server enforces who may edit what (agents: not row 1)
  const canManage = access === 'admin' || access === 'owner';
  // Agents' privileges (set by the System Administrator); the server checks them too.
  const agentCan = (key) => access !== 'agent' || (user.can || {})[key] !== false;
  const canType = canEdit && agentCan('edit_cells'); // off: only the softphone fills the row
  const canRows = canManage || (access === 'agent' && (user.can || {}).insert_delete_rows === true);
  const isAdmin = access === 'admin';
  const base = sheetId ? `/api/spreadsheets/${spreadsheetId}/sheets/${sheetId}` : null;
  const flash = useCallback((msg) => setStatus(msg), []);

  // ---- Spreadsheet, tabs, settings ----

  useEffect(() => {
    fetch(`/api/spreadsheets/${spreadsheetId}`, { headers })
      .then((r) => { if (!r.ok) throw new Error(); return r.json(); })
      .then(setSpreadsheet)
      .catch(() => navigate('/'));
    fetch(`/api/spreadsheets/${spreadsheetId}/my-access`, { headers })
      .then((r) => (r.ok ? r.json() : null)).then((d) => d && d.access && setAccess(d.access)).catch(() => {});
    fetch(`/api/spreadsheets/${spreadsheetId}/sheets`, { headers }).then((r) => r.json()).then((list) => {
      if (!Array.isArray(list)) return;
      setSheets(list);
      setSheetId((cur) => cur || (list[0] && list[0].id));
    }).catch(() => {});
    fetch(`/api/spreadsheets/${spreadsheetId}/dropdowns`, { headers }).then((r) => (r.ok ? r.json() : [])).then((list) => {
      const map = {};
      (Array.isArray(list) ? list : []).forEach((d) => { if (d.options && d.options.length) map[headerKey(d.column_header)] = d.options; });
      setDropdowns(map);
    }).catch(() => {});
    fetch('/api/settings/call-columns', { headers })
      .then((r) => r.json()).then((d) => setCallColumns(d && typeof d === 'object' ? d : {})).catch(() => {});
  }, [spreadsheetId, headers, navigate]);

  // ---- Pages of rows ----

  const valueAt = useCallback((col, row) => {
    const rows = pagesRef.current.get(Math.floor(row / PAGE));
    if (!rows) return undefined;
    const line = rows[row % PAGE];
    return line ? line[col] ?? '' : '';
  }, []);

  // A cell's own format over its column's format (header row: own only).
  // shortcut: an unset value (false / empty) falls back to the column's, so one
  // cell can't be un-bolded inside a bold column; store "off" values if needed.
  const styleAt = useCallback((col, row) => {
    const styles = stylesRef.current.get(Math.floor(row / PAGE));
    const own = styles ? styles.get(`${row}:${col}`) || null : null;
    const column = row > 0 ? colStylesRef.current.get(col) : null;
    if (!column) return own;
    if (!own) return column;
    return {
      ...own,
      bold: own.bold || !!column.bold,
      italic: own.italic || !!column.italic,
      color: own.color || column.color || null,
      background: own.background || column.background || null,
      extra: column.extra || own.extra ? { ...(column.extra || {}), ...(own.extra || {}) } : null,
    };
  }, []);
  const ownStyleAt = (col, row) => {
    const styles = stylesRef.current.get(Math.floor(row / PAGE));
    return styles ? styles.get(`${row}:${col}`) || null : null;
  };

  const setLocalStyle = (row, col, style) => {
    const styles = stylesRef.current.get(Math.floor(row / PAGE));
    if (!styles) return;
    if (style) styles.set(`${row}:${col}`, style);
    else styles.delete(`${row}:${col}`);
  };

  const setLocal = (row, col, value) => {
    const page = Math.floor(row / PAGE);
    const rows = pagesRef.current.get(page);
    if (rows) (rows[row - page * PAGE] = rows[row - page * PAGE] || [])[col] = value;
    if (row === 0) {
      headerByColRef.current = { ...headerByColRef.current, [col]: headerKey(value) };
      headerTextRef.current = { ...headerTextRef.current, [col]: String(value ?? '') };
      if (gridRef.current) gridRef.current.updateCells([{ cell: [col, 0] }]);
    }
  };

  // Redraw only the visible cells of one page after it arrives or changes.
  const redrawPage = useCallback((page) => {
    const v = visibleRef.current;
    const from = Math.max(v.y, page * PAGE);
    const to = Math.min(v.y + v.height, (page + 1) * PAGE);
    const cells = [];
    for (let r = from; r < to; r += 1) for (let c = v.x; c < v.x + v.width; c += 1) cells.push({ cell: [c, r] });
    if (cells.length && gridRef.current) gridRef.current.updateCells(cells);
  }, []);

  const redrawLoaded = useCallback(() => {
    pagesRef.current.forEach((_, p) => redrawPage(p));
    setPagesVersion((v) => v + 1); // toolbar buttons reflect it
  }, [redrawPage]);

  const loadColumnStyles = useCallback((sheetBase) => {
    fetch(`${sheetBase}/column-styles`, { headers }).then((r) => (r.ok ? r.json() : null)).then((list) => {
      if (!Array.isArray(list) || sheetBase !== baseRef.current) return;
      colStylesRef.current = new Map(list.map((r) => [r.col_index, r.style]));
      redrawLoaded();
    }).catch(() => {});
  }, [headers, redrawLoaded]);

  // Whole columns formatted (patch) or cleared: the column format and the loaded
  // cells there that have their own format, header row kept (as the server does).
  const applyColumnChange = useCallback((cols, patch) => {
    cols.forEach((col) => {
      if (patch) colStylesRef.current.set(col, applyPatch(colStylesRef.current.get(col), patch));
      else colStylesRef.current.delete(col);
    });
    stylesRef.current.forEach((m) => {
      [...m.keys()].forEach((k) => {
        const [row, col] = k.split(':').map(Number);
        if (row === 0 || !cols.includes(col)) return;
        if (patch) m.set(k, applyPatch(m.get(k), patch));
        else m.delete(k);
      });
    });
    redrawLoaded();
  }, [redrawLoaded]);

  // force: fetch again and swap in when it arrives; the old rows stay shown until then.
  const loadPage = useCallback(async (page, sheetBase, force = false) => {
    if ((!force && pagesRef.current.has(page)) || loadingRef.current.has(page)) return;
    const controller = new AbortController();
    loadingRef.current.set(page, controller);
    try {
      const range = `from_row=${page * PAGE}&to_row=${(page + 1) * PAGE}`;
      const { signal } = controller;
      const [data, styleRows] = await Promise.all([
        fetch(`${sheetBase}/cells?${range}`, { headers, signal }).then((r) => r.json()),
        fetch(`${sheetBase}/styles?${range}`, { headers, signal }).then((r) => (r.ok ? r.json() : [])),
      ]);
      if (sheetBase !== baseRef.current) return; // switched tab meanwhile
      stylesRef.current.set(page, new Map((Array.isArray(styleRows) ? styleRows : []).map((st) => [`${st.row_index}:${st.col_index}`, st])));
      const rows = [];
      let maxCol = -1;
      (data.cells || []).forEach((c) => {
        const r = c.row_index - page * PAGE;
        (rows[r] = rows[r] || [])[c.col_index] = c.value ?? '';
        if (c.col_index > maxCol) maxCol = c.col_index;
      });
      pagesRef.current.set(page, rows);
      if (page === 0) {
        headerByColRef.current = Object.fromEntries((rows[0] || []).map((v, c) => [c, headerKey(v)]).filter(([, h]) => h));
        // Array.from, not map: row 1 can have empty cells (holes), which fromEntries rejects.
        headerTextRef.current = Object.fromEntries(Array.from(rows[0] || [], (v, c) => [c, String(v ?? '')]));
      }
      if (page === 0 || maxCol + 1 > (sizeRef.current ? sizeRef.current.cols : 0)) {
        setSize((s) => {
          const rowsTotal = page === 0 ? Math.max(MIN_ROWS, (Number(data.total_rows) || 0) + ROW_BUFFER, s ? s.rows : 0) : (s ? s.rows : MIN_ROWS);
          const dataRows = page === 0 ? Number(data.total_rows) || 0 : (s ? s.dataRows : 0);
          return { rows: rowsTotal, cols: Math.max(MIN_COLS, maxCol + 1, s ? s.cols : 0), dataRows };
        });
      }
      redrawPage(page);
      setPagesVersion((v) => v + 1);
    } catch (err) {
      if (err.name === 'AbortError') return; // scrolled past it
      console.error('Loading rows failed:', err);
      flash('Could not load some rows. Scroll again to retry.');
    } finally {
      loadingRef.current.delete(page);
    }
  }, [headers, redrawPage, flash]);

  // Pages load once scrolling pauses (dragging to the bottom must not fetch every
  // page on the way), plus one page each side; requests for pages scrolled past are cancelled.
  const scrollTimer = useRef(null);
  const onVisibleRegionChanged = useCallback((range) => {
    visibleRef.current = range;
    if (!baseRef.current) return;
    const first = Math.floor(range.y / PAGE);
    const last = Math.floor((range.y + range.height) / PAGE);
    loadingRef.current.forEach((c, p) => {
      if (p < first - 1 || p > last + 1) { c.abort(); loadingRef.current.delete(p); }
    });
    clearTimeout(scrollTimer.current);
    scrollTimer.current = setTimeout(() => {
      for (let p = first; p <= last; p += 1) loadPage(p, baseRef.current);
      if (first > 0) loadPage(first - 1, baseRef.current);
      loadPage(last + 1, baseRef.current);
    }, 80);
    lastScrollRef.current = Date.now();
  }, [loadPage]);

  // After a tab opens, the rest of it loads in the background, one page at a
  // time from just below the view downwards (then anything above), pausing
  // while people scroll, so scrolling down later finds the rows already there.
  const lastScrollRef = useRef(0);
  const [progress, setProgress] = useState(null); // { loaded, total } rows, while loading
  const dataRows = size ? size.dataRows : 0;
  useEffect(() => {
    if (!base || !dataRows) return undefined;
    let stopped = false;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const pages = Math.ceil(dataRows / PAGE);
    (async () => {
      while (!stopped) {
        if (Date.now() - lastScrollRef.current < 400 || loadingRef.current.size) { await sleep(150); continue; } // eslint-disable-line no-await-in-loop
        const start = Math.floor(visibleRef.current.y / PAGE);
        let next = -1;
        let loaded = 0;
        for (let i = 0; i < pages; i += 1) {
          const p = (start + i) % pages;
          if (pagesRef.current.has(p)) loaded += 1;
          else if (next < 0) next = p;
        }
        if (next < 0) break;
        setProgress({ loaded: Math.min(dataRows, loaded * PAGE), total: dataRows });
        await loadPage(next, base); // eslint-disable-line no-await-in-loop
        await sleep(20); // eslint-disable-line no-await-in-loop
      }
      if (!stopped) setProgress(null);
    })();
    return () => { stopped = true; setProgress(null); };
  }, [base, dataRows, loadPage]);

  // ---- Calling queue (server-built; patched from edits) ----

  const loadLeads = useCallback(() => {
    if (!base) return;
    const forBase = base;
    fetch(`${base}/leads`, { headers })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data || forBase !== baseRef.current) return;
        leadColumnsRef.current = data.columns;
        setLeads(data.leads || []);
      })
      .catch(() => {});
  }, [base, headers]);

  // Keeps the queue current from cell edits (ours or others') without re-fetching it.
  const patchLeads = useCallback((cells) => {
    const roles = leadColumnsRef.current;
    const roleOf = (col) => ['phone', 'outcome', 'name', 'assignee'].find((k) => (roles[k] || []).includes(col));
    if (cells.some((c) => c.row === 0)) { loadLeads(); return; } // headers changed: columns may move
    const changes = cells.filter((c) => roleOf(c.col) || c.col === 0);
    if (!changes.length) return;
    const myNames = [user && user.full_name, user && user.username].map((n) => String(n || '').trim().toLowerCase()).filter(Boolean);
    setLeads((prev) => {
      const next = prev.slice();
      changes.forEach(({ row, col, value }) => {
        let i = next.findIndex((l) => l.row === row);
        if (i < 0) {
          next.push({ row, phone: '', name: '', outcome: '', mine: false });
          next.sort((a, b) => a.row - b.row);
          i = next.findIndex((l) => l.row === row);
        }
        const lead = { ...next[i] };
        const v = String(value ?? '').trim();
        const role = roleOf(col);
        if (role === 'assignee') lead.mine = !!v && myNames.some((n) => v.toLowerCase().includes(n));
        else if (role) lead[role] = v;
        else if (col === 0 && !roles.name.length) lead.name = v;
        next[i] = lead;
      });
      return next;
    });
  }, [loadLeads, user]);

  const leadByRow = useMemo(() => new Map(leads.map((l) => [l.row, l])), [leads]);

  const loadCallLogRows = useCallback(() => {
    if (!sheetId) return;
    fetch(`/api/spreadsheets/${spreadsheetId}/call-log-rows?sheet_id=${sheetId}`, { headers })
      .then((r) => r.json()).then((list) => setCallLogRows(new Set(Array.isArray(list) ? list : []))).catch(() => {});
  }, [spreadsheetId, sheetId, headers]);

  const loadCallbacks = useCallback(() => {
    if (!sheetId) return;
    const q = new URLSearchParams({ spreadsheetId: String(spreadsheetId), sheetId: String(sheetId) });
    fetch(`/api/scheduled-calls?${q}`, { headers })
      .then((r) => (r.ok ? r.json() : [])).then((d) => setCallbacks(Array.isArray(d) ? d : [])).catch(() => {});
  }, [spreadsheetId, sheetId, headers]);

  // New tab: start empty, fetch the first page (it carries the row count) and the queue.
  useEffect(() => {
    if (!base) return undefined;
    baseRef.current = base;
    pagesRef.current = new Map();
    stylesRef.current = new Map();
    loadingRef.current.forEach((c) => c.abort());
    loadingRef.current = new Map();
    headerByColRef.current = {};
    headerTextRef.current = {};
    setWidths({});
    fetch(`${base}/layout`, { headers }).then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (!d || baseRef.current !== base) return;
      layoutRef.current = { colWidths: d.colWidths || {}, rowHeights: d.rowHeights || {} };
      setWidths(d.colWidths || {});
    }).catch(() => {});
    colStylesRef.current = new Map();
    loadColumnStyles(base);
    setMerges(new Map());
    fetch(`${base}/config`, { headers }).then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (!d || baseRef.current !== base || !Array.isArray(d.merges)) return;
      const map = new Map();
      d.merges.forEach((m) => {
        for (let r = m.r; r < m.r + m.rs; r += 1) for (let c = m.c; c < m.c + m.cs; c += 1) map.set(`${r}:${c}`, m);
      });
      setMerges(map);
    }).catch(() => {});
    setSize(null);
    setLeads([]);
    setGridSelection(EMPTY_SELECTION);
    undoRef.current = [];
    redoRef.current = [];
    fetch(`/api/spreadsheets/${spreadsheetId}/comments?sheet_id=${sheetId}`, { headers })
      .then((r) => (r.ok ? r.json() : [])).then((d) => { if (baseRef.current === base) setComments(Array.isArray(d) ? d : []); }).catch(() => {});
    loadPage(0, base);
    loadLeads();
    loadCallLogRows();
    loadCallbacks();
    const timer = setInterval(loadCallbacks, 60000);
    return () => clearInterval(timer);
  }, [base, headers, spreadsheetId, sheetId, loadPage, loadLeads, loadCallLogRows, loadCallbacks, loadColumnStyles]);

  // A call just ended: refresh the call-history markers.
  useEffect(() => { if (lastCallEnded) loadCallLogRows(); }, [lastCallEnded, loadCallLogRows]);

  // ---- Live updates (one connection for the grid and the softphone) ----

  // The handlers read the latest callbacks through a ref, so switching tabs
  // never reconnects (a reconnect mid-call would drop the softphone's events).
  const live = useRef({});
  live.current = { redrawPage, patchLeads, loadPage, loadLeads, styleAt, sheetId, applyColumnChange, formatShortcut: () => {}, undo: () => {}, refreshShown: () => {} };
  useEffect(() => {
    const s = connectSocket(token);
    setSocket(s);
    s.on('access-granted', (d) => setAccess(d.access));
    s.on('users-update', setOnlineUsers);
    s.on('cells-batch-changed', (data) => {
      const cells = (data.cells || []).map((c) => ({ row: Number(c.row), col: Number(c.col), value: c.value ?? '' }));
      const touched = new Set();
      cells.forEach((c) => { setLocal(c.row, c.col, c.value); touched.add(Math.floor(c.row / PAGE)); });
      touched.forEach((p) => live.current.redrawPage(p));
      live.current.patchLeads(cells);
    });
    s.on('comment-added', (d) => { if (d.sheetId === live.current.sheetId) setComments((prev) => [...prev, d.comment]); });
    s.on('comment-deleted', (d) => { if (d.sheetId === live.current.sheetId) setComments((prev) => prev.filter((c) => c.id !== d.commentId)); });
    s.on('styles-changed', (data) => {
      const cells = [];
      (data.styles || []).forEach((m) => {
        const row = Number(m.row_index);
        const col = Number(m.col_index);
        setLocalStyle(row, col, applyRemote(live.current.styleAt(col, row), m));
        cells.push({ cell: [col, row] });
      });
      if (cells.length && gridRef.current) gridRef.current.updateCells(cells);
    });
    s.on('column-styles-changed', (data) => live.current.applyColumnChange((data.cols || []).map(Number), data.clear ? null : data.patch));
    // Rows/columns inserted or deleted elsewhere: every row number may have moved.
    s.on('sheet-reload', () => { if (baseRef.current) live.current.refreshShown(); });
    return () => s.disconnect();
  }, [token]);

  useEffect(() => {
    if (!socket || !sheetId) return undefined;
    const join = () => socket.emit('join-spreadsheet', { spreadsheetId, sheetId });
    if (socket.connected) join();
    socket.on('connect', join);
    return () => socket.off('connect', join);
  }, [socket, sheetId, spreadsheetId]);

  // ---- Writing cells (typing, softphone times, stamps) ----

  const writeCells = useCallback(async (cells, { record = true } = {}) => {
    const before = cells.map((c) => valueAt(c.col, c.row));
    if (record) {
      undoRef.current = [...undoRef.current.slice(-(UNDO_LIMIT - 1)), { cells: cells.map((c, i) => ({ row: c.row, col: c.col, before: before[i] ?? '', after: c.value })) }];
      redoRef.current = [];
    }
    cells.forEach((c) => setLocal(c.row, c.col, c.value));
    gridRef.current && gridRef.current.updateCells(cells.map((c) => ({ cell: [c.col, c.row] })));
    patchLeads(cells);
    flash('Saving…');
    try {
      const s = socketRef.current;
      const res = await fetch(`${baseRef.current}/cells`, {
        method: 'PUT',
        // Our socket id, so the server doesn't echo our own change back.
        headers: s && s.id ? { ...headers, 'X-Socket-Id': s.id } : headers,
        body: JSON.stringify({ cells: cells.map((c) => ({ row_index: c.row, col_index: c.col, value: c.value })) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Not saved.');
      // The server can refuse a value (agents' dialing-time rule) and keep the old one.
      const reverted = (data.reverted || []).map((r) => ({ row: r.row_index, col: r.col_index, value: r.value ?? '' }));
      if (reverted.length) {
        reverted.forEach((c) => setLocal(c.row, c.col, c.value));
        patchLeads(reverted);
        gridRef.current && gridRef.current.updateCells(reverted.map((c) => ({ cell: [c.col, c.row] })));
        flash(`Dialing Time "${data.reverted[0].attempted}" is too far from the real time, so it was put back. Use Ctrl+Shift+; or the softphone to fill it.`);
      } else {
        flash('Saved');
      }
    } catch (err) {
      cells.forEach((c, i) => setLocal(c.row, c.col, before[i] ?? ''));
      patchLeads(cells.map((c, i) => ({ ...c, value: before[i] ?? '' })));
      gridRef.current && gridRef.current.updateCells(cells.map((c) => ({ cell: [c.col, c.row] })));
      flash(err.message || 'Not saved.');
    }
  }, [headers, valueAt, patchLeads, flash]);

  // Every grid edit (typing one cell, or Delete on a range / whole columns)
  // arrives as one list: saved in one request and undone with one Ctrl+Z.
  const onCellsEdited = useCallback((items) => {
    setCopiedRegions(undefined);
    if (!canType) return true;
    const cells = items
      .filter((i) => i.value.kind === GridCellKind.Text)
      .map((i) => ({ row: i.location[1], col: i.location[0], value: i.value.data }))
      // Agents can't change the header row; skip it so the rest still saves.
      .filter((c) => !(access === 'agent' && c.row === 0))
      .filter((c) => (valueAt(c.col, c.row) ?? '') !== c.value); // already empty: nothing to save
    if (cells.length > MAX_EDIT_CELLS) {
      flash(`Delete at most ${MAX_EDIT_CELLS.toLocaleString()} cells at once.`);
      return true;
    }
    if (cells.length) writeCells(cells);
    return true; // saved here; the grid shouldn't also send them one by one
  }, [access, canType, valueAt, writeCells, flash]);

  // Softphone writes dialing/talk/end times and the outcome into the row.
  const onSaveTimeToCell = useCallback((row, col, value) => {
    if (canEdit && row !== null && row !== undefined) writeCells([{ row, col, value }]);
  }, [canEdit, writeCells]);

  // The end-of-call form fills several mapped columns at once.
  const onSaveCells = useCallback((row, cells) => {
    if (!canEdit || row === null || row === undefined || !cells.length) return;
    writeCells(cells.map(({ col, value }) => ({ row, col, value })));
  }, [canEdit, writeCells]);

  // Ctrl+; stamps a short date; Ctrl+Shift+; the current time, only in the
  // time columns chosen under Admin → Call Settings (same rules as before).
  const onKeyDown = useCallback((e) => {
    const k = String(e.key).toLowerCase();
    if (k === 'escape') setCopiedRegions(undefined);
    const arrow = { arrowdown: [0, 1], arrowup: [0, -1], arrowright: [1, 0], arrowleft: [-1, 0] }[k];
    if ((e.ctrlKey || e.metaKey) && arrow) {
      e.cancel();
      live.current.jump(arrow, e.shiftKey);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && (k === 'z' || k === 'y')) {
      e.cancel();
      live.current.undo(k === 'y' || e.shiftKey);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && ['b', 'i', 'u'].includes(k)) {
      e.cancel();
      live.current.formatShortcut(k);
      return;
    }
    const semicolon = e.code === 'Semicolon' || e.key === ';' || e.key === ':';
    if (!(e.ctrlKey || e.metaKey) || !semicolon || !e.location) return;
    // Key events count the row-number column as column 0 (cell edits don't).
    const col = e.location[0] - 1;
    const row = e.location[1];
    e.cancel();
    if (col < 0) return;
    if (!canType || row < 1) return;
    if (!e.shiftKey) { writeCells([{ row, col, value: shortDate() }]); return; }
    const header = headerByColRef.current[col] || '';
    if (!((callColumns || {}).timeShortcut || []).some((f) => header.includes(f))) {
      flash('Ctrl+Shift+; only fills the time columns set in Admin → Call Settings.');
      return;
    }
    writeCells([{ row, col, value: clockTime() }]);
  }, [canType, callColumns, writeCells, flash]);

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'f') { e.preventDefault(); setFindOpen(true); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Ctrl+C in the grid: outline what was copied (the grid itself does the copying).
  useEffect(() => {
    const onCopy = () => {
      if (!gridBoxRef.current || !gridBoxRef.current.contains(document.activeElement)) return;
      const { current } = selectionRef.current;
      if (!current) return;
      const regions = [current.range, ...(current.rangeStack || [])]
        .map((range) => ({ color: 'rgba(31, 111, 67, 0.08)', range, style: 'dashed' }));
      setCopiedRegions(regions);
    };
    window.addEventListener('copy', onCopy);
    return () => window.removeEventListener('copy', onCopy);
  }, []);

  // ---- Selection, queue, softphone ----

  const onGridSelectionChange = useCallback((sel) => {
    setGridSelection(sel);
    const row = sel.current ? sel.current.cell[1] : null;
    if (row > 0) setSelectedRowForCall((prev) => (prev === row ? prev : row));
  }, []);

  const goToRow = useCallback((row, col = 0) => {
    setSelectedRowForCall(row);
    // Scroll first (all rows are ROW_HEIGHT), select once the grid has caught up:
    // selecting an off-screen cell makes Glide scroll by a relative amount from
    // stale bounds, which overshoots to the bottom on big sheets.
    const scroller = gridBoxRef.current && gridBoxRef.current.querySelector('.dvn-scroller');
    if (scroller) scroller.scrollTop = Math.max(0, row * ROW_HEIGHT - scroller.clientHeight / 2);
    const select = () => setGridSelection({ ...EMPTY_SELECTION, current: { cell: [col, row], range: { x: col, y: row, width: 1, height: 1 }, rangeStack: [] } });
    requestAnimationFrame(() => requestAnimationFrame(select));
  }, []);

  // The selected row's phone: from the server-built queue (works even when the
  // row's page is not loaded), else from the loaded cells.
  const phoneForRow = (row) => {
    if (row === null || row === undefined) return '';
    const lead = leadByRow.get(row);
    if (lead && lead.phone) return lead.phone;
    for (const col of leadColumnsRef.current.phone || []) {
      const v = valueAt(col, row);
      if (v) return String(v);
    }
    return '';
  };
  const outcomeForRow = useCallback((row) => (leadByRow.get(row) || {}).outcome || '', [leadByRow]);

  // The row a dialed number belongs to: the picked row if it holds that number,
  // else the first row that does, else none (the call isn't written into the sheet).
  const resolveRow = (number, pickedRow) => {
    const key = phoneKey(number);
    if (!key) return null;
    if (pickedRow !== null && pickedRow !== undefined && phoneKey(phoneForRow(pickedRow)) === key) return pickedRow;
    const lead = leads.find((l) => phoneKey(l.phone) === key);
    return lead ? lead.row : null;
  };

  const selectLead = useCallback((row, phone) => {
    goToRow(row);
    if (phone) setPendingDial({ number: phone, at: Date.now() });
  }, [goToRow]);

  const dialLead = useCallback((lead) => {
    if (!lead || !lead.phone) {
      flash('This lead has no phone number. Check the configured phone column.');
      return;
    }
    goToRow(lead.row);
    setDialRequest({ number: lead.phone, row: lead.row, at: Date.now() });
  }, [goToRow, flash]);

  // The name is an inline field, like Google Sheets: Enter or click away saves,
  // Esc puts it back. Owners (agents' own files) and admins only; the server checks too.
  const titleCancelled = useRef(false);
  const renameSpreadsheet = async (value) => {
    const name = String(value || '').trim();
    if (!canManage || !spreadsheet || !name || name === spreadsheet.name) return;
    const res = await fetch(`/api/spreadsheets/${spreadsheetId}`, { method: 'PUT', headers, body: JSON.stringify({ name }) }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    if (res && res.ok) { setSpreadsheet((sp) => ({ ...sp, ...data })); flash('Renamed'); } else flash(data.error || 'Rename failed.');
  };

  // The whole tab, built on the server in the background (never in this tab's memory).
  const download = () => {
    const tab = sheets.find((t) => t.id === sheetId);
    startServerJob({
      label: `Download "${(tab && tab.name) || 'Sheet'}"`,
      request: () => fetch(`${base}/export`, { method: 'POST', headers }),
      describe: (result) => `Excel file ready (${Number(result.rows || 0).toLocaleString()} rows).`,
    });
  };

  // ---- Formatting (applies to the selected range) ----

  // The selected cells that are loaded (formatting needs each cell's current style).
  // Whole rows (row numbers clicked), whole columns (letters clicked) or ranges
  // (Ctrl+click adds more ranges, like Google Sheets).
  const selectedCells = () => {
    const cols = size ? size.cols : MIN_COLS;
    const rowsTotal = size ? size.rows : MIN_ROWS;
    let rows;
    let colList;
    if (gridSelection.rows && gridSelection.rows.length) {
      rows = gridSelection.rows.toArray();
      colList = Array.from({ length: cols }, (_, c) => c);
    } else if (gridSelection.columns && gridSelection.columns.length) {
      rows = Array.from({ length: rowsTotal }, (_, r) => r);
      colList = gridSelection.columns.toArray();
    } else if (gridSelection.current) {
      const ranges = [gridSelection.current.range, ...(gridSelection.current.rangeStack || [])];
      if (ranges.reduce((n, r) => n + r.width * r.height, 0) > MAX_FORMAT_CELLS) {
        flash(`Select at most ${MAX_FORMAT_CELLS.toLocaleString()} cells to format at once.`);
        return [];
      }
      const seen = new Set();
      const out = [];
      ranges.forEach(({ x, y, width, height }) => {
        for (let row = y; row < y + height; row += 1) {
          if (!pagesRef.current.has(Math.floor(row / PAGE))) continue;
          for (let col = x; col < x + width; col += 1) {
            const key = `${row}:${col}`;
            if (!seen.has(key)) { seen.add(key); out.push({ row, col }); }
          }
        }
      });
      return out;
    } else {
      return [];
    }
    if (rows.length * colList.length > MAX_FORMAT_CELLS) {
      flash(`Select at most ${MAX_FORMAT_CELLS.toLocaleString()} cells to format at once.`);
      return [];
    }
    const out = [];
    rows.forEach((row) => {
      if (!pagesRef.current.has(Math.floor(row / PAGE))) return;
      colList.forEach((col) => out.push({ row, col }));
    });
    return out;
  };

  // Shows the change at once, then saves it; puts the old look back if the save fails.
  const saveFormat = async (cells, nextOf, request, failMsg) => {
    if (!cells.length || !canEdit) return;
    const before = cells.map((c) => styleAt(c.col, c.row));
    cells.forEach((c, i) => setLocalStyle(c.row, c.col, nextOf(before[i], i)));
    if (gridRef.current) gridRef.current.updateCells(cells.map((c) => ({ cell: [c.col, c.row] })));
    setPagesVersion((v) => v + 1); // toolbar buttons reflect the new state
    try {
      const sock = socketRef.current;
      const res = await fetch(`${baseRef.current}/${request.path}`, {
        method: request.method,
        headers: sock && sock.id ? { ...headers, 'X-Socket-Id': sock.id } : headers,
        body: JSON.stringify(request.body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || failMsg);
      flash('Saved');
    } catch (err) {
      cells.forEach((c, i) => setLocalStyle(c.row, c.col, before[i]));
      if (gridRef.current) gridRef.current.updateCells(cells.map((c) => ({ cell: [c.col, c.row] })));
      setPagesVersion((v) => v + 1);
      flash(err.message || failMsg);
    }
  };

  // Whole columns selected (letters clicked): one request, any number of rows.
  const saveColumnFormat = async (patch) => {
    if (!canEdit) return;
    const cols = gridSelection.columns.toArray();
    const beforeCols = new Map(colStylesRef.current);
    const beforeCells = [];
    stylesRef.current.forEach((m) => m.forEach((st, k) => { if (cols.includes(Number(k.split(':')[1]))) beforeCells.push([m, k, st]); }));
    applyColumnChange(cols, patch);
    try {
      const sock = socketRef.current;
      const res = await fetch(`${baseRef.current}/column-styles`, {
        method: patch ? 'PUT' : 'DELETE',
        headers: sock && sock.id ? { ...headers, 'X-Socket-Id': sock.id } : headers,
        body: JSON.stringify({ cols, patch: patch || undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Formatting not saved.');
      flash('Saved');
    } catch (err) {
      colStylesRef.current = beforeCols;
      beforeCells.forEach(([m, k, st]) => m.set(k, st));
      redrawLoaded();
      flash(err.message || 'Formatting not saved.');
    }
  };
  const columnsSelected = () => !!(gridSelection.columns && gridSelection.columns.length) && !(gridSelection.rows && gridSelection.rows.length);

  const formatSelection = (patch) => {
    if (columnsSelected()) { saveColumnFormat(patch); return; }
    const cells = selectedCells();
    const next = cells.map((c) => applyPatch(styleAt(c.col, c.row), patch));
    saveFormat(cells, (prev, i) => ({ ...(prev || {}), ...next[i] }), {
      path: 'styles',
      method: 'PUT',
      body: { styles: cells.map((c, i) => ({ row_index: c.row, col_index: c.col, ...next[i] })) },
    }, 'Formatting not saved.');
  };

  // Fill one whole row (the softphone: a complete PTP form turns it yellow).
  const fillRow = (row, background) => {
    if (!pagesRef.current.has(Math.floor(row / PAGE))) return;
    const cells = Array.from({ length: size ? size.cols : MIN_COLS }, (_, col) => ({ row, col }));
    const next = cells.map((c) => applyPatch(styleAt(c.col, c.row), { background }));
    saveFormat(cells, (prev, i) => ({ ...(prev || {}), ...next[i] }), {
      path: 'styles',
      method: 'PUT',
      body: { styles: cells.map((c, i) => ({ row_index: c.row, col_index: c.col, ...next[i] })) },
    }, 'Row color not saved.');
  };

  const highlightSelection = (on) => {
    const cells = selectedCells();
    saveFormat(cells, (prev) => ({ ...(prev || {}), highlighted: on, highlight_color: on ? HIGHLIGHT_FALLBACK : null }), {
      path: 'highlight',
      method: 'PUT',
      body: { cells: cells.map((c) => ({ row_index: c.row, col_index: c.col })), highlighted: on, color: on ? HIGHLIGHT_FALLBACK : null },
    }, 'Highlight not saved.');
  };

  const clearSelectionFormat = () => {
    if (columnsSelected()) { saveColumnFormat(null); return; }
    const cells = selectedCells().filter((c) => ownStyleAt(c.col, c.row));
    saveFormat(cells, () => null, {
      path: 'styles',
      method: 'DELETE',
      body: { cells: cells.map((c) => ({ row_index: c.row, col_index: c.col })) },
    }, 'Formatting not cleared.');
  };

  // Column widths are saved for everyone by admins/owners (others resize just for themselves).
  const onColumnResize = (col, w) => {
    setWidths((cur) => {
      const next = { ...cur, [col.id]: Math.round(w) };
      if (canManage) {
        clearTimeout(saveWidthsTimer.current);
        saveWidthsTimer.current = setTimeout(() => {
          layoutRef.current = { ...layoutRef.current, colWidths: next };
          fetch(`${baseRef.current}/layout`, { method: 'PUT', headers, body: JSON.stringify(layoutRef.current) })
            .then((r) => { if (!r.ok) flash('Column width not saved.'); })
            .catch(() => flash('Column width not saved.'));
        }, 600);
      }
      return next;
    });
  };

  live.current.formatShortcut = (k) => {
    const st = gridSelection.current ? styleAt(gridSelection.current.cell[0], gridSelection.current.cell[1]) : null;
    if (k === 'b') formatSelection({ bold: !(st && st.bold) });
    else if (k === 'i') formatSelection({ italic: !(st && st.italic) });
    else formatSelection({ extra: { un: st && st.extra && st.extra.un ? null : 1 } });
  };

  // ---- Dropdown columns (admin-set lists, e.g. call dispositions) ----

  const optionsFor = (col, row) => (row > 0 ? dropdowns[headerByColRef.current[col]] || null : null);
  const dropdownsRef = useRef(optionsFor);
  dropdownsRef.current = optionsFor;

  const openPicker = (col, row, bounds) => {
    const options = optionsFor(col, row);
    if (!options || !canType || valueAt(col, row) === undefined) return false;
    const b = bounds || (gridRef.current && gridRef.current.getBounds(col, row));
    if (!b) return false;
    setPicker({ col, row, options, x: b.x, y: b.y + b.height });
    return true;
  };

  // ---- Undo, paste, structure, comments ----

  // Ctrl+Z / Ctrl+Y: your own value edits in this tab (formatting has Clear formatting).
  // Ctrl+Arrow: to the edge of the content, not the end of the sheet (Shift extends
  // the selection). Rows still loading count as filled, so it never stops inside them.
  live.current.jump = ([dc, dr], extend) => {
    const sel = gridSelection.current;
    if (!sel) return;
    const [ac, ar] = sel.cell;
    const { range } = sel;
    // Shift: the moving end is the range's corner away from the anchor.
    const fromC = extend ? (range.x === ac ? range.x + range.width - 1 : range.x) : ac;
    const fromR = extend ? (range.y === ar ? range.y + range.height - 1 : range.y) : ar;
    const filled = (c, r) => { const v = valueAt(c, r); return v === undefined || String(v) !== ''; };
    let tc = fromC;
    let tr = fromR;
    if (dr) {
      const lastRow = Math.max(fromR, (size ? size.dataRows : 1) - 1);
      tr = jumpEdge((r) => filled(fromC, r), fromR, dr, lastRow);
    } else {
      const named = Object.entries(headerTextRef.current).filter(([, t]) => String(t).trim()).map(([c]) => Number(c));
      tc = jumpEdge((c) => filled(c, fromR), fromC, dc, Math.max(fromC, ...named));
    }
    const next = extend
      ? { cell: [ac, ar], range: { x: Math.min(ac, tc), y: Math.min(ar, tr), width: Math.abs(tc - ac) + 1, height: Math.abs(tr - ar) + 1 }, rangeStack: [] }
      : { cell: [tc, tr], range: { x: tc, y: tr, width: 1, height: 1 }, rangeStack: [] };
    // Scroll first, select once the grid caught up (see goToRow).
    const v = visibleRef.current;
    const scroller = gridBoxRef.current && gridBoxRef.current.querySelector('.dvn-scroller');
    if (scroller && (tr < v.y + 1 || tr >= v.y + v.height - 1)) scroller.scrollTop = Math.max(0, tr * ROW_HEIGHT - scroller.clientHeight / 2);
    if (gridRef.current && (tc < v.x || tc >= v.x + v.width - 1)) gridRef.current.scrollTo(tc, tr, 'horizontal');
    if (tr > 0 && !extend) setSelectedRowForCall(tr);
    requestAnimationFrame(() => requestAnimationFrame(() => setGridSelection({ ...EMPTY_SELECTION, current: next })));
  };

  live.current.undo = (redo) => {
    const from = redo ? redoRef.current : undoRef.current;
    const step = from[from.length - 1];
    if (!step) { flash(redo ? 'Nothing to redo.' : 'Nothing to undo.'); return; }
    if (step.cells.some((c) => valueAt(c.col, c.row) === undefined)) {
      flash('Scroll back to those rows to undo that edit.');
      return;
    }
    from.pop();
    (redo ? undoRef : redoRef).current.push(step);
    writeCells(step.cells.map((c) => ({ row: c.row, col: c.col, value: redo ? c.after : c.before })), { record: false });
  };

  // Paste a block (from Excel or Google Sheets) starting at the selected cell, saved in one request.
  const onPaste = useCallback((target, values) => {
    if (!canType) return false;
    const [col0, row0] = target;
    const cells = [];
    values.forEach((line, r) => line.forEach((v, c) => cells.push({ row: row0 + r, col: col0 + c, value: v })));
    if (cells.length > MAX_PASTE_CELLS) {
      flash(`Paste at most ${MAX_PASTE_CELLS.toLocaleString()} cells at once.`);
      return false;
    }
    if (cells.some((c) => valueAt(c.col, c.row) === undefined)) {
      flash('Some of those rows are still loading; paste again in a moment.');
      return false;
    }
    writeCells(cells);
    return false; // saved here, not by the grid
  }, [canType, valueAt, writeCells, flash]);

  // Rows/columns inserted or deleted: refetch the shown pages and swap them in
  // when they arrive (the old ones stay on screen meanwhile, so nothing blanks);
  // pages out of view are dropped and load again when scrolled to.
  const refreshShown = () => {
    const v = visibleRef.current;
    const first = Math.floor(v.y / PAGE);
    const last = Math.floor((v.y + v.height) / PAGE);
    pagesRef.current.forEach((_, p) => {
      if (p !== 0 && (p < first || p > last)) { pagesRef.current.delete(p); stylesRef.current.delete(p); }
    });
    undoRef.current = [];
    redoRef.current = [];
    loadColumnStyles(baseRef.current);
    loadPage(0, baseRef.current, true);
    for (let p = first; p <= last; p += 1) if (p !== 0) loadPage(p, baseRef.current, true);
    loadLeads();
    loadCallLogRows();
    fetch(`/api/spreadsheets/${spreadsheetId}/comments?sheet_id=${sheetId}`, { headers })
      .then((r) => (r.ok ? r.json() : null)).then((d) => { if (Array.isArray(d)) setComments(d); }).catch(() => {});
  };

  // Moves the loaded cells and formatting the way the server just did, so the
  // change shows at once; refreshShown() then confirms it from the server.
  const shiftLocal = (axis, index, count) => {
    const moved = (n) => (n < index ? n : count < 0 && n < index - count ? null : n + count);
    const shiftKey = (key) => {
      const [r, c] = key.split(':').map(Number);
      const nr = axis === 'row' ? moved(r) : r;
      const nc = axis === 'col' ? moved(c) : c;
      return nr === null || nc === null ? null : `${nr}:${nc}`;
    };
    // Styles: one map for all loaded pages, re-split by page.
    const allStyles = new Map();
    stylesRef.current.forEach((m) => m.forEach((v, k) => { const nk = shiftKey(k); if (nk) allStyles.set(nk, v); }));
    if (axis === 'col') {
      pagesRef.current.forEach((rows) => rows.forEach((line) => {
        if (!line || line.length <= index) return;
        if (count > 0) line.splice(index, 0, ...new Array(count));
        else line.splice(index, -count);
      }));
      setWidths((w) => {
        const next = {};
        Object.entries(w).forEach(([c, px]) => { const nc = moved(Number(c)); if (nc !== null) next[nc] = px; });
        return next;
      });
    } else {
      const lines = new Map();
      pagesRef.current.forEach((rows, p) => rows.forEach((line, r) => {
        const nr = moved(p * PAGE + r);
        if (line && nr !== null) lines.set(nr, line);
      }));
      const loaded = [...pagesRef.current.keys()];
      pagesRef.current = new Map(loaded.map((p) => [p, []]));
      lines.forEach((line, r) => {
        const page = pagesRef.current.get(Math.floor(r / PAGE));
        if (page) page[r % PAGE] = line;
      });
    }
    const loaded = [...pagesRef.current.keys()];
    stylesRef.current = new Map(loaded.map((p) => [p, new Map()]));
    allStyles.forEach((v, k) => {
      const m = stylesRef.current.get(Math.floor(Number(k.split(':')[0]) / PAGE));
      if (m) m.set(k, v);
    });
    const first = pagesRef.current.get(0);
    if (first) {
      headerByColRef.current = Object.fromEntries(Array.from(first[0] || [], (v, c) => [c, headerKey(v)]).filter(([, h]) => h));
      headerTextRef.current = Object.fromEntries(Array.from(first[0] || [], (v, c) => [c, String(v ?? '')]));
    }
    setSize((sz) => (sz ? {
      rows: axis === 'row' ? Math.max(MIN_ROWS, sz.rows + count) : sz.rows,
      cols: axis === 'col' ? Math.max(MIN_COLS, sz.cols + count) : sz.cols,
      dataRows: axis === 'row' && index < sz.dataRows ? Math.max(0, sz.dataRows + count) : sz.dataRows,
    } : sz));
    const v = visibleRef.current;
    for (let p = Math.floor(v.y / PAGE); p <= Math.floor((v.y + v.height) / PAGE); p += 1) redrawPage(p);
    setPagesVersion((x) => x + 1);
  };

  const structureBusy = useRef(false); // one row/column change at a time; extra clicks are ignored
  const changeStructure = async (axis, index, count) => {
    if (!canManage) return;
    if (structureBusy.current) { flash('Still saving the last row/column change…'); return; }
    if (count < 0) {
      const ok = await confirm({
        title: axis === 'row' ? `Delete row ${index + 1}?` : `Delete column ${colLabel(index)}?`,
        message: 'Its cells, formatting, comments and call history are removed for everyone.',
        confirmLabel: 'Delete',
        danger: true,
      });
      if (!ok) return;
    }
    flash('Saving…');
    structureBusy.current = true;
    try {
      const sock = socketRef.current;
      const res = await fetch(`${baseRef.current}/structure`, {
        method: 'POST',
        headers: sock && sock.id ? { ...headers, 'X-Socket-Id': sock.id } : headers,
        body: JSON.stringify({ axis, index, count }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Not saved.');
      shiftLocal(axis, index, count);
      refreshShown();
      flash('Saved');
    } catch (err) {
      flash(err.message || 'Not saved.');
    } finally {
      structureBusy.current = false;
    }
  };

  live.current.refreshShown = refreshShown;

  const commentsByCell = useMemo(() => {
    const map = new Map();
    comments.forEach((c) => {
      const key = `${c.row_index}:${c.col_index}`;
      map.set(key, [...(map.get(key) || []), c]);
    });
    return map;
  }, [comments]);
  const commentsRef = useRef(commentsByCell);
  commentsRef.current = commentsByCell;
  useEffect(() => { if (gridRef.current) redrawPage(Math.floor(visibleRef.current.y / PAGE)); }, [commentsByCell, redrawPage]);

  const addComment = async (text) => {
    const sock = socketRef.current;
    const res = await fetch(`/api/spreadsheets/${spreadsheetId}/comments`, {
      method: 'POST',
      headers: sock && sock.id ? { ...headers, 'X-Socket-Id': sock.id } : headers,
      body: JSON.stringify({ sheet_id: sheetId, row_index: modalCell.row, col_index: modalCell.col, comment: text }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { flash(data.error || 'Comment not added.'); return false; }
    setComments((prev) => [...prev, data]);
    setModalCell(null);
    return true;
  };

  const deleteComment = async (comment) => {
    const ok = await confirm({ title: 'Delete comment?', message: 'This comment will be removed for everyone.', confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    const sock = socketRef.current;
    const res = await fetch(`/api/spreadsheets/${spreadsheetId}/comments/${comment.id}`, {
      method: 'DELETE',
      headers: sock && sock.id ? { ...headers, 'X-Socket-Id': sock.id } : headers,
    });
    if (res.ok) setComments((prev) => prev.filter((c) => c.id !== comment.id));
    else flash((await res.json().catch(() => ({}))).error || 'Comment not deleted.');
  };

  const openMenu = (row, col, event) => {
    event.preventDefault();
    const b = event.bounds;
    setMenu({ row, col, x: b.x + (event.localEventX || 0), y: b.y + (event.localEventY || 0) });
  };

  const menuItems = () => {
    if (!menu) return [];
    const { row, col } = menu;
    const items = [];
    if (row !== null) {
      items.push({ label: 'Comment', onClick: () => { setModalCell({ row, col }); setModal('comments'); }, disabled: !canEdit });
      if (isAdmin) items.push({ label: 'Edit history of this cell', onClick: () => { setModalCell({ row, col }); setModal('cellHistory'); } });
    }
    if (canRows) {
      if (row !== null) {
        items.push('sep');
        items.push({ label: `Insert 1 row above`, onClick: () => changeStructure('row', row, 1) });
        items.push({ label: `Insert 1 row below`, onClick: () => changeStructure('row', row + 1, 1) });
        items.push({ label: `Delete row ${row + 1}`, onClick: () => changeStructure('row', row, -1), danger: true });
      }
      if (col !== null && canManage) {
        items.push('sep');
        items.push({ label: 'Insert 1 column left', onClick: () => changeStructure('col', col, 1) });
        items.push({ label: 'Insert 1 column right', onClick: () => changeStructure('col', col + 1, 1) });
        items.push({ label: `Delete column ${colLabel(col)}`, onClick: () => changeStructure('col', col, -1), danger: true });
      }
    }
    return items.filter((it, i, all) => it !== 'sep' || (i > 0 && i < all.length - 1));
  };

  // ---- Grid ----

  // Column letters (A, B, C…) centred in their header, like Google Sheets. The grid
  // has already painted the header background and set the font.
  const drawColumnLetter = useCallback(({ ctx, theme, rect, column, isSelected }) => {
    ctx.fillStyle = isSelected ? theme.textHeaderSelected : theme.textHeader;
    ctx.textAlign = 'center';
    ctx.fillText(column.title, rect.x + rect.width / 2, rect.y + rect.height / 2);
    ctx.textAlign = 'left'; // the grid draws everything else left-aligned
  }, []);

  const getCellContent = useCallback(([col, row]) => {
    // A merged range shows its top-left cell across its columns (Glide span). Glide
    // can't span rows, so the rows below show empty in the range's colour.
    const merge = merges.get(`${row}:${col}`);
    const srcCol = merge ? merge.c : col;
    const value = valueAt(srcCol, row);
    if (value === undefined) return { kind: GridCellKind.Loading, allowOverlay: false };
    const style = merge ? styleAt(merge.c, merge.r) || styleAt(srcCol, row) : styleAt(col, row);
    const shown = merge && row !== merge.r ? '' : value;
    const look = cellLook(style, PLAIN_NUMBER.test(shown));
    const called = row > 0 && callLogRows.has(row) && (leadColumnsRef.current.phone || []).includes(col);
    if (called && !(look.themeOverride && look.themeOverride.bgCell)) look.themeOverride = { ...look.themeOverride, ...CALLED_ROW_THEME };
    return {
      kind: GridCellKind.Text,
      data: shown,
      displayData: String(displayValue(shown, style)),
      allowOverlay: canType && !dropdownsRef.current(col, row) && (!merge || row === merge.r),
      ...(merge && merge.cs > 1 ? { span: [merge.c, merge.c + merge.cs - 1] } : {}),
      ...look,
    };
  }, [canType, valueAt, styleAt, callLogRows, dropdowns, merges]); // dropdowns: list cells can't be typed into

  // Underline / strikethrough: Glide text cells can't, so draw the line over the text.
  const drawCell = useCallback((args, drawContent) => {
    drawContent();
    const { ctx, cell, rect, col, row, theme: t } = args;
    if (dropdownsRef.current(col, row)) { // ▾ on list cells, so people see where to pick
      ctx.save();
      ctx.fillStyle = '#80868b';
      ctx.beginPath();
      const ax = rect.x + rect.width - 10;
      const ay = rect.y + rect.height / 2;
      ctx.moveTo(ax - 4, ay - 2);
      ctx.lineTo(ax + 4, ay - 2);
      ctx.lineTo(ax, ay + 3);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    if (commentsRef.current.has(`${row}:${col}`)) { // comment marker, top-right corner
      ctx.save();
      ctx.fillStyle = '#f59e0b';
      ctx.beginPath();
      ctx.moveTo(rect.x + rect.width - 7, rect.y);
      ctx.lineTo(rect.x + rect.width, rect.y);
      ctx.lineTo(rect.x + rect.width, rect.y + 7);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    // Borders (from Excel). A merged range draws only its outer edges.
    const bdOf = (c, r) => ((styleAt(c, r) || {}).extra || {}).bd || {};
    const merge = merges.get(`${row}:${col}`);
    const sides = merge
      ? {
        t: row === merge.r ? bdOf(merge.c, merge.r).t : null,
        b: row === merge.r + merge.rs - 1 ? bdOf(merge.c, row).b : null,
        l: bdOf(merge.c, row).l,
        r: bdOf(merge.c + merge.cs - 1, row).r,
      }
      : bdOf(col, row);
    if (sides.t || sides.r || sides.b || sides.l) {
      ctx.save();
      const edge = (s, x1, y1, x2, y2) => {
        if (!s) return;
        ctx.strokeStyle = s[1];
        ctx.lineWidth = s[0];
        ctx.setLineDash(s[2] ? [3, 2] : []);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      };
      const { x: rx, y: ry, width: rw, height: rh } = rect;
      const half = (s) => (s ? s[0] / 2 : 0);
      edge(sides.t, rx, ry + half(sides.t), rx + rw, ry + half(sides.t));
      edge(sides.b, rx, ry + rh - half(sides.b), rx + rw, ry + rh - half(sides.b));
      edge(sides.l, rx + half(sides.l), ry, rx + half(sides.l), ry + rh);
      edge(sides.r, rx + rw - half(sides.r), ry, rx + rw - half(sides.r), ry + rh);
      ctx.restore();
    }
    const x = (styleAt(merge ? merge.c : col, merge ? merge.r : row) || {}).extra;
    if (!x || (!x.un && !x.cl) || cell.kind !== GridCellKind.Text || !cell.displayData) return;
    ctx.save();
    ctx.font = `${t.baseFontStyle} ${t.fontFamily}`;
    const w = Math.min(ctx.measureText(cell.displayData).width, rect.width - 2 * t.cellHorizontalPadding);
    let left = rect.x + t.cellHorizontalPadding;
    if (cell.contentAlign === 'right') left = rect.x + rect.width - t.cellHorizontalPadding - w;
    else if (cell.contentAlign === 'center') left = rect.x + (rect.width - w) / 2;
    const sizeMatch = String(t.baseFontStyle).match(/(\d+)px/);
    const size = sizeMatch ? parseInt(sizeMatch[1], 10) : 13;
    const mid = rect.y + rect.height / 2;
    ctx.strokeStyle = t.textDark;
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (x.un) { ctx.moveTo(left, mid + size / 2); ctx.lineTo(left + w, mid + size / 2); }
    if (x.cl) { ctx.moveTo(left, mid); ctx.lineTo(left + w, mid); }
    ctx.stroke();
    ctx.restore();
  }, [styleAt, merges]);

  const columns = useMemo(() => Array.from({ length: size ? size.cols : MIN_COLS }, (_, c) => ({
    title: colLabel(c),
    id: String(c),
    width: widths[c] || 110,
  })), [size, widths]);

  const selectedValue = valueAt(selected.col, selected.row);
  // Everyone's queue (agents and admins alike) holds only their own rows: their
  // name in the Agent Name column. The sheet itself still shows every row.
  const ownLeadsOnly = !!user;
  const queueLeads = useMemo(() => (ownLeadsOnly ? leads.filter((l) => l.mine) : leads), [ownLeadsOnly, leads]);
  const uncalledLeads = queueLeads.filter((l) => !String(l.outcome || '').trim()).length;
  // Results for the softphone's result step: the admin's dropdown for the
  // outcome column (Admin -> Dropdowns), else a short default list.
  const outcomeOptions = useMemo(() => {
    const fragments = (callColumns && callColumns.outcome) || [];
    const header = Object.keys(dropdowns).find((h) => fragments.some((f) => h.includes(f)));
    return header ? dropdowns[header] : DEFAULT_OUTCOMES;
  }, [dropdowns, callColumns]);
  const dueCallbacks = callbacks.filter((c) => c.status === 'scheduled' && new Date(c.call_at).getTime() <= Date.now()).length;

  // The app-wide softphone (components/SoftphoneHost.js) gets this sheet's rows and queue.
  useSheetSoftphone({
    spreadsheetId,
    sheetId,
    selectedRow: selectedRowForCall,
    phoneNumber: phoneForRow(selectedRowForCall),
    prefillNumber: pendingDial && pendingDial.number,
    dialRequest,
    dockEl: toolbarDockRef,
    headerByColRef,
    headerTextRef,
    dropdowns,
    callColumns,
    onSaveTimeToCell,
    onSaveCells,
    onFillRow: fillRow,
    resolveRow,
    getCellValue: (row, col) => valueAt(col, row),
    onCallEnded: (info) => setLastCallEnded({ ...info, at: Date.now() }),
    getLead: (row) => leadByRow.get(row),
    outcomeOptions,
    queueCount: uncalledLeads,
    onCallbacksChanged: loadCallbacks,
    onPickCallback: ({ row, phone }) => { setCallbackSeed({ phone, row }); setCallbacksOpen(true); },
    // One agent console: the calling queue lives under the dialer.
    children: (
      <LeadQueue
        open
        embedded
        onClose={() => {}}
        leads={queueLeads}
        ownLeadsOnly={ownLeadsOnly}
        selectedRow={selectedRowForCall}
        onSelect={selectLead}
        onDial={dialLead}
        getOutcome={outcomeForRow}
        lastCallEnded={lastCallEnded}
        onToast={flash}
        callbacks={callbacks}
        onScheduleCallback={(lead) => {
          setCallbackSeed({ phone: lead ? lead.phone : phoneForRow(selectedRowForCall), row: lead ? lead.row : selectedRowForCall });
          setCallbacksOpen(true);
        }}
      />
    ),
  });

  return (
    <div className="proto-sheet">
      <div className="proto-topbar">
        <button className="back-btn" onClick={() => navigate('/')} aria-label="Back to spreadsheets"><ArrowLeft size={16} /> <span className="btn-label">Back</span></button>
        {spreadsheet && canManage ? (
          <input
            key={spreadsheet.name} // shows the saved name again after a save or Esc
            className="proto-title proto-title-input"
            defaultValue={spreadsheet.name}
            aria-label="Spreadsheet name"
            title="Rename"
            maxLength={255}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') { titleCancelled.current = true; e.currentTarget.value = spreadsheet.name; e.currentTarget.blur(); }
            }}
            onBlur={(e) => {
              if (titleCancelled.current) { titleCancelled.current = false; return; }
              if (!e.currentTarget.value.trim()) e.currentTarget.value = spreadsheet.name; // never blank
              renameSpreadsheet(e.currentTarget.value);
            }}
          />
        ) : (
          <strong className="proto-title" title={spreadsheet ? spreadsheet.name : ''}>{spreadsheet ? spreadsheet.name : 'Loading…'}</strong>
        )}
        <span className="proto-status" role="status">{status}</span>
        <div className="proto-actions">
          {size && <span className="proto-size">{(size.dataRows ?? size.rows).toLocaleString()} rows × {size.cols} columns</span>}
          <button className={`btn btn-sm ${findOpen ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setFindOpen((v) => !v)} title="Find in the whole sheet (Ctrl+F)" aria-label="Find">
            <Search size={14} /> <span className="btn-label">Find</span>
          </button>
          {(access !== 'agent' || (user.can || {}).export === true) && ( // agents: only with the Export privilege (the server checks too)
            <button className="btn btn-sm btn-secondary" onClick={download} disabled={!base} title="Download this tab as Excel (.xlsx), built on the server" aria-label="Download">
              <Download size={14} /> <span className="btn-label">Download</span>
            </button>
          )}
          <button className="btn btn-sm btn-secondary" onClick={() => { setModalCell(null); setModal('comments'); }} title="Comments in this tab" aria-label={`Comments (${comments.length})`}>
            <MessageSquare size={14} /> {comments.length}
          </button>
          {isAdmin && (
            <>
              <button className="btn btn-sm btn-secondary" onClick={() => setModal('versions')} title="Version history: see and restore earlier versions of this tab" aria-label="Versions">
                <Clock size={14} /> <span className="btn-label">Versions</span>
              </button>
              <button className="btn btn-sm btn-secondary" onClick={() => setModal('activity')} title="Activity log" aria-label="Activity">
                <History size={14} /> <span className="btn-label">Activity</span>
              </button>
            </>
          )}
          <button className="btn btn-sm btn-secondary" onClick={() => setCallbacksOpen(true)} title="Scheduled callbacks" aria-label="Callbacks">
            <CalendarClock size={14} /> <span className="btn-label">Callbacks</span> {dueCallbacks > 0 && <span className="toolbar-badge due">{dueCallbacks}</span>}
          </button>
          <span ref={toolbarDockRef} className="softphone-dock" />
          <div className="online-users" title={`${onlineUsers.length} online`}>
            <span className="online-dot" />
            {onlineUsers.slice(0, 8).map((ou) => (
              <div key={ou.id} className="user-avatar" title={`${ou.username} (${ou.access || ou.role})`}>
                {String(ou.username || '?')[0].toUpperCase()}
              </div>
            ))}
          </div>
        </div>
      </div>
      <FormatToolbar
        progress={progress}
        style={styleAt(selected.col, selected.row)}
        disabled={!canEdit || !(gridSelection.current || gridSelection.rows.length || gridSelection.columns.length)}
        onPatch={formatSelection}
        onHighlight={highlightSelection}
        onClear={clearSelectionFormat}
      />
      <div className="proto-formulabar">
        <span className="proto-ref">{cellRef(selected.row, selected.col)}</span>
        <span className="proto-fx">fx</span>
        <span className="proto-value">{selectedValue === undefined ? '' : selectedValue}</span>
      </div>


      {findOpen && base && (
        <ServerFindBar
          searchUrl={`${base}/search`}
          headers={headers}
          onJump={(row, col) => goToRow(row, col)}
          onClose={() => setFindOpen(false)}
        />
      )}

      {callbacksOpen && (
        <CallbacksPanel
          spreadsheetId={spreadsheetId}
          sheetId={sheetId}
          headers={headers}
          seed={callbackSeed}
          onClose={() => { setCallbacksOpen(false); setCallbackSeed(null); }}
          onDial={(item) => {
            setCallbacksOpen(false);
            setCallbackSeed(null);
            if (item.row !== null && item.row !== undefined) goToRow(item.row);
            setDialRequest({ number: item.number, row: item.row, at: Date.now() });
          }}
          onChanged={loadCallbacks}
        />
      )}

      {menu && <GridContextMenu x={menu.x} y={menu.y} items={menuItems()} onClose={() => setMenu(null)} />}
      {picker && (
        <GridContextMenu
          x={picker.x}
          y={picker.y}
          items={[
            ...picker.options.map((o) => ({ label: o, onClick: () => writeCells([{ row: picker.row, col: picker.col, value: o }]) })),
            'sep',
            { label: 'Clear', onClick: () => writeCells([{ row: picker.row, col: picker.col, value: '' }]) },
          ]}
          onClose={() => setPicker(null)}
        />
      )}

      {modal === 'comments' && (
        <CommentsModal
          comments={comments}
          cell={modalCell}
          canComment={canEdit}
          user={user}
          onAdd={addComment}
          onDelete={deleteComment}
          onJump={(c) => { setModal(null); goToRow(c.row_index, c.col_index); }}
          onClose={() => setModal(null)}
        />
      )}
      {modal === 'cellHistory' && modalCell && (
        <CellHistoryModal
          spreadsheetId={spreadsheetId}
          sheetId={sheetId}
          cell={modalCell}
          cellName={cellRef(modalCell.row, modalCell.col)}
          columnName={headerTextRef.current[modalCell.col] || ''}
          headers={headers}
          onClose={() => setModal(null)}
        />
      )}
      {modal === 'versions' && (
        <VersionHistoryModal
          spreadsheetId={spreadsheetId}
          sheetId={sheetId}
          sheetName={(sheets.find((t) => t.id === sheetId) || {}).name || ''}
          headers={headers}
          headerNames={headerTextRef.current}
          canRestore={canManage}
          onRestored={(changes, count) => {
            // Show the restored values here at once (others get them live).
            const cells = changes.map((c) => ({ row: c.row, col: c.col, value: c.then ?? '' }));
            cells.forEach((c) => setLocal(c.row, c.col, c.value));
            if (gridRef.current) gridRef.current.updateCells(cells.map((c) => ({ cell: [c.col, c.row] })));
            patchLeads(cells);
            setModal(null);
            flash(`Restored ${count} cell${count === 1 ? '' : 's'} to the earlier version.`);
          }}
          onClose={() => setModal(null)}
        />
      )}
      {modal === 'activity' && <ActivityModal spreadsheetId={spreadsheetId} headers={headers} onClose={() => setModal(null)} />}

      <div className="proto-grid" ref={gridBoxRef}>
        <DataEditor
          ref={gridRef}
          theme={theme}
          columns={columns}
          rows={size ? size.rows : MIN_ROWS}
          getCellContent={getCellContent}
          drawHeader={drawColumnLetter}
          onCellsEdited={onCellsEdited}
          onVisibleRegionChanged={onVisibleRegionChanged}
          gridSelection={gridSelection}
          onGridSelectionChange={onGridSelectionChange}
          onKeyDown={onKeyDown}
          onColumnResize={onColumnResize}
          drawCell={drawCell}
          onPaste={onPaste}
          highlightRegions={copiedRegions}
          onCellClicked={([col, row], e) => { if (optionsFor(col, row)) openPicker(col, row, e.bounds); }}
          onCellActivated={([col, row]) => { openPicker(col, row); }}
          onCellContextMenu={([col, row], e) => openMenu(row, col < 0 ? null : col, e)} // col -1: the row number
          onHeaderContextMenu={(col, e) => openMenu(null, col, e)}
          rowMarkers="clickable-number"
          rangeSelect="multi-rect"
          trailingRowOptions={{ hint: `Add ${ADD_ROWS.toLocaleString()} more rows`, sticky: true, tint: true }}
          onRowAppended={canEdit ? () => { setSize((sz) => (sz ? { ...sz, rows: sz.rows + ADD_ROWS } : sz)); } : undefined}
          getCellsForSelection
          rowHeight={ROW_HEIGHT}
          headerHeight={22}
          width="100%"
          height="100%"
        />
      </div>
      <SheetTabs
        spreadsheetId={spreadsheetId}
        headers={headers}
        sheets={sheets}
        setSheets={setSheets}
        activeSheetId={sheetId}
        setActiveSheetId={setSheetId}
        canEdit={canManage}
        showError={flash}
      />
    </div>
  );
}
