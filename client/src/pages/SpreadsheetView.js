import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { HotTable } from '@handsontable/react';
import { registerAllModules } from 'handsontable/registry';
import Handsontable from 'handsontable';
import { useAuth } from '../AuthContext';
import { ArrowLeft, Check, Download, MessageSquare, History, Loader2, AlertTriangle, UserCheck } from 'lucide-react';
import Softphone from '../components/Softphone';
import CallHistory from '../components/CallHistory';
import ScheduledCalls from '../components/ScheduledCalls';
import Analytics from '../components/Analytics';
import FindBar from '../components/sheet/FindBar';
import FormatBar from '../components/sheet/FormatBar';
import SheetTabs from '../components/sheet/SheetTabs';
import CommentsModal from '../components/sheet/CommentsModal';
import ActivityModal from '../components/sheet/ActivityModal';
import { connectSocket } from '../lib/socket';
import { colLabel, clockTime } from '../lib/format';
import { downloadSheetAsExcel } from '../lib/excelExport';

registerAllModules();

// Default grid size for new/empty sheets.
const MIN_ROWS = 100;
const MIN_COLS = 26;
// Hard caps so a runaway sheet can't freeze the browser.
// ponytail: whole sheet loads at once; page rows from the server if sheets outgrow this.
const MAX_ROWS = 100000;
const MAX_COLS = 200;
// Widest a column grows to fit its text on one line (drag the border to go wider).
const MAX_FIT_WIDTH = 800;

// Handsontable change sources that are not user edits and must not be saved.
const NON_USER_SOURCES = ['loadData', 'updateData', 'remote'];
// Structure changes worth syncing: the context menu and undo/redo of those.
// ('auto' inserts from typing/pasting past the last row append at the end
// and don't shift anything.)
const isUserStructureChange = (source) => /^(ContextMenu|UndoRedo)/.test(String(source || ''));


