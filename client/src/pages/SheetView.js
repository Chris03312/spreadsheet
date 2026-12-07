import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  DataEditorCore, GridCellKind, CompactSelection, AllCellRenderers, markerCellRenderer, sprites, ImageWindowLoaderImpl,
} from '@glideapps/glide-data-grid';
import '@glideapps/glide-data-grid/dist/index.css';
import { ArrowLeft, CalendarClock, MessageSquare, Clock, History } from 'lucide-react';
import Logo from '../components/Logo';
import FrozenHeaderRow from '../components/sheet/FrozenHeaderRow';
import DropdownPicker from '../components/sheet/DropdownPicker';
import AddRowsBar from '../components/sheet/AddRowsBar';
import { useAuth } from '../AuthContext';
import { connectSocket } from '../lib/socket';
import { colLabel, cellRef, clockTime, shortDate, phoneKey } from '../lib/format';
import { useSheetSoftphone } from '../components/SoftphoneHost';
import LeadQueue from '../components/sheet/LeadQueue';
import CallbacksPanel from '../components/sheet/CallbacksPanel';
import ServerFindBar from '../components/sheet/ServerFindBar';
import FilterMenu from '../components/sheet/FilterMenu';
import { toReal, toView, shownBetween } from '../lib/filterRows';
import { startServerJob } from '../lib/backgroundTasks';
import FormatToolbar from '../components/sheet/FormatToolbar';
import GridContextMenu from '../components/sheet/GridContextMenu';
import SheetTabs from '../components/sheet/SheetTabs';
import CommentsModal from '../components/sheet/CommentsModal';
import CellHistoryModal from '../components/sheet/CellHistoryModal';
import VersionHistoryModal from '../components/sheet/VersionHistoryModal';
import ActivityModal from '../components/sheet/ActivityModal';
import { useConfirm } from '../components/ConfirmDialog';
import { cellLook, displayValue, applyPatch, applyRemote, HIGHLIGHT_FALLBACK, fontPx, fontStack } from '../lib/sheetStyles';
import { sharedLine, lineShares } from '../lib/borders';
import { jumpEdge } from '../lib/gridJump';
import { SkeletonText } from '../components/Skeleton';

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
const ROW_HEIGHT = 19; // the app's 90% scale (was 21)
const HEADER_HEIGHT = 22; // the column letters
const ADD_BAR_HEIGHT = 40; // the "Add [1000] more rows" row under the last row
// Other people's selected cells: one colour each (picked by user id), like Google Sheets.
// Paint format helpers: a patch that turns any cell's formatting into `style`'s,
// and a key telling whether the selection moved.
const PAINT_KEYS = ['ff', 'fs', 'un', 'cl', 'ht', 'vt', 'tb', 'ct'];
const patchFromStyle = (style) => {
  const s = style || {};
  const x = s.extra || {};
  return {
    bold: !!s.bold, italic: !!s.italic, color: s.color || null, background: s.background || null,
    extra: Object.fromEntries(PAINT_KEYS.map((k) => [k, x[k] ?? null])),
  };
};
const selectionKey = (sel) => (sel && sel.current ? JSON.stringify(sel.current.range) : '');
const CURSOR_COLORS = ['#e8710a', '#9334e6', '#188038', '#d93025', '#e52592', '#12b5cb', '#b06000', '#3f51b5'];
const PLAIN_NUMBER = /^-?(?:0|[1-9][0-9]{0,14})(?:[.][0-9]+)?$/;
// Column names are compared without regard to capitals or spacing.
const DEFAULT_OUTCOMES = ['Completed', 'Callback', 'No Answer', 'Busy', 'Wrong Number', 'Refused'];
const headerKey = (v) => String(v ?? '').replace(/[\s ]+/g, ' ').trim().toLowerCase();
const EMPTY_SELECTION = { columns: CompactSelection.empty(), rows: CompactSelection.empty() };
const CALLED_ROW_THEME = { bgCell: '#e6f4ea' }; // phone cells of rows with call history
const MAX_FORMAT_CELLS = 20000; // one formatting change at most (a whole column of a big tab is more)
const MAX_PASTE_CELLS = 20000; // one paste at most (one save request)
const MAX_EDIT_CELLS = 100000; // one Delete at most (one save request, one undo step)
const UNDO_LIMIT = 50; // your own last changes, this tab only

const ROW_LINE = '#e2e3e3';
// Glide paints its column lines over the cells, through the middle of their borders: it keeps only
// the one beside the row numbers; drawCell and drawColumnLetter draw the others.
const glideColumnLine = (col) => col === 0;
const imageLoader = new ImageWindowLoaderImpl(); // DataEditorCore needs one

const theme = {
  accentColor: '#1a73e8',
  accentLight: 'rgba(26, 115, 232, 0.12)',
  borderColor: '#e2e3e3',
  // Row lines are drawn per cell in drawCell instead, so merged rows can skip them.
  horizontalBorderColor: 'transparent',
  bgHeader: '#f8f9fa',
  bgHeaderHasFocus: '#d3e3fd',
  bgHeaderHovered: '#eef0f2',
  textHeader: '#444746',
  textHeaderSelected: '#0b57d0',
  fontFamily: fontStack(),
  baseFontStyle: `${fontPx()}px`,
  headerFontStyle: '12px',
  cellHorizontalPadding: 6,
  editorFontSize: `${fontPx()}px`, // typing looks like the cell's own text
};