export default function SpreadsheetView() {
  const { id } = useParams();
  const spreadsheetId = parseInt(id, 10);
  const { user, token } = useAuth();
  const navigate = useNavigate();
  const hotRef = useRef(null);
  const toolbarDockRef = useRef(null); // where the minimized softphone docks

  const [socket, setSocket] = useState(null);
  const [spreadsheet, setSpreadsheet] = useState(null);
  const [access, setAccess] = useState(null);
  const [sheets, setSheets] = useState([]);
  const [activeSheetId, setActiveSheetId] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [onlineUsers, setOnlineUsers] = useState([]);
  const [styles, setStyles] = useState({}); // 'r:c' -> { bold, italic, color, background, highlighted, highlightColor }
  const [comments, setComments] = useState([]);
  const [commentCell, setCommentCell] = useState(null); // { row, col }
  const [modal, setModal] = useState(null); // 'comments' | 'activity' | 'history' | 'scheduled' | 'analytics'
  // Agents in a sheet with an Agent column only get their rows: the real
  // (original) row numbers shown, in order. null = every row.
  const [rowList, setRowList] = useState(null);
  const [error, setError] = useState('');
  const [saveStatus, setSaveStatus] = useState('saved'); // 'saving' | 'saved' | 'error'
  const [undoToast, setUndoToast] = useState('');
  const [colWidths, setColWidths] = useState({});
  const [rowHeights, setRowHeights] = useState({});
  const [fontsReady, setFontsReady] = useState(false);
  // Enough empty columns to fill the screen width (~50px each), kept in sync on resize.
  const [fillCols, setFillCols] = useState(() => Math.ceil(window.innerWidth / 50));
  useEffect(() => {
    const onResize = () => setFillCols((n) => Math.max(n, Math.ceil(window.innerWidth / 50)));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  // Loaded grid kept in state so the React wrapper re-applies the same array on
  // re-renders (a fresh `data` prop would make Handsontable reset the grid).
  const [gridData, setGridData] = useState(null);
  const [dropdownSource, setDropdownSource] = useState({}); // header (lowercase) -> options
  // Admin-configured header fragments: which columns hold the phone number,
  // get auto-filled times/outcome, and accept the Ctrl+Shift+; time stamp.
  const [callColumns, setCallColumns] = useState({});
  // Softphone state
  const [selectedRowForCall, setSelectedRowForCall] = useState(null);
  // "Call Back" from call history: a fresh object per click so re-clicking the
  // same number still triggers the softphone's prefill.
  const [pendingDial, setPendingDial] = useState(null);
  const [callLogRows, setCallLogRows] = useState(new Set());

  // Mutable values for socket handlers / renderers without re-subscribing.
  const activeSheetIdRef = useRef(null);
  activeSheetIdRef.current = activeSheetId;
  const stylesRef = useRef(styles);
  stylesRef.current = styles;
  const callLogRowsRef = useRef(callLogRows);
  callLogRowsRef.current = callLogRows;
  const cursorsRef = useRef({}); // userId -> { row (original), col, username }
  // 'row:col' of every remote cursor, so the renderer does one Set lookup per cell.
  const cursorCellsRef = useRef(new Set());
  const syncCursorCells = () => {
    cursorCellsRef.current = new Set(Object.values(cursorsRef.current).map((c) => `${c.row}:${c.col}`));
  };
  const headerByColRef = useRef({}); // col -> lowercase header text of row 0
  const dropdownColsRef = useRef({}); // col -> option list
  const agentColRef = useRef(null); // the sheet's Agent column (locked for agents)
  const pendingSaves = useRef(0);
  const timers = useRef({});

  // Grid rows vs. real sheet rows. With a filtered (agent) view the grid shows
  // only rowList, so grid row d is sheet row rowList[d]. Styles, comments,
  // cursors and call-log badges are all keyed by the real row number; only
  // grid positions (data, selection) use display rows.
  const rowMapRef = useRef({ list: null, rev: null });
  const toOrig = (d) => (rowMapRef.current.list ? rowMapRef.current.list[d] : d);
  const toDisp = (o) => {
    if (!rowMapRef.current.rev) return o;
    const d = rowMapRef.current.rev.get(Number(o));
    return d === undefined ? null : d;
  };

  const headers = useMemo(() => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }), [token]);
  // Writes carry our socket id so the server doesn't echo our own change back.
  const writeHeaders = () => (socket && socket.id ? { ...headers, 'X-Socket-Id': socket.id } : headers);
  const hot = () => hotRef.current && hotRef.current.hotInstance;
  const sheetUrl = `/api/spreadsheets/${spreadsheetId}/sheets/${activeSheetId}`;

  // Everyone who can open a sheet edits cells; agents only their own rows
  // (the server enforces it). Admins and owners also manage structure and tabs.
  const canEdit = !!access;
  const canManage = access === 'admin' || access === 'owner';
  const isAgent = access === 'agent';

  const flash = (key, setter, msg, ms) => {
    setter(msg);
    clearTimeout(timers.current[key]);
    timers.current[key] = setTimeout(() => setter(''), ms);
  };
  const showError = (msg) => flash('error', setError, msg, 3500);

  const defaultData = useMemo(() => Array.from({ length: MIN_ROWS }, () => Array(MIN_COLS).fill('')), []);

  const commentsByCell = useMemo(() => {
    const map = {};
    comments.forEach((c) => {
      const key = `${c.row_index}:${c.col_index}`;
      (map[key] = map[key] || []).push(c);
    });
    return map;
  }, [comments]);

  useEffect(() => {
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => setFontsReady(true));
    else setFontsReady(true);
  }, []);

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

  // Columns whose header matches an admin-configured dropdown become dropdowns.
  const mergeDropdownColumns = (source) => {
    const cols = {};
    Object.entries(headerByColRef.current).forEach(([col, h]) => {
      if (source[h]) cols[Number(col)] = source[h];
    });
    dropdownColsRef.current = cols;
  };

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
        mergeDropdownColumns(map);
        if (hot()) hot().render();
      })
      .catch(() => {});
  }, [headers, spreadsheetId]);

  useEffect(() => {
    fetch('/api/settings/call-columns', { headers })
      .then((res) => res.json())
      .then((data) => setCallColumns(data && typeof data === 'object' ? data : {}))
      .catch(() => {});
  }, [headers]);

  // Everything the active sheet needs, fetched in parallel.
  useEffect(() => {
    if (!activeSheetId) return;
    let cancelled = false;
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
        return;
      }

      // Filtered view: grid rows are the agent's rows, in sheet order.
      const list = Array.isArray(cellData.visibleRows) ? cellData.visibleRows : null;
      rowMapRef.current = { list, rev: list ? new Map(list.map((o, d) => [o, d])) : null };
      setRowList(list);
      agentColRef.current = cellData.agentCol ?? null;

      headerByColRef.current = {};
      let maxRow = -1;
      let maxCol = -1;
      cells.forEach((c) => {
        if (c.row_index === 0) headerByColRef.current[c.col_index] = String(c.value || '').trim().toLowerCase();
        const d = toDisp(c.row_index);
        if (d > maxRow) maxRow = d;
        if (c.col_index > maxCol) maxCol = c.col_index;
      });
      mergeDropdownColumns(dropdownSource);

      const styleMap = {};
      (Array.isArray(stylesData) ? stylesData : []).forEach((s) => {
        styleMap[`${s.row_index}:${s.col_index}`] = {
          bold: !!s.bold,
          italic: !!s.italic,
          color: s.color || '',
          background: s.background || '',
          highlighted: !!s.highlighted,
          highlightColor: s.highlight_color || '',
        };
      });
      stylesRef.current = styleMap;
      setStyles(styleMap);
      setComments(Array.isArray(commentsData) ? commentsData : []);
      setColWidths((layoutData && layoutData.colWidths) || {});
      setRowHeights((layoutData && layoutData.rowHeights) || {});

      if (maxRow + 1 > MAX_ROWS) showError(`This sheet has ${maxRow + 1} rows; only the first ${MAX_ROWS} are shown.`);
      // A filtered view is exactly the agent's rows (no blank rows to type into).
      const rows = list ? list.length : Math.min(Math.max(MIN_ROWS, maxRow + 1), MAX_ROWS);
      const cols = Math.min(Math.max(MIN_COLS, maxCol + 1), MAX_COLS);
      const grid = Array.from({ length: rows }, () => Array(cols).fill(''));
      cells.forEach((cell) => {
        const d = toDisp(cell.row_index);
        if (d !== null && d < rows && cell.col_index < cols) grid[d][cell.col_index] = cell.value || '';
      });
      setGridData(grid);

      // Phone badges on rows with call history (non-blocking).
      get(`/api/spreadsheets/${spreadsheetId}/call-log-rows?sheet_id=${activeSheetId}`)
        .then((list) => !cancelled && setCallLogRows(new Set(Array.isArray(list) ? list : [])))
        .catch(() => {});
    })();

    return () => { cancelled = true; };
  }, [activeSheetId, spreadsheetId, headers, reloadKey]);

  // Column widths that fit the content, computed ONCE per load from the header
  // and a sample of rows. (Handsontable's autoColumnSize plugin measured cells
  // in the DOM while scrolling and was the main cause of scroll lag.)
  // Text never wraps: a column is as wide as its longest text (up to MAX_FIT_WIDTH),
  // so rows stay one line tall.
  const measureCtx = useMemo(() => document.createElement('canvas').getContext('2d'), []);
  const textWidth = (v) => {
    measureCtx.font = '13px Inter, system-ui, sans-serif';
    return Math.min(MAX_FIT_WIDTH, Math.max(50, Math.ceil(measureCtx.measureText(String(v)).width) + 20));
  };
  const fitWidths = useMemo(() => {
    if (!gridData || gridData.length === 0) return [];
    const step = Math.max(1, Math.floor(gridData.length / 300)); // ≤ ~300 sampled rows
    return gridData[0].map((_, c) => {
      let widest = 50;
      for (let r = 0; r < gridData.length; r += step) {
        const v = gridData[r][c];
        if (v !== '' && v !== null && v !== undefined) widest = Math.max(widest, textWidth(v));
      }
      return widest;
    });
  }, [gridData, fontsReady]); // re-measure once the Inter webfont has loaded

  // Columns widened after load because someone typed/pasted longer text.
  const grownWidthsRef = useRef({});
  useEffect(() => { grownWidthsRef.current = {}; }, [gridData]);
  const columnWidth = (i) => colWidths[i] || Math.max(fitWidths[i] || 50, grownWidthsRef.current[i] || 0);
  const columnWidthRef = useRef(columnWidth);
  columnWidthRef.current = columnWidth;

  // Widens columns whose new content no longer fits ([[row, col, value], ...]).
  const growColumnsFor = (changes) => {
    let grew = false;
    changes.forEach(([, col, value]) => {
      if (value === null || value === undefined || value === '' || colWidths[col]) return; // user-sized columns stay put
      const w = textWidth(value);
      if (w > columnWidthRef.current(col)) {
        grownWidthsRef.current[col] = w;
        grew = true;
      }
    });
    if (grew && hot()) hot().updateSettings({ colWidths: (i) => columnWidthRef.current(i) });
  };
  const growColumnsRef = useRef(growColumnsFor);
  growColumnsRef.current = growColumnsFor;

  // Apply sizes: a width the user resized wins over the fitted one.
  useEffect(() => {
    if (!hot()) return;
    hot().updateSettings({
      colWidths: (i) => columnWidthRef.current(i),
      rowHeights: Object.keys(rowHeights).length > 0 ? (i) => rowHeights[i] || undefined : undefined,
    });
  }, [colWidths, rowHeights, fitWidths]);

  // ---- Live updates ----

  useEffect(() => {
    const s = connectSocket(token);
    setSocket(s);
    let renderQueued = false;
    const renderSoon = () => {
      if (renderQueued) return;
      renderQueued = true;
      requestAnimationFrame(() => {
        renderQueued = false;
        if (hot()) hot().render();
      });
    };

    s.on('connect', () => {
      if (activeSheetIdRef.current) s.emit('join-spreadsheet', { spreadsheetId, sheetId: activeSheetIdRef.current });
    });
    s.on('access-granted', (data) => setAccess(data.access));
    s.on('users-update', (users) => {
      setOnlineUsers(users);
      const online = new Set(users.map((u) => u.id));
      Object.keys(cursorsRef.current).forEach((uid) => {
        if (!online.has(Number(uid))) delete cursorsRef.current[uid];
      });
      syncCursorCells();
      renderSoon();
    });
    s.on('cells-batch-changed', (data) => {
      if (!hot() || !Array.isArray(data.cells)) return;
      const changes = data.cells
        .map((c) => [toDisp(c.row), c.col, c.value])
        .filter(([d]) => d !== null);
      if (changes.length) {
        hot().setDataAtCell(changes, 'remote');
        growColumnsRef.current(changes);
      }
    });
    s.on('styles-changed', (data) => {
      if (!Array.isArray(data.styles)) return;
      setStyles((prev) => {
        const next = { ...prev };
        data.styles.forEach((st) => {
          const key = `${st.row_index}:${st.col_index}`;
          if (st.remove) {
            delete next[key];
            return;
          }
          // Merge so partial updates (e.g. only the highlight) keep other formatting.
          const cur = next[key] || {};
          next[key] = {
            bold: st.bold !== undefined ? !!st.bold : !!cur.bold,
            italic: st.italic !== undefined ? !!st.italic : !!cur.italic,
            color: st.color !== undefined ? st.color : cur.color || '',
            background: st.background !== undefined ? st.background : cur.background || '',
            highlighted: st.highlighted !== undefined ? !!st.highlighted : !!cur.highlighted,
            highlightColor: st.highlightColor !== undefined ? st.highlightColor : cur.highlightColor || '',
          };
        });
        stylesRef.current = next;
        return next;
      });
    });
    s.on('comment-added', (data) => {
      if (data.sheetId === activeSheetIdRef.current) setComments((prev) => [...prev, data.comment]);
    });
    s.on('comment-deleted', (data) => {
      if (data.sheetId === activeSheetIdRef.current) setComments((prev) => prev.filter((c) => c.id !== data.commentId));
    });
    // Rows were inserted/deleted or reassigned between agents: reload (the
    // re-join below also recomputes which rows this viewer may see).
    s.on('sheet-reload', (data) => {
      setReloadKey((k) => k + 1);
      if (data && data.updatedBy) {
        showError(data.reason === 'agents'
          ? `${data.updatedBy} reassigned rows — sheet reloaded.`
          : `${data.updatedBy} inserted or deleted rows/columns — sheet reloaded.`);
      }
    });
    s.on('sheets-changed', loadSheets);
    s.on('cursor-moved', (data) => {
      cursorsRef.current[data.userId] = data;
      syncCursorCells();
      renderSoon();
    });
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
  const save = async (url, method, body, failMsg) => {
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
  };

  const onCellChange = (changes, source) => {
    if (!changes || NON_USER_SOURCES.includes(source) || !activeSheetId) return;
    const cells = changes
      .filter(([, , oldValue, newValue]) => oldValue !== newValue)
      .map(([row, col, , value]) => ({ row_index: toOrig(row), col_index: col, value: value ?? '' }))
      .filter((c) => c.row_index !== undefined);
    if (cells.length > 0) save(`${sheetUrl}/cells`, 'PUT', { cells }, 'Failed to save your edit.');
    growColumnsFor(changes.map(([row, col, , value]) => [row, col, value]));
  };

  // Row/column insert & delete are applied on the server (shifting cells,
  // formatting, comments and call history) and everyone reloads.
  const onStructureChange = (axis, sign) => async (index, amount, ...rest) => {
    const source = rest[rest.length - 1];
    if (!canManage || !isUserStructureChange(source) || !activeSheetId) return;
    const ok = await save(`${sheetUrl}/structure`, 'POST', { axis, index, count: sign * amount }, 'Failed to update rows/columns.');
    setReloadKey((k) => k + 1); // reload either way: on failure this undoes the local change
    if (ok) setSaveStatus('saved');
  };

  // Softphone writes times/outcomes into the grid (by real row); saved like any edit.
  const onSaveTimeToCell = useCallback((row, col, value) => {
    const d = toDisp(row);
    if (hot() && canEdit && d !== null) hot().setDataAtCell(d, col, value, 'softphone');
  }, [canEdit]);

  // Cells an agent may not change: the header row and the Agent column.
  const isLockedForAgent = (displayRow, col) => isAgent && (toOrig(displayRow) === 0 || col === agentColRef.current);

  // Drops user edits the server would reject, so the grid never shows them.
  const beforeChange = (changes, source) => {
    if (NON_USER_SOURCES.includes(source)) return true;
    if (!canEdit) return false;
    changes.forEach((ch, i) => {
      if (ch && (toOrig(ch[0]) === undefined || isLockedForAgent(ch[0], ch[1]))) changes[i] = null;
    });
    return true;
  };

  // ---- Rendering ----

  // Scrolling re-renders every visible cell many times a second, so this path
  // must stay cheap: ONE renderer function reading refs, and `cells()` hands
  // back shared, pre-built settings objects instead of allocating new ones.
  const commentsByCellRef = useRef(commentsByCell);
  commentsByCellRef.current = commentsByCell;
  const lockedRef = useRef(isLockedForAgent);
  lockedRef.current = isLockedForAgent;

  const cellRenderer = useMemo(() => function renderCell(instance, td, r, c, prop, value, cellProperties) {
    Handsontable.renderers.TextRenderer.call(this, instance, td, r, c, prop, value, cellProperties);
    const o = toOrig(r); // styles, comments, badges and cursors use real rows
    const key = `${o}:${c}`;
    const style = stylesRef.current[key];
    const s = td.style;
    s.fontWeight = style && style.bold ? '700' : '';
    s.fontStyle = style && style.italic ? 'italic' : '';
    s.color = (style && style.color) || '';
    // The highlight fills the cell and wins over the fill color.
    s.backgroundColor = style && style.highlighted
      ? (style.highlightColor || 'var(--cell-highlight)')
      : ((style && style.background) || (o === 0 ? 'var(--accent-soft)' : ''));
    s.outline = cursorCellsRef.current.has(key) ? '2px solid var(--accent)' : '';
    const cls = td.classList;
    cls.toggle('cell-has-comment', !!commentsByCellRef.current[key]);
    cls.toggle('cell-dropdown', cellProperties.type === 'dropdown');
    cls.toggle('cell-locked', !!cellProperties.readOnly && o !== 0);
    cls.toggle('cell-has-call-log', c === 0 && o > 0 && callLogRowsRef.current.has(o));
  }, []);

  // Shared per-cell settings. Dropdown settings are built once per column/option list.
  const cellMeta = useRef({ locked: { readOnly: true }, editable: { readOnly: false }, dropdown: {} });
  const cellsRenderer = useCallback((row, col) => {
    const m = cellMeta.current;
    if (lockedRef.current(row, col)) return m.locked;
    const source = dropdownColsRef.current[col];
    if (!source || source.length === 0) return m.editable;
    let d = m.dropdown[col];
    if (!d || d.source !== source) {
      // Strict dropdown: agents can only pick from the admin's options.
      d = { readOnly: false, type: 'dropdown', source, strict: true, allowInvalid: false, trimDropdown: false, renderer: cellRenderer };
      m.dropdown[col] = d;
    }
    return d;
  }, [cellRenderer]);

  useEffect(() => { if (hot()) hot().render(); }, [styles, callLogRows, commentsByCell, isAgent]);

  // ---- Formatting ----

  const getSelectedRange = () => {
    const sel = hot() && hot().getSelected();
    if (!sel || sel.length === 0) return [];
    const [[r1, c1, r2, c2]] = sel;
    const cells = [];
    for (let r = Math.max(0, Math.min(r1, r2)); r <= Math.max(r1, r2); r++) {
      if (isAgent && toOrig(r) === 0) continue; // agents can't format the header
      for (let c = Math.max(0, Math.min(c1, c2)); c <= Math.max(c1, c2); c++) cells.push({ row_index: toOrig(r), col_index: c });
    }
    return cells;
  };

  // Applies `update(currentStyle)` to the selection locally; returns the cells.
  const restyleSelection = (update) => {
    const selected = getSelectedRange();
    if (selected.length === 0) {
      showError('Select cells first.');
      return [];
    }
    const next = { ...stylesRef.current };
    selected.forEach(({ row_index, col_index }) => {
      const key = `${row_index}:${col_index}`;
      const updated = update(next[key] || {});
      if (updated) next[key] = updated;
      else delete next[key];
    });
    stylesRef.current = next;
    setStyles(next);
    return selected.map((c) => ({ ...c, ...(next[`${c.row_index}:${c.col_index}`] || {}) }));
  };

  const applyStyle = (patch) => {
    const cells = restyleSelection((cur) => ({ color: '', background: '', ...cur, ...patch }));
    if (cells.length) save(`${sheetUrl}/styles`, 'PUT', { styles: cells }, 'Failed to save formatting.');
  };
  const clearFormatting = () => {
    const cells = restyleSelection(() => null);
    if (cells.length) save(`${sheetUrl}/styles`, 'DELETE', { cells }, 'Failed to clear formatting.');
  };
  const setHighlight = (color) => {
    const highlighted = !!color;
    const cells = restyleSelection((cur) => ({ ...cur, highlighted, highlightColor: color || '' }));
    if (cells.length) save(`${sheetUrl}/highlight`, 'PUT', { cells, highlighted, color }, 'Failed to save highlight.');
  };
  const firstSelected = getSelectedRange()[0];
  const selectedCellStyle = firstSelected ? stylesRef.current[`${firstSelected.row_index}:${firstSelected.col_index}`] : null;
  // Bold/Italic flip based on the first selected cell.
  const toggle = (prop) => applyStyle({ [prop]: !(selectedCellStyle && selectedCellStyle[prop]) });

  // ---- Layout (debounced save) ----

  // Column widths are shared; only admins/owners save them (agents resize locally).
  const saveLayout = (newColWidths, newRowHeights) => {
    if (!canManage) return;
    clearTimeout(timers.current.layout);
    timers.current.layout = setTimeout(() => {
      fetch(`${sheetUrl}/layout`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ colWidths: newColWidths, rowHeights: newRowHeights }),
      }).catch(() => {}); // layout is non-critical
    }, 1000);
  };

  // ---- Comments ----

  // `row` is a grid row; the comment is stored against the real sheet row.
  const openCommentOnCell = (row, col) => {
    setCommentCell({ row: toOrig(row), col });
    setModal('comments');
    if (hot()) hot().selectCell(row, col);
  };
  const commentOnSelection = () => {
    const sel = hot() && hot().getSelected();
    if (sel) openCommentOnCell(sel[0][0], sel[0][1]);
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

  // Phone number from a (real) row's first phone-like column.
  const phoneForRow = (row) => {
    const d = row === null ? null : toDisp(row);
    if (d === null || !hot()) return '';
    for (const [col, header] of Object.entries(headerByColRef.current)) {
      if ((callColumns.phone || []).some((h) => header.includes(h))) {
        const val = hot().getDataAtCell(d, Number(col));
        if (val) return String(val);
      }
    }
    return '';
  };

  // Paste like Excel: a copied value (or block) repeats to fill the whole
  // highlighted range, instead of only landing in its first cell. Handsontable
  // pastes `data` from the range's top-left, so we tile it in place.
  const onBeforePaste = (data, coords) => {
    const range = coords && coords[0];
    if (!range || !data.length || !data[0].length) return;
    const rows = Math.abs(range.endRow - range.startRow) + 1;
    const cols = Math.abs(range.endCol - range.startCol) + 1;
    const srcRows = data.length;
    const srcCols = data[0].length;
    if (rows <= srcRows && cols <= srcCols) return; // copied block already covers it
    const src = data.map((r) => r.slice());
    data.length = 0;
    for (let r = 0; r < Math.max(rows, srcRows); r++) {
      data.push(Array.from({ length: Math.max(cols, srcCols) }, (_, c) => src[r % srcRows][c % srcCols]));
    }
  };

  // Ctrl+Shift+; stamps the current time into a dialing/talk/end time column.
  const onBeforeKeyDown = (event) => {
    if (!((event.ctrlKey || event.metaKey) && event.shiftKey && (event.key === ';' || event.key === ':'))) return;
    event.preventDefault();
    const sel = hot() && canEdit && hot().getSelected();
    if (!sel || sel.length === 0) return;
    const [[row, col]] = sel;
    const header = headerByColRef.current[col] || '';
    if (toOrig(row) >= 1 && !isLockedForAgent(row, col) && (callColumns.timeShortcut || []).some((tc) => header.includes(tc))) {
      hot().setDataAtCell(row, col, clockTime(), 'shortcut');
    }
  };

  const onMouseDown = (event, coords) => {
    if (!coords || coords.row < 0 || coords.col < 0) return;
    const orig = toOrig(coords.row);
    // Phone badge in column A opens that row's call history.
    if (coords.col === 0 && orig > 0 && callLogRowsRef.current.has(orig)) {
      setSelectedRowForCall(orig);
      setModal('history');
      return;
    }
    // A single click on a dropdown cell opens the pick list right away.
    const source = dropdownColsRef.current[coords.col];
    if (!canEdit || isLockedForAgent(coords.row, coords.col) || !source || source.length === 0 || !hot()._getEditorManager) return;
    hot().selectCell(coords.row, coords.col);
    hot()._getEditorManager().openEditor('', event);
  };

  const lastCursorEmit = useRef(0);
  const onAfterSelectionEnd = (row, col) => {
    // Throttled: with 100 people in a sheet every cursor event fans out to all of them.
    const now = Date.now();
    const orig = toOrig(row);
    if (socket && now - lastCursorEmit.current > 250) {
      lastCursorEmit.current = now;
      socket.emit('cursor-move', { row: orig, col });
    }
    if (orig > 0) setSelectedRowForCall(orig);
  };

  const showToast = (msg) => flash('undo', setUndoToast, msg, 1500);

  if (!spreadsheet) return <div className="loading">Loading spreadsheet...</div>;

  const activeSheet = sheets.find((s) => s.id === activeSheetId);
  const closeModal = () => setModal(null);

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

        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <button
            className="btn btn-sm btn-secondary"
            onClick={() => hot() && downloadSheetAsExcel(hot().getData(), activeSheet && activeSheet.name, spreadsheet.name)}
            title="Download this sheet as Excel (.xlsx)"
          >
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
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {canEdit ? (
            <FormatBar
              style={selectedCellStyle}
              onBold={() => toggle('bold')}
              onItalic={() => toggle('italic')}
              onTextColor={(color) => applyStyle({ color })}
              onFill={(background) => applyStyle({ background })}
              onClear={clearFormatting}
              onHighlight={setHighlight}
              onRemoveHighlight={() => setHighlight(null)}
            />
          ) : (
            <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>Read-only</span>
          )}
          <FindBar hotRef={hotRef} canEdit={canEdit} />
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
      {undoToast && <div className="undo-toast">{undoToast}</div>}
      {rowList && (
        <div className="access-banner commenter">
          <UserCheck size={14} />{' '}
          {user.full_name
            ? `Showing your ${rowList.length - 1} row${rowList.length === 2 ? '' : 's'} — where the Agent column is "${user.full_name}".`
            : 'No rows are assigned to you because your account has no full name. Ask an admin to set it.'}
        </div>
      )}

      <Softphone
        socket={socket}
        spreadsheetId={spreadsheetId}
        sheetId={activeSheetId}
        selectedRow={selectedRowForCall}
        phoneNumber={phoneForRow(selectedRowForCall)}
        prefillNumber={pendingDial && pendingDial.number}
        dockEl={toolbarDockRef}
        headerByColRef={headerByColRef}
        callColumns={callColumns}
        onSaveTimeToCell={onSaveTimeToCell}
        onOpenCallHistory={() => setModal('history')}
        onOpenScheduled={() => setModal('scheduled')}
        onOpenAnalytics={() => setModal('analytics')}
        token={token}
        extension={user.sip_extension}
      />

      {modal === 'history' && selectedRowForCall !== null && (
        <div className="call-history-overlay">
          <CallHistory
            spreadsheetId={spreadsheetId}
            sheetId={activeSheetId}
            rowIndex={selectedRowForCall}
            token={token}
            onClose={closeModal}
            onCallback={(number) => {
              closeModal();
              setPendingDial({ number, at: Date.now() });
            }}
          />
        </div>
      )}
      {modal === 'scheduled' && (
        <ScheduledCalls spreadsheetId={spreadsheetId} sheetId={activeSheetId} token={token} onClose={closeModal} />
      )}
      {modal === 'analytics' && (
        <Analytics spreadsheetId={spreadsheetId} sheetId={activeSheetId} token={token} onClose={closeModal} />
      )}

      <div className="spreadsheet-container">
        <HotTable
          ref={hotRef}
          data={gridData || defaultData}
          colHeaders={colLabel}
          minCols={Math.min(fillCols, MAX_COLS)}
          // Real sheet row numbers, also in an agent's filtered view.
          rowHeaders={rowList ? (i) => (rowList[i] ?? i) + 1 : true}
          maxRows={rowList ? rowList.length : Infinity}
          width="100%"
          height="100%"
          fixedRowsTop={1}
          manualColumnResize={true}
          manualRowResize={canManage}
          // Measure a sample of rows per column, not all of them (big uploads).
          autoColumnSize={false}
          // One line per cell: long text widens the column instead of making rows taller.
          wordWrap={false}
          stretchH="none"
          licenseKey="non-commercial-and-evaluation"
          afterChange={onCellChange}
          beforeChange={beforeChange}
          afterCreateRow={onStructureChange('row', 1)}
          afterRemoveRow={onStructureChange('row', -1)}
          afterCreateCol={onStructureChange('col', 1)}
          afterRemoveCol={onStructureChange('col', -1)}
          afterSelectionEnd={onAfterSelectionEnd}
          afterColumnResize={(index, size) => {
            const updated = { ...colWidths, [index]: size };
            setColWidths(updated);
            saveLayout(updated, rowHeights);
          }}
          afterRowResize={(index, size) => {
            const updated = { ...rowHeights, [index]: size };
            setRowHeights(updated);
            saveLayout(colWidths, updated);
          }}
          afterUndo={() => showToast('Undo')}
          afterRedo={() => showToast('Redo')}
          afterOnCellMouseDown={onMouseDown}
          // Keep the selection when clicking the toolbar so formatting applies
          // to the cells already selected.
          outsideClickDeselects={false}
          renderer={cellRenderer}
          cells={cellsRenderer}
          undo={true}
          comments={false}
          contextMenu={
            canManage
              ? ['row_above', 'row_below', 'col_left', 'col_right', 'remove_row', 'remove_col', 'separator', 'copy', 'cut', 'paste', 'separator',
                  { key: 'add-comment', name: 'Add comment…', callback: commentOnSelection }]
              : ['copy', 'cut', 'paste', 'separator', { key: 'add-comment', name: 'Add comment…', callback: commentOnSelection }]
          }
          copyPaste={canEdit}
          beforePaste={onBeforePaste}
          beforeKeyDown={onBeforeKeyDown}
        />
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
            const d = toDisp(c.row_index);
            if (hot() && d !== null) hot().selectCell(d, c.col_index);
            closeModal();
          }}
          onClose={() => { closeModal(); setCommentCell(null); }}
        />
      )}
    </div>
  );
}