export default function SheetView() {
  const { id } = useParams();
  // ?sheet=&row=&col= (Admin → Activity → Open): land on that tab and cell once it has loaded.
  const [searchParams] = useSearchParams();
  const spotRef = useRef(null);
  if (spotRef.current === null) {
    const n = (k) => (searchParams.has(k) ? Number(searchParams.get(k)) : NaN);
    spotRef.current = Number.isInteger(n('sheet')) ? { sheet: n('sheet'), row: n('row'), col: n('col') } : false;
  }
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
  // Shared filter of this tab (config.filter, null = off) and the real rows it
  // shows (null = every row). The grid works in rows as shown ("view rows");
  // lib/filterRows.js turns them into real rows and back.
  const [filter, setFilter] = useState(null);
  const [shownRows, setShownRows] = useState(null);
  const shownRef = useRef(null);
  shownRef.current = shownRows;
  const [filterMenu, setFilterMenu] = useState(null); // { col, x, y }
  const filterRef = useRef(null);
  filterRef.current = filter;
  // Copied cells get a dashed outline (like Excel) until Esc or the next edit.
  const [copiedRegions, setCopiedRegions] = useState(undefined);
  const selectionRef = useRef(gridSelection);
  selectionRef.current = gridSelection;
  const selected = gridSelection.current ? { col: gridSelection.current.cell[0], row: Math.max(0, toReal(shownRows, gridSelection.current.cell[1])) } : { row: 0, col: 0 };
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

  // glideRef is the grid itself (view rows); gridRef wraps it so the rest of the
  // page keeps using real rows (rows hidden by the filter are skipped).
  const glideRef = useRef(null);
  const gridRef = useRef(null);
  if (!gridRef.current) {
    gridRef.current = {
      updateCells: (list) => {
        const g = glideRef.current;
        if (!g) return;
        const out = [];
        list.forEach(({ cell: [c, r] }) => { const v = toView(shownRef.current, r); if (v >= 0) out.push({ cell: [c, v] }); });
        // The cells around them draw part of a shared border (drawCell): redraw those on screen too.
        const s = visibleRef.current;
        const done = new Set(out.map(({ cell }) => cell.join()));
        out.slice().forEach(({ cell: [c, v] }) => [[c - 1, v], [c + 1, v], [c, v - 1], [c, v + 1]].forEach((n) => {
          if (n[0] < Math.max(0, s.x) || n[0] > s.x + s.width || n[1] < Math.max(0, s.y) || n[1] > s.y + s.height || done.has(n.join())) return;
          if (n[0] >= (sizeRef.current ? sizeRef.current.cols : 0)) return;
          done.add(n.join());
          out.push({ cell: n });
        }));
        if (out.length) g.updateCells(out);
        remeasureRef.current(new Set(list.map(({ cell: [, r] }) => Math.floor(r / PAGE))));
      },
      getBounds: (c, r) => {
        const v = toView(shownRef.current, r);
        return glideRef.current && v >= 0 ? glideRef.current.getBounds(c, v) : undefined;
      },
    };
  }
  const gridBoxRef = useRef(null);
  const toolbarDockRef = useRef(null); // where the minimized softphone docks
  // pageIndex -> array of row arrays (row arrays hold strings; holes are empty cells).
  const pagesRef = useRef(new Map());
  // pageIndex -> Map('row:col' -> style), loaded and dropped with its page.
  const stylesRef = useRef(new Map());
  const colStylesRef = useRef(new Map()); // col -> whole-column format (rows below the header)
  // Merged cells from an Excel import: 'row:col' -> { r, c, rs, cs } for every cell they cover.
  const [merges, setMerges] = useState(() => new Map());
  const mergesRef = useRef(merges);
  mergesRef.current = merges;
  // Rows with wrapped text grow to fit it, like Google Sheets: real row -> px, only rows
  // taller than ROW_HEIGHT. Re-measured per page when its cells or formats change.
  const heightsRef = useRef(new Map());
  const [rowsLayout, setRowsLayout] = useState(0); // bumped when a row's height changes
  const remeasureRef = useRef(() => {}); // (pages | 'all'), set further down
  const fileHeightsRef = useRef(new Map()); // real row -> px, the heights set in the uploaded Excel file
  const saveWidthsTimer = useRef(null);
  // [{ cells: [{ row, col, before, after }] }] for values, or { label, undo(), redo() }
  // for other changes (formatting, merges, filter, inserted rows); undo/redo resolve to true when done.
  const undoRef = useRef([]);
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
  // Editor. Off (View only): every control shows but is greyed out; they look and
  // call, and only the softphone fills the row.
  const canType = canEdit && agentCan('edit_cells');
  const canRows = canManage || (access === 'agent' && canType && (user.can || {}).insert_delete_rows === true);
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
      const asked = spotRef.current && list.find((t) => t.id === spotRef.current.sheet && !t.hidden);
      const first = asked || list.find((t) => !t.hidden) || list[0];
      setSheetId((cur) => cur || (first && first.id));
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
    const cells = [];
    for (let vr = v.y; vr < v.y + v.height; vr += 1) {
      const r = toReal(shownRef.current, vr);
      // One row past the page's ends too: it shares a border with the page.
      if (r < 0 || (Math.floor((r + 1) / PAGE) !== page && Math.floor(Math.max(0, r - 1) / PAGE) !== page)) continue;
      for (let c = v.x; c < v.x + v.width; c += 1) cells.push({ cell: [c, vr] });
    }
    if (cells.length && glideRef.current) glideRef.current.updateCells(cells);
    remeasureRef.current(new Set([page]));
  }, []);

  const redrawLoaded = useCallback(() => {
    pagesRef.current.forEach((_, p) => redrawPage(p));
    setPagesVersion((v) => v + 1); // toolbar buttons reflect it
  }, [redrawPage]);

  // Merged cells: 'row:col' -> { r, c, rs, cs } for every cell they cover.
  const applyMerges = useCallback((list) => {
    const map = new Map();
    (list || []).forEach((m) => {
      for (let r = m.r; r < m.r + m.rs; r += 1) for (let c = m.c; c < m.c + m.cs; c += 1) map.set(`${r}:${c}`, m);
    });
    setMerges(map);
    // A merge reaching past the last row with data (a template's lower boxes): show its rows too.
    const end = Math.max(0, ...(list || []).map((m) => m.r + m.rs));
    setSize((sz) => (sz && end > sz.rows ? { ...sz, rows: end } : sz));
  }, []);
  const loadMerges = useCallback((sheetBase) => {
    fetch(`${sheetBase}/config`, { headers }).then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (!d || baseRef.current !== sheetBase) return;
      applyMerges(Array.isArray(d.merges) ? d.merges : []);
      setFilter(d.filter && typeof d.filter === 'object' ? d.filter : null);
    }).catch(() => {});
  }, [headers, applyMerges]);

  const loadShown = useCallback((sheetBase) => {
    fetch(`${sheetBase}/filter-rows`, { headers }).then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (!d || baseRef.current !== sheetBase) return;
      setShownRows(Array.isArray(d.rows) ? d.rows : null);
      setGridSelection(EMPTY_SELECTION); // rows on screen changed under the selection
    }).catch(() => {});
  }, [headers]);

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
          // The grid ends at the last row with data (then "Add 1,000 more rows"), like Google Sheets;
          // rows added with that button stay; an empty tab starts with MIN_ROWS blank rows.
          const total = Number(data.total_rows) || 0;
          // at least 1,000 rows (empty ones to type in, like a new Google sheet); more only when the tab has more
          const mergeEnd = Math.max(0, ...[...mergesRef.current.values()].map((m) => m.r + m.rs)); // merges loaded first
          const rowsTotal = page === 0 ? Math.max(total, MIN_ROWS, mergeEnd, s && s.rows > s.dataRows ? s.rows : 0) : (s ? s.rows : MIN_ROWS);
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
    const pages = new Set();
    for (let vr = range.y; vr <= range.y + range.height; vr += 1) {
      const r = toReal(shownRef.current, vr);
      if (r >= 0) pages.add(Math.floor(r / PAGE));
    }
    if (!pages.size) pages.add(Math.floor(range.y / PAGE));
    const first = Math.min(...pages);
    const last = Math.max(...pages);
    loadingRef.current.forEach((c, p) => {
      if (p < first - 1 || p > last + 1) { c.abort(); loadingRef.current.delete(p); }
    });
    clearTimeout(scrollTimer.current);
    scrollTimer.current = setTimeout(() => {
      pages.forEach((p) => loadPage(p, baseRef.current));
      if (first > 0) loadPage(first - 1, baseRef.current);
      loadPage(last + 1, baseRef.current);
    }, 80);
    lastScrollRef.current = Date.now();
    requestAnimationFrame(() => refreshFrozenRef.current());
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
        const start = Math.floor(Math.max(0, toReal(shownRef.current, visibleRef.current.y)) / PAGE);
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

  // Column widths and row heights; the heights are applied here (again after rows move).
  const loadLayout = useCallback((sheetBase) => fetch(`${sheetBase}/layout`, { headers }).then((r) => (r.ok ? r.json() : null)).then((d) => {
    if (!d || baseRef.current !== sheetBase) return null;
    fileHeightsRef.current = new Map(Object.entries(d.rowHeights || {}).map(([r, h]) => [Number(r), h]));
    setRowsLayout((v) => v + 1);
    return d;
  }).catch(() => null), [headers]);

  // New tab: start empty, fetch the first page (it carries the row count) and the queue.
  useEffect(() => {
    if (!base) return undefined;
    baseRef.current = base;
    pagesRef.current = new Map();
    stylesRef.current = new Map();
    heightsRef.current = new Map();
    loadingRef.current.forEach((c) => c.abort());
    loadingRef.current = new Map();
    headerByColRef.current = {};
    headerTextRef.current = {};
    setWidths({});
    fileHeightsRef.current = new Map();
    setRowsLayout((v) => v + 1);
    loadLayout(base).then((d) => { if (d) setWidths(d.colWidths || {}); });
    colStylesRef.current = new Map();
    loadColumnStyles(base);
    setMerges(new Map());
    setFilter(null);
    setShownRows(null);
    setFilterMenu(null);
    loadMerges(base);
    loadShown(base);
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
  }, [base, headers, spreadsheetId, sheetId, loadPage, loadLeads, loadCallLogRows, loadCallbacks, loadColumnStyles, loadMerges, loadShown]);

  // A call just ended: refresh the call-history markers.
  useEffect(() => { if (lastCallEnded) loadCallLogRows(); }, [lastCallEnded, loadCallLogRows]);

  // ---- Live updates (one connection for the grid and the softphone) ----

  // The handlers read the latest callbacks through a ref, so switching tabs
  // never reconnects (a reconnect mid-call would drop the softphone's events).
  const live = useRef({});
  live.current = { redrawPage, patchLeads, loadPage, loadLeads, styleAt, sheetId, spreadsheetId, navigate, applyColumnChange, loadMerges, loadShown, formatShortcut: () => {}, undo: () => {}, refreshShown: () => {} };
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
    s.on('sheet-reload', () => { if (baseRef.current) { live.current.refreshShown(); live.current.loadMerges(baseRef.current); live.current.loadShown(baseRef.current); } });
    s.on('filter-changed', (d) => {
      if (d.sheetId !== live.current.sheetId || !baseRef.current) return;
      live.current.loadMerges(baseRef.current); // brings the filter itself
      live.current.loadShown(baseRef.current);
    });
    // An admin moved this spreadsheet to the Trash: everyone in it goes back to the list.
    s.on('spreadsheet-trashed', (d) => {
      if (Number(d.spreadsheetId) !== Number(live.current.spreadsheetId)) return;
      live.current.navigate('/', { replace: true, state: { notice: `${d.by || 'An admin'} moved the spreadsheet you had open to the Trash.` } });
    });
    s.on('merges-changed', (d) => { if (d.sheetId === live.current.sheetId && baseRef.current) live.current.loadMerges(baseRef.current); });
    return () => s.disconnect();
  }, [token]);

  // Tabs added, renamed, coloured, hidden or deleted by someone else: reload the
  // tab list in place; if our tab is gone or hidden, move to the first visible one.
  useEffect(() => {
    if (!socket) return undefined;
    const reloadTabs = () => fetch(`/api/spreadsheets/${spreadsheetId}/sheets`, { headers }).then((r) => r.json()).then((list) => {
      if (!Array.isArray(list)) return;
      setSheets(list);
      setSheetId((cur) => {
        const tab = list.find((t) => t.id === cur);
        if (tab && !tab.hidden) return cur;
        const first = list.find((t) => !t.hidden);
        return first ? first.id : cur;
      });
    }).catch(() => {});
    socket.on('sheets-changed', reloadTabs);
    return () => socket.off('sheets-changed', reloadTabs);
  }, [socket, spreadsheetId, headers]);

  useEffect(() => {
    if (!socket || !sheetId) return undefined;
    const join = () => socket.emit('join-spreadsheet', { spreadsheetId, sheetId });
    if (socket.connected) join();
    socket.on('connect', join);
    return () => socket.off('connect', join);
  }, [socket, sheetId, spreadsheetId]);

  // Tell the others which cell this person has selected (shown to them as a coloured box).
  const cursorCell = gridSelection.current ? gridSelection.current.cell : null;
  const cursorCol = cursorCell ? cursorCell[0] : -1;
  const cursorRow = cursorCell ? toReal(shownRows, cursorCell[1]) : -1;
  useEffect(() => {
    if (!socket || !sheetId || cursorRow < 0 || cursorCol < 0) return undefined;
    const t = setTimeout(() => socket.emit('cursor-move', { row: cursorRow, col: cursorCol }), 150);
    return () => clearTimeout(t);
  }, [socket, sheetId, cursorRow, cursorCol]);
  const remoteCursors = useMemo(() => onlineUsers
    .filter((u) => u.id !== user.id && u.cursor)
    .map((u) => ({ ...u.cursor, name: u.full_name || u.username, color: CURSOR_COLORS[Math.abs(u.id) % CURSOR_COLORS.length] })), [onlineUsers, user.id]);
  const cursorTagsRef = useRef(new Map()); // 'row:col' -> { name, color }, drawn by drawCell
  cursorTagsRef.current = new Map(remoteCursors.map((c) => [`${c.row}:${c.col}`, c]));
  const highlights = useMemo(() => {
    const regions = remoteCursors
      .map((c) => ({ c, v: toView(shownRows, c.row) }))
      .filter(({ v }) => v >= 0)
      .map(({ c, v }) => ({ color: `${c.color}1f`, range: { x: c.col, y: v, width: 1, height: 1 }, style: 'solid' }));
    return regions.length || copiedRegions ? [...(copiedRegions || []), ...regions] : undefined;
  }, [remoteCursors, shownRows, copiedRegions]);

  // "Add [n] more rows at the bottom" (AddRowsBar): adds rows, undoable.
  const addRows = (n) => {
    const from = sizeRef.current ? sizeRef.current.rows : 0;
    const grow = (rows) => setSize((sz) => (sz ? { ...sz, rows } : sz));
    grow(from + n);
    flash(`Added ${n.toLocaleString()} rows at the bottom.`);
    pushUndo({
      label: 'Add rows',
      // Undo only while the added rows are still empty, so it never hides typed data.
      undo: () => {
        if (rowsHaveData(from, from + n)) { flash('Those rows have data now, so they stay.'); return false; }
        grow(from);
        flash('Undone');
        return true;
      },
      redo: () => { grow(from + n); flash('Redone'); return true; },
    });
  };

  // Whether any loaded row in [from, to) holds a value (rows added with "Add more rows").
  const rowsHaveData = (from, to) => {
    for (let p = Math.floor(from / PAGE); p <= Math.floor((to - 1) / PAGE); p += 1) {
      const rows = pagesRef.current.get(p);
      if (!rows) continue;
      for (let i = 0; i < rows.length; i += 1) {
        const r = p * PAGE + i;
        if (r >= from && r < to && rows[i] && rows[i].some((v) => v !== undefined && v !== null && String(v) !== '')) return true;
      }
    }
    return false;
  };

  const pushUndo = (step) => {
    undoRef.current = [...undoRef.current.slice(-(UNDO_LIMIT - 1)), step];
    redoRef.current = [];
  };

  // ---- Writing cells (typing, softphone times, stamps) ----

  // source: how the edit was made (typed, paste, cut, fill, undo…), shown in Admin → Activity.
  const writeCells = useCallback(async (cells, { record = true, source = null } = {}) => {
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
        body: JSON.stringify({ source, cells: cells.map((c) => ({ row_index: c.row, col_index: c.col, value: c.value })) }),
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
      .map((i) => ({ row: toReal(shownRef.current, i.location[1]), col: i.location[0], value: i.value.data }))
      .filter((c) => c.row >= 0)
      // Agents can't change the header row; skip it so the rest still saves.
      .filter((c) => !(access === 'agent' && c.row === 0))
      .filter((c) => (valueAt(c.col, c.row) ?? '') !== c.value); // already empty: nothing to save
    if (cells.length > MAX_EDIT_CELLS) {
      flash(`Delete at most ${MAX_EDIT_CELLS.toLocaleString()} cells at once.`);
      return true;
    }
    // Ctrl+X empties the cells right after the browser's cut event; Delete empties without one.
    const source = cells.every((c) => c.value === '') ? (Date.now() - cutAtRef.current < 1000 ? 'cut' : 'cleared') : cells.length > 1 ? 'fill' : 'typed';
    if (cells.length) writeCells(cells, { source });
    return true; // saved here; the grid shouldn't also send them one by one
  }, [access, canType, valueAt, writeCells, flash]);

  // Softphone writes dialing/talk/end times and the outcome into the row.
  const onSaveTimeToCell = useCallback((row, col, value) => {
    if (canEdit && row !== null && row !== undefined) writeCells([{ row, col, value }], { source: 'softphone' });
  }, [canEdit, writeCells]);

  // The end-of-call form fills several mapped columns at once.
  const onSaveCells = useCallback((row, cells) => {
    if (!canEdit || row === null || row === undefined || !cells.length) return;
    writeCells(cells.map(({ col, value }) => ({ row, col, value })), { source: 'softphone' });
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
    const row = toReal(shownRef.current, e.location[1]);
    e.cancel();
    if (col < 0) return;
    if (!canType || row < 1) return;
    if (!e.shiftKey) { writeCells([{ row, col, value: shortDate() }], { source: 'date' }); return; }
    const header = headerByColRef.current[col] || '';
    if (!((callColumns || {}).timeShortcut || []).some((f) => header.includes(f))) {
      flash('Ctrl+Shift+; only fills the time columns set in Admin → Call Settings.');
      return;
    }
    writeCells([{ row, col, value: clockTime() }], { source: 'time' });
  }, [canType, callColumns, writeCells, flash]);

  // The grid's cell editor ignores Up/Down. Like Google Sheets, they save the cell
  // and move. We save it ourselves, close the editor (Escape: no second save) and
  // select the target once it has closed; presses meanwhile add up instead of racing.
  const editedRef = useRef(null);
  editedRef.current = onCellsEdited;
  const arrowMoveRef = useRef(null); // { col, row } while the editor is closing
  useEffect(() => {
    const onKey = (e) => {
      if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      const dy = e.key === 'ArrowDown' ? 1 : -1;
      const pending = arrowMoveRef.current;
      if (pending) { e.preventDefault(); e.stopPropagation(); pending.row = Math.max(0, pending.row + dy); return; }
      const box = e.target && e.target.closest && e.target.closest('.gdg-clip-region');
      if (!box || e.target.tagName !== 'TEXTAREA' || e.target.value.includes('\n')) return; // multi-line text: arrows move the caret
      const cur = selectionRef.current && selectionRef.current.current;
      if (!cur) return;
      e.preventDefault();
      e.stopPropagation();
      const [col, row] = cur.cell;
      const text = e.target.value;
      editedRef.current([{ location: [col, row], value: { kind: GridCellKind.Text, data: text, displayData: text, allowOverlay: true } }]);
      const move = { col, row: Math.max(0, row + dy) };
      arrowMoveRef.current = move;
      e.target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
      let tries = 0;
      const select = () => {
        if (document.querySelector('.gdg-clip-region textarea') && tries < 30) { tries += 1; requestAnimationFrame(select); return; }
        arrowMoveRef.current = null;
        const last = shownRef.current ? shownRef.current.length - 1 : Infinity;
        const y = Math.min(move.row, last);
        setGridSelection({ ...EMPTY_SELECTION, current: { cell: [move.col, y], range: { x: move.col, y, width: 1, height: 1 }, rangeStack: [] } });
      };
      requestAnimationFrame(select);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'f') { e.preventDefault(); setFindOpen(true); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // When the last Ctrl+X happened: the grid then empties the cells (onCellsEdited says "cut").
  const cutAtRef = useRef(0);
  useEffect(() => {
    const onCut = () => { cutAtRef.current = Date.now(); };
    window.addEventListener('cut', onCut, true);
    return () => window.removeEventListener('cut', onCut, true);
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

  // A click (or arrow key) on a merged cell selects the whole merge, like Google Sheets;
  // an arrow key from a selected merge moves past its far edge, not into it.
  const selectWholeMerge = (sel, prev) => {
    const cur = sel.current;
    if (!cur || cur.range.height !== 1 || (cur.rangeStack || []).length) return sel;
    const shown = shownRef.current;
    const mergeAt = (c, v) => { const r = toReal(shown, v); const m = r >= 0 && mergesRef.current.get(`${r}:${c}`); return m && (m.rs > 1 || m.cs > 1) ? m : null; };
    // One cell, or the grid's own widening of a click to a merge's columns (Glide spans).
    const clicked = mergeAt(cur.cell[0], cur.cell[1]);
    if (cur.range.width !== 1 && !(clicked && cur.range.x === clicked.c && cur.range.width === clicked.cs)) return sel;
    const select = (cell, m) => {
      if (!m) return { ...sel, current: { ...cur, cell, range: { x: cell[0], y: cell[1], width: 1, height: 1 } } };
      const block = shownBetween(shown, m.r, m.r + m.rs);
      if (!block.count) return sel;
      return { ...sel, current: { ...cur, cell: [m.c, block.first], range: { x: m.c, y: block.first, width: m.cs, height: block.count } } };
    };
    let [c, v] = cur.cell;
    const m = mergeAt(c, v);
    if (!m) return sel;
    const was = prev && prev.current;
    const block = shownBetween(shown, m.r, m.r + m.rs);
    if (was && was.range.x === m.c && was.range.y === block.first && was.range.width === m.cs && was.range.height === block.count) {
      // moved inside the merge that was selected: go past it instead
      if (v > was.cell[1]) v = block.first + block.count;
      else if (c > was.cell[0]) c = m.c + m.cs;
      else return select(cur.cell, m);
      if (c >= columnsRef.current.length || v >= (shown ? shown.length : sizeRef.current ? sizeRef.current.rows : 0)) return select(cur.cell, m);
      return select([c, v], mergeAt(c, v));
    }
    return select(cur.cell, m);
  };
  const onGridSelectionChange = useCallback((picked) => {
    const sel = selectWholeMerge(picked, selectionRef.current);
    setGridSelection(sel);
    if (sel.current && sel.current.cell[1] > 0) {
      // A cell scrolled to the top edge would sit under the frozen row 1: scroll it out.
      requestAnimationFrame(() => {
        const box = gridBoxRef.current;
        const scroller = box && box.querySelector('.dvn-scroller');
        const b = glideRef.current && glideRef.current.getBounds(sel.current.cell[0], sel.current.cell[1]);
        if (!scroller || !b || scroller.scrollTop <= 0) return;
        const hidden = box.getBoundingClientRect().top + (HEADER_HEIGHT + rowTopRef.current(1)) * zoomRef.current - b.y;
        if (hidden > 0) scroller.scrollTop -= hidden / zoomRef.current;
      });
    }
    const row = sel.current ? toReal(shownRef.current, sel.current.cell[1]) : null;
    if (row > 0) setSelectedRowForCall((prev) => (prev === row ? prev : row));
  }, []);

  const goToRow = useCallback((realRowNo, col = 0) => {
    setSelectedRowForCall(realRowNo);
    const row = toView(shownRef.current, realRowNo);
    if (row < 0) { setStatus(`Row ${realRowNo + 1} is hidden by the filter.`); return; }
    // Scroll first (row tops are known: rowTopRef), select once the grid has caught up:
    // selecting an off-screen cell makes Glide scroll by a relative amount from
    // stale bounds, which overshoots to the bottom on big sheets.
    const scroller = gridBoxRef.current && gridBoxRef.current.querySelector('.dvn-scroller');
    if (scroller) scroller.scrollTop = Math.max(0, rowTopRef.current(row) - scroller.clientHeight / 2);
    const select = () => setGridSelection({ ...EMPTY_SELECTION, current: { cell: [col, row], range: { x: col, y: row, width: 1, height: 1 }, rangeStack: [] } });
    requestAnimationFrame(() => requestAnimationFrame(select));
  }, []);

  // Keep the open tab in the address (?sheet=), so a refresh comes back to it.
  useEffect(() => {
    if (!sheetId) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get('sheet') === String(sheetId) && !url.searchParams.has('row')) return;
    url.search = `?sheet=${sheetId}`;
    window.history.replaceState(window.history.state, '', url);
  }, [sheetId]);

  // Opened at a cell (see spotRef): go there once its tab's size is known.
  useEffect(() => {
    const spot = spotRef.current;
    if (!spot || !size || sheetId !== spot.sheet) return;
    spotRef.current = false;
    if (Number.isInteger(spot.row) && spot.row >= 0) goToRow(spot.row, Number.isInteger(spot.col) && spot.col >= 0 ? spot.col : 0);
  }, [size, sheetId, goToRow]);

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
  // Toolbar Merge menu: the selected ranges, as on screen.
  const mergeSelection = async (kind) => {
    const sel = gridSelection.current;
    if (!sel) { flash('Select the cells to merge first.'); return; }
    const ranges = [sel.range, ...(sel.rangeStack || [])].map((g) => {
      const r0 = toReal(shownRef.current, g.y);
      let gap = false;
      for (let i = 1; i < g.height && !gap; i += 1) gap = toReal(shownRef.current, g.y + i) !== r0 + i;
      return { r: r0, c: g.x, rs: g.height, cs: g.width, gap };
    });
    if (ranges.some((g) => g.gap || g.r < 0)) { flash('Those rows aren’t next to each other while filtered or sorted. Turn the filter off to merge them.'); return; }
    if (kind !== 'unmerge' && ranges.every((g) => g.rs * g.cs < 2)) { flash('Select two or more cells to merge.'); return; }
    const clean = ranges.map(({ r, c, rs, cs }) => ({ r, c, rs, cs }));
    const touching = (list) => list.filter((m) => clean.some((g) => m.r < g.r + g.rs && g.r < m.r + m.rs && m.c < g.c + g.cs && g.c < m.c + m.cs));
    const before = touching([...new Set(merges.values())]);
    const after = await sendMerges({ kind, ranges: clean }, kind === 'unmerge' ? 'Unmerged' : 'Merged');
    if (!after) return;
    const now = touching(after);
    pushUndo({
      label: 'merge',
      undo: async () => !!(await sendMerges({ kind: 'restore', ranges: clean, merges: before }, 'Undone')),
      redo: async () => !!(await sendMerges({ kind: 'restore', ranges: clean, merges: now }, 'Redone')),
    });
  };

  // Saves a merge change; resolves to every merge of the tab afterwards, or null.
  const sendMerges = async (body, doneMsg) => {
    flash('Saving…');
    try {
      const res = await fetch(`${baseRef.current}/merges`, {
        method: 'PUT',
        headers: socketRef.current && socketRef.current.id ? { ...headers, 'X-Socket-Id': socketRef.current.id } : headers,
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not merge those cells.');
      applyMerges(data.merges);
      flash(doneMsg);
      return data.merges;
    } catch (err) {
      flash(err.message);
      return null;
    }
  };

  // Filter: one per tab, shared with everyone in it.
  const saveFilter = async (next, doneMsg, record = true) => {
    const before = filter;
    flash('Filtering…');
    try {
      const res = await fetch(`${baseRef.current}/filter`, {
        method: 'PUT',
        headers: socketRef.current && socketRef.current.id ? { ...headers, 'X-Socket-Id': socketRef.current.id } : headers,
        body: JSON.stringify({ filter: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not change the filter.');
      setFilter(data.filter);
      loadShown(baseRef.current);
      flash(doneMsg);
      if (record) {
        pushUndo({
          label: 'filter',
          undo: () => saveFilter(before, 'Undone', false),
          redo: () => saveFilter(data.filter, 'Redone', false),
        });
      }
      return true;
    } catch (err) {
      flash(err.message);
      return false;
    }
  };
  const applyFilterRef = useRef(null);
  const onFilterApply = useCallback((col, criterion) => applyFilterRef.current(col, criterion), []);
  const sortFilterRef = useRef(null);
  const onFilterSort = useCallback((sort) => sortFilterRef.current(sort), []);
  const closeFilterMenu = useCallback(() => setFilterMenu(null), []);
  const toggleFilter = () => {
    setFilterMenu(null);
    saveFilter(filter ? null : { cols: {} }, filter ? 'Filter off' : 'Filter on: use the buttons in row 1');
  };
  const applyColumnFilter = (col, criterion) => {
    setFilterMenu(null);
    const cols = { ...((filter && filter.cols) || {}) };
    if (criterion) cols[col] = criterion; else delete cols[col];
    saveFilter({ ...(filter || {}), cols }, 'Filtered');
  };
  applyFilterRef.current = applyColumnFilter;
  // sort: { col, by, dir, color? } or null; only the order shown changes, for everyone.
  sortFilterRef.current = (sort) => {
    const next = { cols: (filter && filter.cols) || {} };
    if (sort) next.sort = sort;
    saveFilter(next, sort ? 'Sorted' : 'Sort removed');
  };

  const selectedCells = () => {
    const cols = size ? size.cols : MIN_COLS;
    const rowsTotal = size ? size.rows : MIN_ROWS;
    let rows;
    let colList;
    if (gridSelection.rows && gridSelection.rows.length) {
      rows = gridSelection.rows.toArray().map((r) => toReal(shownRows, r)).filter((r) => r >= 0);
      colList = Array.from({ length: cols }, (_, c) => c);
    } else if (gridSelection.columns && gridSelection.columns.length) {
      rows = shownRows ? shownRows.slice() : Array.from({ length: rowsTotal }, (_, r) => r);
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
        for (let vr = y; vr < y + height; vr += 1) {
          const row = toReal(shownRows, vr);
          if (row < 0 || !pagesRef.current.has(Math.floor(row / PAGE))) continue;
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
    if (!cells.length || !canType) return;
    const before = cells.map((c) => ownStyleAt(c.col, c.row) || null);
    const after = cells.map((c, i) => nextOf(before[i], i));
    cells.forEach((c, i) => setLocalStyle(c.row, c.col, after[i]));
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
      pushUndo({
        label: 'format',
        undo: () => restoreStyles(cells, before, 'Undone'),
        redo: () => restoreStyles(cells, after, 'Redone'),
      });
    } catch (err) {
      cells.forEach((c, i) => setLocalStyle(c.row, c.col, before[i]));
      if (gridRef.current) gridRef.current.updateCells(cells.map((c) => ({ cell: [c.col, c.row] })));
      setPagesVersion((v) => v + 1);
      flash(err.message || failMsg);
    }
  };

  // Undo/redo of formatting: puts every cell back to exactly `styles` (null = no formatting).
  const restoreStyles = async (cells, styles, doneMsg) => {
    if (cells.some((c) => !pagesRef.current.has(Math.floor(c.row / PAGE)))) {
      flash('Scroll back to those rows to undo that change.');
      return false;
    }
    const send = (path, method, body) => fetch(`${baseRef.current}/${path}`, {
      method,
      headers: socketRef.current && socketRef.current.id ? { ...headers, 'X-Socket-Id': socketRef.current.id } : headers,
      body: JSON.stringify(body),
    }).then(async (r) => { if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Not saved.'); });
    const at = (c) => ({ row_index: c.row, col_index: c.col });
    const bare = [];
    const styled = [];
    cells.forEach((c, i) => (styles[i] ? styled : bare).push([c, styles[i]]));
    try {
      flash('Saving…');
      if (bare.length) await send('styles', 'DELETE', { cells: bare.map(([c]) => at(c)) });
      if (styled.length) {
        await send('styles', 'PUT', {
          styles: styled.map(([c, st]) => ({ ...at(c), bold: !!st.bold, italic: !!st.italic, color: st.color || null, background: st.background || null, extra: st.extra || null })),
        });
        const groups = new Map(); // highlight colour (or 'off') -> cells
        styled.forEach(([c, st]) => {
          const key = st.highlighted ? st.highlight_color || HIGHLIGHT_FALLBACK : 'off';
          groups.set(key, [...(groups.get(key) || []), at(c)]);
        });
        for (const [key, list] of groups) {
          // eslint-disable-next-line no-await-in-loop
          await send('highlight', 'PUT', { cells: list, highlighted: key !== 'off', color: key === 'off' ? null : key });
        }
      }
      cells.forEach((c, i) => setLocalStyle(c.row, c.col, styles[i]));
      if (gridRef.current) gridRef.current.updateCells(cells.map((c) => ({ cell: [c.col, c.row] })));
      setPagesVersion((v) => v + 1);
      flash(doneMsg);
      return true;
    } catch (err) {
      flash(err.message);
      return false;
    }
  };

  // Whole columns selected (letters clicked): one request, any number of rows.
  const saveColumnFormat = async (patch) => {
    if (!canType) return;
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
    saveCellPatches(selectedCells(), () => patch);
  };
  // One patch per cell (patchOf(cell, i)), saved and undoable like any formatting.
  const saveCellPatches = (cells, patchOf) => {
    const next = cells.map((c, i) => applyPatch(styleAt(c.col, c.row), patchOf(c, i)));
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

  // Paint format: the copied cell's whole formatting, applied to the next cells
  // selected (when the mouse is released, so a dragged range gets it all).
  const [menusHidden, setMenusHidden] = useState(false);
  // Zoom (toolbar's 100% ▾), like Google Sheets: the grid is scaled with CSS. Glide maps
  // clicks and getBounds through the scale; overlays convert grid px to screen px (zoomRef).
  const [zoom, setZoom] = useState(() => { const z = Number(localStorage.getItem('sheetZoom')); return z >= 0.5 && z <= 2 ? z : 1; });
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const changeZoom = (z) => { setZoom(z); localStorage.setItem('sheetZoom', String(z)); requestAnimationFrame(() => refreshFrozenRef.current()); }; // the toolbar's ^ button, like Google Sheets
  const [paintFrom, setPaintFrom] = useState(null); // { patch, key } or null
  const paintRef = useRef(null);
  paintRef.current = { paintFrom, apply: (patch) => formatSelection(patch), key: selectionKey(gridSelection) };
  useEffect(() => {
    if (!paintFrom) return undefined;
    const done = () => requestAnimationFrame(() => {
      const cur = paintRef.current;
      if (!cur.paintFrom || cur.key === cur.paintFrom.key) return; // still on the copied cell
      cur.apply(cur.paintFrom.patch);
      setPaintFrom(null);
    });
    const cancel = (e) => { if (e.key === 'Escape') setPaintFrom(null); };
    window.addEventListener('mouseup', done, true);
    window.addEventListener('keydown', cancel, true);
    return () => { window.removeEventListener('mouseup', done, true); window.removeEventListener('keydown', cancel, true); };
  }, [paintFrom]);

  // Borders menu, like Google Sheets: each cell of the selected range gets the edges
  // `kind` asks for (outer = the range's outside edges, inner = the lines between cells).
  const bordersSelection = (kind, line = [1, '#000000', 0]) => {
    const sel = gridSelection.current;
    // shortcut: works on the current cell range only, not whole rows/columns; extend if asked.
    if (!sel || gridSelection.rows.length || gridSelection.columns.length) { flash('Select a range of cells to add borders.'); return; }
    const { x, y, width, height } = sel.range;
    if (width * height > MAX_FORMAT_CELLS) { flash(`Select at most ${MAX_FORMAT_CELLS.toLocaleString()} cells to format at once.`); return; }
    const LINE = [line[0], String(line[1]).toUpperCase(), line[2] ? 1 : 0]; // [width 1–3, color, dashed]
    const cells = [];
    const patches = [];
    for (let vr = y; vr < y + height; vr += 1) {
      const row = toReal(shownRows, vr);
      if (row < 0) continue;
      for (let col = x; col < x + width; col += 1) {
        const top = vr === y; const bottom = vr === y + height - 1; const left = col === x; const right = col === x + width - 1;
        const want = {
          all: { t: 1, b: 1, l: 1, r: 1 },
          inner: { t: !top, b: !bottom, l: !left, r: !right },
          horizontal: { t: !top, b: !bottom },
          vertical: { l: !left, r: !right },
          outer: { t: top, b: bottom, l: left, r: right },
          left: { l: left }, top: { t: top }, right: { r: right }, bottom: { b: bottom },
          clear: {},
        }[kind];
        const bd = kind === 'clear' ? {} : { ...(((styleAt(col, row) || {}).extra || {}).bd || {}) };
        Object.entries(want).forEach(([side, on]) => { if (on) bd[side] = LINE; });
        cells.push({ row, col });
        patches.push({ extra: { bd: Object.keys(bd).length ? bd : null } });
      }
    }
    saveCellPatches(cells, (c, i) => patches[i]);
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
          fetch(`${baseRef.current}/layout`, { method: 'PUT', headers, body: JSON.stringify({ colWidths: next }) })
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
    setPicker({ col, row, options, cell: { x: b.x, y: b.y, width: b.width, height: b.height } });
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
    const filled = (c, r) => { const v = valueAt(c, toReal(shownRef.current, r)); return v === undefined || String(v) !== ''; };
    let tc = fromC;
    let tr = fromR;
    if (dr) {
      const lastRow = Math.max(fromR, (shownRows ? shownRows.length : size ? size.dataRows : 1) - 1);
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
    if (scroller && (tr < v.y + 1 || tr >= v.y + v.height - 1)) scroller.scrollTop = Math.max(0, rowTopRef.current(tr) - scroller.clientHeight / 2);
    if (glideRef.current && (tc < v.x || tc >= v.x + v.width - 1)) glideRef.current.scrollTo(tc, tr, 'horizontal');
    if (tr > 0 && !extend) setSelectedRowForCall(toReal(shownRef.current, tr));
    requestAnimationFrame(() => requestAnimationFrame(() => setGridSelection({ ...EMPTY_SELECTION, current: next })));
  };

  const undoBusy = useRef(false);
  live.current.undo = async (redo) => {
    const from = redo ? redoRef.current : undoRef.current;
    const step = from[from.length - 1];
    if (!step) { flash(redo ? 'Nothing to redo.' : 'Nothing to undo.'); return; }
    if (!step.cells) {
      if (undoBusy.current) return;
      undoBusy.current = true;
      from.pop();
      try {
        // Added to the other list only once done: an undone row insert reloads the rows, which empties both lists.
        if (await (redo ? step.redo() : step.undo())) (redo ? undoRef : redoRef).current.push(step);
        else from.push(step);
      } finally {
        undoBusy.current = false;
      }
      return;
    }
    if (step.cells.some((c) => valueAt(c.col, c.row) === undefined)) {
      flash('Scroll back to those rows to undo that edit.');
      return;
    }
    from.pop();
    (redo ? undoRef : redoRef).current.push(step);
    writeCells(step.cells.map((c) => ({ row: c.row, col: c.col, value: redo ? c.after : c.before })), { record: false, source: redo ? 'redo' : 'undo' });
  };

  // Paste a block (from Excel or Google Sheets) starting at the selected cell, saved in one request.
  const onPaste = useCallback((target, values) => {
    if (!canType) return false;
    const [col0, row0] = target;
    const cells = [];
    values.forEach((line, r) => {
      const row = toReal(shownRef.current, row0 + r);
      if (row >= 0) line.forEach((v, c) => cells.push({ row, col: col0 + c, value: v }));
    });
    if (cells.length > MAX_PASTE_CELLS) {
      flash(`Paste at most ${MAX_PASTE_CELLS.toLocaleString()} cells at once.`);
      return false;
    }
    if (cells.some((c) => valueAt(c.col, c.row) === undefined)) {
      flash('Some of those rows are still loading; paste again in a moment.');
      return false;
    }
    writeCells(cells, { source: 'paste' });
    return false; // saved here, not by the grid
  }, [canType, valueAt, writeCells, flash]);

  // Rows/columns inserted or deleted: refetch the shown pages and swap them in
  // when they arrive (the old ones stay on screen meanwhile, so nothing blanks);
  // pages out of view are dropped and load again when scrolled to.
  const refreshShown = () => {
    const v = visibleRef.current;
    const onScreen = new Set();
    for (let vr = v.y; vr <= v.y + v.height; vr += 1) {
      const r = toReal(shownRef.current, vr);
      if (r >= 0) onScreen.add(Math.floor(r / PAGE));
    }
    if (shownRef.current) loadShown(baseRef.current);
    pagesRef.current.forEach((_, p) => {
      if (p !== 0 && !onScreen.has(p)) { pagesRef.current.delete(p); stylesRef.current.delete(p); }
    });
    undoRef.current = [];
    redoRef.current = [];
    loadColumnStyles(baseRef.current);
    loadLayout(baseRef.current);
    loadPage(0, baseRef.current, true);
    onScreen.forEach((p) => { if (p !== 0) loadPage(p, baseRef.current, true); });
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
    redrawLoaded();
  };

  const structureBusy = useRef(false); // one row/column change at a time; extra clicks are ignored
  const changeStructure = async (axis, index, count, { ask = true, record = true } = {}) => {
    if (!canManage) return false;
    if (structureBusy.current) { flash('Still saving the last row/column change…'); return false; }
    if (count < 0 && ask) {
      const ok = await confirm({
        title: axis === 'row' ? `Delete row ${index + 1}?` : `Delete column ${colLabel(index)}?`,
        message: 'Its cells, formatting, comments and call history are removed for everyone.',
        confirmLabel: 'Delete',
        danger: true,
      });
      if (!ok) return false;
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
      refreshShown(); // empties the undo lists: row numbers moved
      flash('Saved');
      if (count > 0 && record) {
        pushUndo({
          label: 'insert',
          undo: () => changeStructure(axis, index, -count, { ask: false, record: false }),
          redo: () => changeStructure(axis, index, count, { record: false }),
        });
      }
      return true;
    } catch (err) {
      flash(err.message || 'Not saved.');
      return false;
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
      items.push({ label: 'Comment', onClick: () => { setModalCell({ row, col }); setModal('comments'); }, disabled: !canType });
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
    if (column.id !== '0') { ctx.fillStyle = ROW_LINE; ctx.fillRect(rect.x, rect.y, 1, rect.height); }
  }, []);

  const getCellContent = useCallback(([col, viewRowNo]) => {
    const row = toReal(shownRows, viewRowNo);
    if (row < 0) return { kind: GridCellKind.Text, data: '', displayData: '', allowOverlay: false };
    // A merged range shows its top-left cell across its columns (Glide span). Glide
    // can't span rows: a merge over several rows draws its text itself (drawCell).
    const merge = merges.get(`${row}:${col}`);
    const srcCol = merge ? merge.c : col;
    const value = valueAt(srcCol, row);
    if (value === undefined) return { kind: GridCellKind.Loading, allowOverlay: false, skeletonWidth: 40, skeletonWidthVariability: 20, skeletonHeight: 9 };
    const style = merge ? styleAt(merge.c, merge.r) || styleAt(srcCol, row) : styleAt(col, row);
    const shown = merge && row !== merge.r ? '' : value;
    const look = cellLook(style, PLAIN_NUMBER.test(shown));
    const called = row > 0 && callLogRows.has(row) && (leadColumnsRef.current.phone || []).includes(col);
    if (called && !(look.themeOverride && look.themeOverride.bgCell)) look.themeOverride = { ...look.themeOverride, ...CALLED_ROW_THEME };
    return {
      kind: GridCellKind.Text,
      data: shown,
      // List cells draw their value inside a chip (drawCell), so the grid draws no text there.
      displayData: (merge && merge.rs > 1) || dropdownsRef.current(col, row) ? '' : String(displayValue(shown, style)),
      ...(dropdownsRef.current(col, row) ? { copyData: String(shown) } : {}), // Ctrl+C still copies the value
      allowOverlay: canType && !dropdownsRef.current(col, row) && (!merge || row === merge.r),
      ...(merge && merge.cs > 1 ? { span: [merge.c, merge.c + merge.cs - 1] } : {}),
      ...look,
    };
  }, [canType, valueAt, styleAt, callLogRows, dropdowns, merges, shownRows]); // dropdowns: list cells can't be typed into

  // Underline / strikethrough: Glide text cells can't, so draw the line over the text.
  // A merge over several rows: its text once across the whole block, aligned like
  // Excel (bottom unless the file says top/middle), wrapped if the file wraps it.
  // Each row draws the slice of the text that falls inside it.
  const drawMergedText = useCallback((ctx, rect, viewRowNo, merge, t) => {
    const value = valueAt(merge.c, merge.r);
    const style = styleAt(merge.c, merge.r);
    const text = value ? String(displayValue(value, style)) : '';
    if (!text) return;
    const x = (style && style.extra) || {};
    const block = shownBetween(shownRef.current, merge.r, merge.r + merge.rs);
    const top = rect.y - (rowTopRef.current(viewRowNo) - rowTopRef.current(block.first));
    const height = rowTopRef.current(block.first + block.count) - rowTopRef.current(block.first);
    const pad = t.cellHorizontalPadding;
    const sizeMatch = String(t.baseFontStyle).match(/(\d+)px/);
    const lineH = Math.round((sizeMatch ? parseInt(sizeMatch[1], 10) : 12) * 1.35);
    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.x, rect.y, rect.width, rect.height);
    ctx.clip();
    ctx.font = `${t.baseFontStyle} ${t.fontFamily}`;
    ctx.fillStyle = t.textDark;
    ctx.textBaseline = 'middle';
    const maxW = rect.width - 2 * pad;
    let lines = text.split('\n');
    if (x.tb === 2) { // wrap words to the block's width
      lines = lines.flatMap((para) => {
        const out = [];
        let cur = '';
        para.split(' ').forEach((word) => {
          const next = cur ? `${cur} ${word}` : word;
          if (cur && ctx.measureText(next).width > maxW) { out.push(cur); cur = word; } else cur = next;
        });
        out.push(cur);
        return out;
      });
    }
    const textH = lines.length * lineH;
    let y = x.vt === 1 ? top + 4 : x.vt === 0 ? top + (height - textH) / 2 : top + height - textH - 4;
    y = Math.max(y, top + 2); // too tall: start at the top, like Excel
    lines.forEach((line) => {
      const w = ctx.measureText(line).width;
      let left = rect.x + pad;
      if (x.ht === 0) left = rect.x + (rect.width - w) / 2;
      else if (x.ht === 2 || (x.ht === undefined && PLAIN_NUMBER.test(text))) left = rect.x + rect.width - pad - w;
      ctx.fillText(line, left, y + lineH / 2);
      y += lineH;
    });
    ctx.restore();
  }, [valueAt, styleAt]);

  // Row 1 pinned under the column letters while scrolled down (FrozenHeaderRow).
  const frozenRef = useRef(null);
  const addRowsRef = useRef(null);
  const canAddRowsRef = useRef(false);
  canAddRowsRef.current = canType && !shownRows;
  const refreshFrozenRef = useRef(() => {});
  refreshFrozenRef.current = () => {
    const band = frozenRef.current;
    const box = gridBoxRef.current;
    const g = glideRef.current;
    const range = visibleRef.current;
    const bar = addRowsRef.current;
    if (bar) { // right under the last row, whenever that spot is inside the grid
      // The end of the rows from the row tops and the scroll position
      // (Glide's getBounds can lag a row behind right after scrolling).
      const rowCount = shownRef.current ? shownRef.current.length : sizeRef.current ? sizeRef.current.rows : 0;
      const scroller = box && box.querySelector('.dvn-scroller');
      const z = zoomRef.current; // the scroller's sizes are grid px; the bar is placed in screen px
      const rowsEnd = scroller ? (HEADER_HEIGHT + rowTopRef.current(rowCount) - scroller.scrollTop) * z : 0;
      // Rows ending above the bottom (a short tab): the bar sits at the bottom, just above the horizontal scrollbar.
      const footer = scroller ? scroller.clientHeight * z - ADD_BAR_HEIGHT : 0;
      const top = Math.max(rowsEnd, footer);
      const show = scroller && canAddRowsRef.current && rowCount > 0 && rowsEnd > HEADER_HEIGHT * z && top < box.clientHeight;
      bar.set(show ? { top, right: (scroller.offsetWidth - scroller.clientWidth) * z } : null);
    }
    if (!band) return;
    const scroller = box && box.querySelector('.dvn-scroller');
    if (!g || !scroller || !range || scroller.scrollTop <= 0 || toReal(shownRef.current, 0) !== 0) { band.set(null); return; }
    const left = box.getBoundingClientRect().left;
    const firstBounds = g.getBounds(range.x, range.y);
    if (!firstBounds) { band.set(null); return; }
    const markerBounds = g.getBounds(-1, range.y); // the row numbers
    const marker = markerBounds ? Math.max(0, markerBounds.x + markerBounds.width - left) : 0;
    const cells = [];
    for (let col = range.x; col < range.x + range.width + 1 && col < columns.length; col += 1) {
      const b = g.getBounds(col, range.y);
      if (!b) continue;
      const content = getCellContent([col, 0]);
      cells.push({
        col, x: b.x - left - marker, w: b.width,
        text: content.displayData || '',
        bold: /bold|[6-9]00/.test((content.themeOverride && content.themeOverride.baseFontStyle) || ''),
        wrap: !!content.allowWrapping,
      });
    }
    const z = zoomRef.current;
    band.set({ top: HEADER_HEIGHT * z, height: (rowTopRef.current(1) + 1) * z, marker, right: (scroller.offsetWidth - scroller.clientWidth) * z, cells, fontSize: fontPx() * z });
  };

  // The row numbers never reach drawCell, so they get their own renderer: the real row
  // number while a filter hides rows, and the same row line as the cells.
  const renderers = useMemo(() => AllCellRenderers.map((base) => (base !== markerCellRenderer ? base : {
    ...base,
    draw: (a) => {
      const row = toReal(shownRef.current, a.row);
      base.draw(row < 0 ? a : { ...a, cell: { ...a.cell, row: row + 1 } });
      a.ctx.save();
      a.ctx.fillStyle = ROW_LINE;
      a.ctx.fillRect(a.rect.x, a.rect.y, a.rect.width, 1);
      a.ctx.restore();
    },
  })), []);

  const drawCell = useCallback((args, drawContent) => {
    const { ctx, cell, rect, col, theme: t } = args;
    const viewRowNo = args.row;
    const row = toReal(shownRef.current, viewRowNo);
    drawContent();
    const merge = merges.get(`${row}:${col}`);
    if (!merge || viewRowNo === shownBetween(shownRef.current, merge.r, merge.r + merge.rs).first) { // the row line on top of the cell, except inside a merge
      ctx.save();
      ctx.strokeStyle = ROW_LINE;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(rect.x, rect.y + 0.5);
      ctx.lineTo(rect.x + rect.width, rect.y + 0.5);
      ctx.stroke();
      ctx.restore();
    }
    if (merge && merge.rs > 1) drawMergedText(ctx, rect, viewRowNo, merge, t);
    if (row === 0 && col >= 0 && filterRef.current) { // filter button on each header cell
      const on = !!(filterRef.current.cols || {})[col] || !!(filterRef.current.sort && filterRef.current.sort.col === col);
      const bx = rect.x + rect.width - 17;
      const by = rect.y + (rect.height - 13) / 2;
      ctx.save();
      ctx.fillStyle = on ? '#1e8e3e' : '#ffffff';
      ctx.strokeStyle = on ? '#1e8e3e' : '#c4c7c5';
      ctx.beginPath();
      ctx.rect(bx + 0.5, by + 0.5, 13, 13);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = on ? '#ffffff' : '#5f6368'; // funnel
      ctx.beginPath();
      ctx.moveTo(bx + 3.5, by + 4);
      ctx.lineTo(bx + 10.5, by + 4);
      ctx.lineTo(bx + 8, by + 7.5);
      ctx.lineTo(bx + 8, by + 10.5);
      ctx.lineTo(bx + 6, by + 11);
      ctx.lineTo(bx + 6, by + 7.5);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    if (dropdownsRef.current(col, row)) { // list cells: a grey chip with the value and ▾, like Google Sheets
      ctx.save();
      const cx = rect.x + 4;
      const cw = Math.max(0, rect.width - 8);
      const ch = Math.min(rect.height - 4, 15);
      const cy = rect.y + (rect.height - ch) / 2;
      ctx.fillStyle = cell.data ? '#e8eaed' : '#f1f3f4';
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(cx, cy, cw, ch, ch / 2); else ctx.rect(cx, cy, cw, ch);
      ctx.fill();
      const ax = cx + cw - 9;
      const ay = rect.y + rect.height / 2;
      ctx.fillStyle = '#444746';
      ctx.beginPath();
      ctx.moveTo(ax - 3.5, ay - 1.5);
      ctx.lineTo(ax + 3.5, ay - 1.5);
      ctx.lineTo(ax, ay + 2.5);
      ctx.closePath();
      ctx.fill();
      const text = String(cell.data || '');
      if (text) {
        ctx.font = t.baseFontFull;
        ctx.fillStyle = '#1f1f1f';
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'center';
        const room = cw - 26;
        let shownText = text;
        if (ctx.measureText(shownText).width > room) {
          while (shownText.length > 1 && ctx.measureText(`${shownText}…`).width > room) shownText = shownText.slice(0, -1);
          shownText = `${shownText}…`;
        }
        ctx.fillText(shownText, cx + 8 + (cw - 26) / 2, ay);
      }
      ctx.restore();
    }
    const tag = cursorTagsRef.current.get(`${row}:${col}`);
    if (tag) { // whose cursor this is: a small name flag in the cell's top-right corner
      ctx.save();
      ctx.font = '600 9px Arial, sans-serif';
      const w = Math.min(rect.width - 2, ctx.measureText(tag.name).width + 8);
      ctx.fillStyle = tag.color;
      ctx.fillRect(rect.x + rect.width - w - 1, rect.y + 1, w, 11);
      ctx.fillStyle = '#fff';
      ctx.textBaseline = 'middle';
      ctx.fillText(tag.name, rect.x + rect.width - w + 3, rect.y + 7, w - 6);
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
    // Borders. A line between two cells is drawn once (lib/borders.js), part in each cell.
    // A merged range has only its outer edges.
    const bdOf = (c, r) => ((styleAt(c, r) || {}).extra || {}).bd || {};
    const lastCol = (sizeRef.current ? sizeRef.current.cols : MIN_COLS) - 1;
    const sideOf = (c, r, k) => {
      if (r < 0 || c < 0 || c > lastCol) return null;
      const m = merges.get(`${r}:${c}`);
      if (!m) return bdOf(c, r)[k] || null;
      const outer = { t: r === m.r, b: r === m.r + m.rs - 1, l: c === m.c, r: c === m.c + m.cs - 1 }[k];
      return outer ? bdOf(c, r)[k] || (k === 't' || k === 'b' ? bdOf(m.c, r)[k] : null) || null : null;
    };
    const line = (s, x, y, w, h) => { // s: the line; a w × h box at x, y
      if (!s || w <= 0 || h <= 0) return;
      if (!s[2]) { ctx.fillStyle = s[1]; ctx.fillRect(x, y, w, h); return; }
      ctx.strokeStyle = s[1];
      ctx.lineWidth = Math.min(w, h);
      ctx.setLineDash([3, 2]);
      ctx.beginPath();
      if (w > h) { ctx.moveTo(x, y + h / 2); ctx.lineTo(x + w, y + h / 2); } else { ctx.moveTo(x + w / 2, y); ctx.lineTo(x + w / 2, y + h); }
      ctx.stroke();
    };
    if (col >= 0 && row >= 0) {
      const { x: rx, y: ry, width: rw, height: rh } = rect;
      const firstCol = merge ? merge.c : col;
      const endCol = merge ? merge.c + merge.cs - 1 : col;
      const above = viewRowNo > 0 ? toReal(shownRef.current, viewRowNo - 1) : -1;
      const lastView = (shownRef.current ? shownRef.current.length : sizeRef.current ? sizeRef.current.rows : 0) - 1;
      const below = viewRowNo < lastView ? toReal(shownRef.current, viewRowNo + 1) : -1;
      ctx.save();
      let topPx = 0; // the top and bottom borders at the cell's left end
      let bottomPx = 0;
      let x = rx;
      for (let c = firstCol; c <= endCol; c += 1) { // a merged cell can have different neighbours per column
        const w = c === endCol ? rx + rw - x : columnsRef.current[c].width;
        const top = sharedLine(sideOf(c, above, 'b'), sideOf(c, row, 't'));
        const bottom = sharedLine(sideOf(c, row, 'b'), sideOf(c, below, 't'));
        // At the grid's edge there is no neighbour to draw the rest.
        const th = above < 0 ? (top || [0])[0] : lineShares(top)[1];
        line(top, x, ry, w, th);
        const bh = below < 0 ? (bottom || [0])[0] : lineShares(bottom)[0];
        line(bottom, x, ry + rh - bh, w, bh);
        if (c === firstCol) { topPx = th; bottomPx = bh; }
        x += w;
      }
      const left = sharedLine(sideOf(firstCol - 1, row, 'r'), sideOf(firstCol, row, 'l'));
      const right = sharedLine(sideOf(endCol, row, 'r'), sideOf(endCol + 1, row, 'l'));
      if (firstCol === 0) line(left, rx + 1, ry, (left || [0])[0], rh); // beside the row numbers' own line
      else if (left) line(left, rx, ry, lineShares(left)[1], rh);
      else line([1, ROW_LINE, 0], rx, ry + topPx, 1, rh - topPx - bottomPx); // the plain column line
      const rightW = endCol === lastCol ? (right || [0])[0] : lineShares(right)[0];
      line(right, rx + rw - rightW, ry, rightW, rh);
      ctx.restore();
    }
    // The selected cell's blue border, drawn last: when the grid redraws just this cell
    // (after an edit), the row line above would otherwise paint over its top edge.
    const focus = selectionRef.current && selectionRef.current.current;
    const focusMerge = focus && mergesRef.current.get(`${toReal(shownRef.current, focus.cell[1])}:${focus.cell[0]}`);
    if (merge && focusMerge === merge && focus.range.x === merge.c && focus.range.width === merge.cs) {
      // A whole merged cell selected: one blue border around the block, like Google Sheets.
      // Each row of the merge draws its share (Glide spans give the row's full width).
      ctx.save();
      ctx.strokeStyle = t.accentColor;
      ctx.lineWidth = 2;
      ctx.beginPath();
      const { x: rx, y: ry, width: rw, height: rh } = rect;
      ctx.moveTo(rx + 1, ry); ctx.lineTo(rx + 1, ry + rh);
      ctx.moveTo(rx + rw - 1, ry); ctx.lineTo(rx + rw - 1, ry + rh);
      if (row === merge.r) { ctx.moveTo(rx, ry + 1); ctx.lineTo(rx + rw, ry + 1); }
      if (row === merge.r + merge.rs - 1) { ctx.moveTo(rx, ry + rh - 1); ctx.lineTo(rx + rw, ry + rh - 1); }
      ctx.stroke();
      ctx.restore();
    } else if (focus && focus.cell[0] === col && focus.cell[1] === viewRowNo) {
      ctx.save();
      ctx.strokeStyle = t.accentColor;
      ctx.lineWidth = 2;
      ctx.strokeRect(rect.x + 1, rect.y + 1, rect.width - 2, rect.height - 2);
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
  }, [styleAt, merges, drawMergedText, shownRows, filter]);

  const columns = useMemo(() => Array.from({ length: size ? size.cols : MIN_COLS }, (_, c) => ({
    title: colLabel(c),
    id: String(c),
    width: widths[c] || 110,
  })), [size, widths]);
  const gridReady = !!size; // the grid (and its scroller) exists once the tab's size is known
  // Move the add bar and the frozen row with every scroll step (not only when the
  // visible rows change), so the bar slides in after the last row like Google Sheets.
  useEffect(() => {
    const scroller = gridBoxRef.current && gridBoxRef.current.querySelector('.dvn-scroller');
    if (!scroller) return undefined;
    const onScroll = () => refreshFrozenRef.current();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, [sheetId, gridReady]);

  // ---- Row heights for wrapped text ----
  const columnsRef = useRef(columns);
  columnsRef.current = columns;
  const measureCtx = useRef(null);
  // Height a wrapped cell needs, measured the way the grid draws it (Glide:
  // font height + lineHeight × font height per extra line, cellVerticalPadding 3 above and below).
  const wrappedHeight = (col, row) => {
    const style = styleAt(col, row);
    const x = style && style.extra;
    if (!x || x.tb !== 2 || mergesRef.current.has(`${row}:${col}`)) return 0;
    const value = valueAt(col, row);
    if (value === undefined || value === '' || value === null) return 0;
    if (!measureCtx.current) measureCtx.current = document.createElement('canvas').getContext('2d');
    const ctx = measureCtx.current;
    ctx.font = `${style.italic ? 'italic ' : ''}${style.bold ? 'bold ' : ''}${fontPx(x.fs)}px ${fontStack(x.ff)}`;
    const maxW = ((columnsRef.current[col] || {}).width || 100) - 2 * theme.cellHorizontalPadding;
    let lines = 0;
    String(displayValue(value, style)).split(/\r?\n/).forEach((para) => {
      let cur = '';
      lines += 1;
      para.split(' ').forEach((word) => {
        const next = cur ? `${cur} ${word}` : word;
        if (cur && ctx.measureText(next).width > maxW) { lines += 1; cur = word; } else cur = next;
      });
    });
    const m = ctx.measureText('ABCi09jgqpy');
    const em = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
    return Math.ceil(em + 1.4 * em * (lines - 1) + 6 + 2);
  };
  // Re-measure the rows of some loaded pages (or all), batched to one pass per frame.
  const pendingMeasure = useRef(null);
  remeasureRef.current = (pages) => {
    const cur = pendingMeasure.current;
    if (pages === 'all' || cur === 'all') pendingMeasure.current = 'all';
    else pendingMeasure.current = new Set([...(cur || []), ...pages]);
    if (cur) return; // a pass is already scheduled
    requestAnimationFrame(() => {
      const todo = pendingMeasure.current === 'all' ? new Set(pagesRef.current.keys()) : pendingMeasure.current;
      pendingMeasure.current = null;
      const wrapCols = [...colStylesRef.current].filter(([, st]) => st && st.extra && st.extra.tb === 2).map(([c]) => c);
      const hs = heightsRef.current;
      let changed = false;
      todo.forEach((page) => {
        const rows = pagesRef.current.get(page);
        if (!rows) return;
        const wrapped = new Map(); // row -> Set(col) that may wrap
        const add = (r, c) => { if (!wrapped.has(r)) wrapped.set(r, new Set()); wrapped.get(r).add(c); };
        const styles = stylesRef.current.get(page);
        if (styles) styles.forEach((st, k) => { if (st && st.extra && st.extra.tb === 2) { const [r, c] = k.split(':').map(Number); add(r, c); } });
        if (wrapCols.length) rows.forEach((line, i) => { if (line && page * PAGE + i > 0) wrapCols.forEach((c) => { if (line[c] !== undefined && line[c] !== '') add(page * PAGE + i, c); }); });
        const from = page * PAGE;
        const next = new Map();
        wrapped.forEach((cols, r) => {
          const h = Math.max(...[...cols].map((c) => wrappedHeight(c, r)));
          if (h > ROW_HEIGHT) next.set(r, h);
        });
        [...hs.keys()].forEach((r) => { if (r >= from && r < from + PAGE && !next.has(r)) { hs.delete(r); changed = true; } });
        next.forEach((h, r) => { if (hs.get(r) !== h) { hs.set(r, h); changed = true; } });
      });
      if (changed) setRowsLayout((v) => v + 1);
    });
  };
  // Column widths change where text wraps.
  useEffect(() => { remeasureRef.current('all'); }, [columns]);

  // The grid's row heights, and the top of any view row (all rows but those in hs are ROW_HEIGHT):
  // the Excel file's height, or more when wrapped text needs it.
  const rowLayout = useMemo(() => {
    const hs = new Map(fileHeightsRef.current);
    heightsRef.current.forEach((h, r) => hs.set(r, Math.max(h, hs.get(r) || 0)));
    if (!hs.size) return { height: ROW_HEIGHT, top: (v) => v * ROW_HEIGHT };
    const tall = [...hs].map(([r, h]) => [toView(shownRows, r), h - ROW_HEIGHT]).filter(([v]) => v >= 0).sort((a, b) => a[0] - b[0]);
    const sums = [0];
    tall.forEach(([, extra], i) => { sums[i + 1] = sums[i] + extra; });
    return {
      height: (v) => hs.get(toReal(shownRows, v)) || ROW_HEIGHT,
      top: (v) => { // tall rows before v: binary search
        let lo = 0; let hi = tall.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (tall[mid][0] < v) lo = mid + 1; else hi = mid; }
        return v * ROW_HEIGHT + sums[lo];
      },
    };
  }, [rowsLayout, shownRows]);
  // The selection is exactly one merged cell: no blue fill and no single-cell ring
  // (drawCell outlines the whole block instead), like Google Sheets.
  const mergeSelected = (() => {
    const cur = gridSelection.current;
    if (!cur || (cur.rangeStack || []).length) return false;
    const r = toReal(shownRows, cur.cell[1]);
    const m = r >= 0 && merges.get(`${r}:${cur.cell[0]}`);
    if (!m || (m.rs < 2 && m.cs < 2)) return false;
    const b = shownBetween(shownRows, m.r, m.r + m.rs);
    const g = cur.range;
    return g.x === m.c && g.width === m.cs && g.y === b.first && g.height === b.count;
  })();
  const gridTheme = useMemo(() => (mergeSelected ? { ...theme, accentLight: 'rgba(0, 0, 0, 0)' } : theme), [mergeSelected]);
  const rowTopRef = useRef(rowLayout.top);
  rowTopRef.current = rowLayout.top;

  // Column widths or row 1 changed: re-measure the frozen row.
  useEffect(() => { requestAnimationFrame(() => refreshFrozenRef.current()); }, [columns, getCellContent]);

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

  // The menu row under the title (File, Edit, …): the page's actions, as in Google Sheets.
  const topMenus = [
    ['File', [
      ...((access !== 'agent' || (user.can || {}).export === true) ? [{ label: 'Download as Excel (.xlsx)', onClick: download, disabled: !base }] : []),
      ...(isAdmin ? [{ label: 'Version history', onClick: () => setModal('versions') }] : []),
      'sep',
      { label: 'Back to spreadsheets', onClick: () => navigate('/') },
    ]],
    ['Edit', [
      { label: 'Undo (Ctrl+Z)', onClick: () => live.current.undo(false) },
      { label: 'Redo (Ctrl+Y)', onClick: () => live.current.undo(true) },
      'sep',
      { label: 'Find in sheet (Ctrl+F)', onClick: () => setFindOpen(true) },
    ]],
    ['View', [
      { label: 'Comments', onClick: () => { setModalCell(null); setModal('comments'); } },
      ...(isAdmin ? [{ label: 'Activity log', onClick: () => setModal('activity') }] : []),
    ]],
    ['Insert', [
      { label: 'Scheduled callback', onClick: () => setCallbacksOpen(true) },
    ]],
    ['Data', [
      { label: filter ? 'Remove filter' : 'Create a filter', onClick: toggleFilter, disabled: !canType || !base },
    ]],
  ].map(([label, items]) => [label, items.filter((it, i, list) => it !== 'sep' || (i > 0 && i < list.length - 1))]);

  return (
    <div className={`proto-sheet${menusHidden ? ' menus-hidden' : ''}`}>
      <div className="proto-topbar">
        <button className="proto-home" onClick={() => navigate('/')} aria-label="Back to spreadsheets" title="Back to spreadsheets"><Logo size={22} /></button>
        <div className="proto-head">
          <div className="proto-titlerow">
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
              <strong className="proto-title" title={spreadsheet ? spreadsheet.name : ''}>{spreadsheet ? spreadsheet.name : <SkeletonText width={160} />}</strong>
            )}
            <span className="proto-status" role="status">{status}</span>
          </div>
          <nav className="proto-menubar" aria-label="Menus">
            {topMenus.map(([label, items]) => (
              <button
                key={label}
                type="button"
                className="proto-menu-btn"
                aria-haspopup="menu"
                onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left, y: r.bottom + 2, items }); }}
              >{label}</button>
            ))}
          </nav>
        </div>
        <div className="proto-actions">
          {isAdmin && (
            <>
              <button className="proto-icon-btn" onClick={() => setModal('versions')} title="Version history: see and restore earlier versions of this tab" aria-label="Version history"><Clock size={18} /></button>
              <button className="proto-icon-btn" onClick={() => setModal('activity')} title="Activity log" aria-label="Activity"><History size={18} /></button>
            </>
          )}
          <button className="proto-icon-btn" onClick={() => { setModalCell(null); setModal('comments'); }} title="Comments in this tab" aria-label={`Comments (${comments.length})`}>
            <MessageSquare size={18} />{comments.length > 0 && <span className="proto-icon-count">{comments.length}</span>}
          </button>
          <button className="proto-icon-btn" onClick={() => setCallbacksOpen(true)} title="Scheduled callbacks" aria-label="Callbacks">
            <CalendarClock size={18} />{dueCallbacks > 0 && <span className="toolbar-badge due">{dueCallbacks}</span>}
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
        style={styleAt(selected.col, selected.row)}
        disabled={!canType || !(gridSelection.current || gridSelection.rows.length || gridSelection.columns.length)}
        onPatch={formatSelection}
        onHighlight={highlightSelection}
        onClear={clearSelectionFormat}
        onMerge={mergeSelection}
        merged={merges.has(`${selected.row}:${selected.col}`)}
        filterOn={!!filter}
        filterDisabled={!canType || !base}
        onFilter={toggleFilter}
        onUndo={() => live.current.undo(false)}
        onRedo={() => live.current.undo(true)}
        onBorders={bordersSelection}
        zoom={zoom}
        onZoom={changeZoom}
        onCollapse={{ hidden: menusHidden, toggle: () => setMenusHidden((h) => !h) }}
        onPaintFormat={() => setPaintFrom((cur) => (cur ? null : { patch: patchFromStyle(styleAt(selected.col, selected.row)), key: selectionKey(gridSelection) }))}
        painting={!!paintFrom}
        onComment={() => { setModalCell({ row: selected.row, col: selected.col }); setModal('comments'); }}
      />
      <div className="proto-formulabar">
        <span className="proto-ref" aria-label="Cell address">{cellRef(selected.row, selected.col)}</span>
        <span className="proto-fx">fx</span>
        <span className="proto-value">{selectedValue === undefined ? '' : selectedValue}</span>
      </div>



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

      {menu && <GridContextMenu x={menu.x} y={menu.y} items={menu.items || menuItems()} onClose={() => setMenu(null)} />}
      {filterMenu && filter && base && (
        <FilterMenu
          key={`${base}:${filterMenu.col}`}
          col={filterMenu.col}
          x={filterMenu.x}
          y={filterMenu.y}
          title={headerTextRef.current[filterMenu.col] || colLabel(filterMenu.col)}
          valuesUrl={`${base}/filter-values?col=${filterMenu.col}`}
          headers={headers}
          criterion={(filter.cols || {})[filterMenu.col]}
          sort={filter.sort && filter.sort.col === filterMenu.col ? filter.sort : null}
          onSort={onFilterSort}
          canChange={canType}
          onApply={onFilterApply}
          onClose={closeFilterMenu}
        />
      )}
      {picker && (
        <DropdownPicker
          cell={picker.cell}
          value={valueAt(picker.col, picker.row) || ''}
          options={picker.options}
          onPick={(o) => { setPicker(null); writeCells([{ row: picker.row, col: picker.col, value: o }], { source: 'dropdown' }); }}
          onClose={() => setPicker(null)}
        />
      )}

      {modal === 'comments' && (
        <CommentsModal
          comments={comments}
          cell={modalCell}
          canComment={canType}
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
        {findOpen && base && (
          <ServerFindBar
            searchUrl={`${base}/search`}
            headers={headers}
            onJump={(row, col) => goToRow(row, col)}
            onClose={() => setFindOpen(false)}
          />
        )}
        <AddRowsBar ref={addRowsRef} onAdd={addRows} />
        <FrozenHeaderRow
          ref={frozenRef}
          onPick={(col) => {
            const scroller = gridBoxRef.current && gridBoxRef.current.querySelector('.dvn-scroller');
            if (scroller) scroller.scrollTop = 0;
            setGridSelection({ ...EMPTY_SELECTION, current: { cell: [col, 0], range: { x: col, y: 0, width: 1, height: 1 }, rangeStack: [] } });
          }}
        />
        <div className="proto-zoom" style={zoom === 1 ? undefined : { width: `${100 / zoom}%`, height: `${100 / zoom}%`, transform: `scale(${zoom})` }}>
        <DataEditorCore
          ref={glideRef}
          renderers={renderers}
          headerIcons={sprites}
          imageWindowLoader={imageLoader}
          theme={gridTheme}
          drawFocusRing={!mergeSelected}
          columns={columns}
          rows={shownRows ? shownRows.length : size ? size.rows : MIN_ROWS}
          getCellContent={getCellContent}
          drawHeader={drawColumnLetter}
          onCellsEdited={onCellsEdited}
          onVisibleRegionChanged={onVisibleRegionChanged}
          gridSelection={gridSelection}
          onGridSelectionChange={onGridSelectionChange}
          onKeyDown={onKeyDown}
          onColumnResize={onColumnResize}
          drawCell={drawCell}
          verticalBorder={glideColumnLine}
          onPaste={onPaste}
          highlightRegions={highlights}
          onCellClicked={([col, vr], e) => {
            const row = toReal(shownRef.current, vr);
            if (row === 0 && filter && e.localEventX >= e.bounds.width - 20) { // the header's filter button
              setFilterMenu({ col, x: e.bounds.x + e.bounds.width - 250, y: e.bounds.y + e.bounds.height + 2 });
              return;
            }
            if (optionsFor(col, row)) openPicker(col, row, e.bounds);
          }}
          onCellActivated={([col, vr]) => { openPicker(col, toReal(shownRef.current, vr)); }}
          onCellContextMenu={([col, vr], e) => openMenu(toReal(shownRef.current, vr), col < 0 ? null : col, e)} // col -1: the row number
          onHeaderContextMenu={(col, e) => openMenu(null, col, e)}
          rowMarkers="clickable-number"
          rangeSelect="multi-rect"
          overscrollY={canType && !shownRows ? ADD_BAR_HEIGHT / zoom : 0}
          getCellsForSelection
          rowHeight={rowLayout.height}
          headerHeight={HEADER_HEIGHT}
          width="100%"
          height="100%"
        />
        </div>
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
