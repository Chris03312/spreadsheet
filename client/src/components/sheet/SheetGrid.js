import React, { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { Workbook } from '@fortune-sheet/react';
import '@fortune-sheet/react/dist/index.css';

// FortuneSheet keeps the whole grid on a canvas, so large lead lists scroll
// smoothly. This wrapper turns its cell objects into the app's cells/styles API
// and applies other people's edits back onto the canvas.

const keyOf = (r, c) => `${r}:${c}`;

function matrixOf(sheet) {
  if (sheet && Array.isArray(sheet.data)) return sheet.data;
  if (sheet && Array.isArray(sheet.celldata)) {
    const rows = Math.max(0, sheet.row || 0);
    const cols = Math.max(0, sheet.column || 0);
    const out = Array.from({ length: rows }, () => Array(cols).fill(null));
    sheet.celldata.forEach(({ r, c, v }) => {
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0) return;
      while (out.length <= r) out.push([]);
      out[r][c] = v;
    });
    return out;
  }
  return [];
}

const displayValue = (cell) => (cell ? String(cell.m ?? cell.v ?? '') : '');
const styleOf = (cell) => ({
  bold: !!(cell && cell.bl),
  italic: !!(cell && cell.it),
  color: (cell && cell.fc) || '',
  background: (cell && cell.bg) || '',
});

function addSnapshotCell(map, cell, r, c) {
  if (!cell) return;
  if (cell.v === undefined && cell.m === undefined && cell.f === undefined
    && !cell.bl && !cell.it && !cell.fc && !cell.bg) return;
  map.set(keyOf(r, c), {
    value: displayValue(cell),
    formula: cell.f || null,
    ...styleOf(cell),
  });
}

function snapshotOf(sheet) {
  const map = new Map();
  // The initial sheet comes as a sparse `celldata` list; onChange produces a
  // dense matrix. Handle the sparse form without allocating the whole grid.
  if (sheet && Array.isArray(sheet.celldata)) {
    sheet.celldata.forEach(({ r, c, v }) => {
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0) return;
      addSnapshotCell(map, v, r, c);
    });
    return map;
  }
  matrixOf(sheet).forEach((row, r) => {
    (row || []).forEach((cell, c) => addSnapshotCell(map, cell, r, c));
  });
  return map;
}

const SheetGrid = forwardRef(function SheetGrid({
  sheet, canEdit, isAgent,
  callLogRows, commentsByCell, onSaveCells, onSaveStyles, onSelect, onStructureChange,
}, ref) {
  const workbookRef = useRef(null);
  // A stable array: FortuneSheet treats `data` as its initial workbook, so a new
  // array on every parent render would reset the grid.
  const workbookData = useMemo(() => [sheet], [sheet]);
  const live = useRef({});
  live.current = { canEdit, isAgent, onSaveCells, onSaveStyles, onSelect, onStructureChange };

  const baselineRef = useRef(null); // last persisted snapshot
  const dataRef = useRef(new Map()); // latest snapshot for reads
  if (baselineRef.current === null) {
    // Seed from the loaded sheet so the first edit diffs against it and reads
    // (phone lookup, export) work before the first onChange callback.
    baselineRef.current = snapshotOf(sheet);
    dataRef.current = new Map(baselineRef.current);
  }
  const saveTimer = useRef(null);
  const applyDepth = useRef(0);
  const structureRef = useRef(false);
  const callLogRowsRef = useRef(callLogRows || new Set());
  callLogRowsRef.current = callLogRows || new Set();
  const commentsRef = useRef(commentsByCell || {});
  commentsRef.current = commentsByCell || {};

  // Stable identity: the library re-runs its onChange effect whenever this
  // prop changes, which would re-snapshot the whole grid on every parent render.
  const flush = useCallback(() => {
    clearTimeout(saveTimer.current);
    const before = baselineRef.current;
    const next = dataRef.current;
    if (!before || !next) return;
    const keys = new Set([...before.keys(), ...next.keys()]);
    const cells = [];
    const styles = [];
    keys.forEach((key) => {
      const a = before.get(key) || { value: '', formula: null, bold: false, italic: false, color: '', background: '' };
      const b = next.get(key) || { value: '', formula: null, bold: false, italic: false, color: '', background: '' };
      const [r, c] = key.split(':').map(Number);
      if (a.value !== b.value || (a.formula || null) !== (b.formula || null)) {
        cells.push({ row_index: r, col_index: c, value: b.value, formula: b.formula });
      }
      if (a.bold !== b.bold || a.italic !== b.italic || a.color !== b.color || a.background !== b.background) {
        styles.push({ row_index: r, col_index: c, bold: b.bold, italic: b.italic, color: b.color, background: b.background });
      }
    });
    baselineRef.current = next;
    if (cells.length && live.current.onSaveCells) live.current.onSaveCells(cells);
    if (styles.length && live.current.onSaveStyles) live.current.onSaveStyles(styles);
  }, []);

  // Save a pending edit when the grid goes away (sheet switch, route change).
  useEffect(() => () => flush(), [flush]);

  const hooks = useMemo(() => ({
    beforeUpdateCell: (r) => !!(live.current.canEdit) && !(live.current.isAgent && r === 0),
    afterSelectionChange: (sid, selection) => {
      if (!selection) return;
      // FortuneSheet sends a single selection; row/column may be missing when
      // only the focus cell is set.
      const row = selection.row && selection.row.length ? selection.row[0] : selection.row_focus;
      const col = selection.column && selection.column.length ? selection.column[0] : selection.column_focus;
      if (!Number.isInteger(row) || !Number.isInteger(col)) return;
      // Leaving a cell commits its edit right away — the agent does not have to
      // press Enter before clicking the next cell.
      if (saveTimer.current) flush();
      live.current.onSelect && live.current.onSelect(row, col);
    },
    afterRenderCell: (cell, info, ctx) => {
      if (!info) return;
      const { row, column } = info;
      // Call history badge on the first column.
      if (column === 0 && row > 0 && callLogRowsRef.current.has(row)) {
        ctx.save();
        ctx.fillStyle = '#0ea5a4';
        ctx.beginPath();
        ctx.arc(info.startX + 5, info.startY + 5, 2.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      // Comment marker in the top-right corner.
      if (commentsRef.current[keyOf(row, column)]) {
        ctx.save();
        ctx.fillStyle = '#f59e0b';
        ctx.beginPath();
        ctx.arc(info.endX - 5, info.startY + 5, 2.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    },
  }), []);

  const applyRemote = (fn) => {
    flush();
    applyDepth.current += 1;
    try { fn(); } finally {
      window.setTimeout(() => {
        applyDepth.current = Math.max(0, applyDepth.current - 1);
        if (workbookRef.current) {
          const all = workbookRef.current.getAllSheets();
          baselineRef.current = snapshotOf(all && all[0]);
        }
      }, 250);
    }
  };

  const applyRemoteCells = (cells) => {
    if (!workbookRef.current || !Array.isArray(cells) || cells.length === 0) return;
    applyRemote(() => {
      cells.forEach((c) => {
        workbookRef.current.setCellValue(c.row, c.col, c.value ?? '', { type: 'v' });
        workbookRef.current.setCellFormat(c.row, c.col, 'f', c.formula || null);
      });
      workbookRef.current.calculateFormula();
    });
  };

  const applyRemoteStyles = (styles) => {
    if (!workbookRef.current || !Array.isArray(styles) || styles.length === 0) return;
    applyRemote(() => {
      styles.forEach((s) => {
        const set = (attr, value) => workbookRef.current.setCellFormat(s.row_index, s.col_index, attr, value);
        set('bl', s.bold ? 1 : 0);
        set('it', s.italic ? 1 : 0);
        set('fc', s.color || null);
        set('bg', s.background || null);
      });
    });
  };

  const onChange = useCallback((data) => {
    const next = snapshotOf(data && data[0]);
    dataRef.current = next;
    if (applyDepth.current > 0 || structureRef.current) {
      baselineRef.current = next;
      return;
    }
    if (!baselineRef.current) {
      baselineRef.current = next;
      return;
    }

    clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(flush, 500);
  }, [flush]);

  const onOp = useCallback((ops) => {
    if (!Array.isArray(ops) || structureRef.current) return;
    const insert = ops.find((op) => op.op === 'insertRowCol');
    const remove = ops.find((op) => op.op === 'deleteRowCol');
    const op = insert && insert.value ? insert.value : remove && remove.value ? remove.value : null;
    if (!op) return;
    const axis = op.type === 'column' ? 'col' : 'row';
    let index;
    let count;
    if (insert) {
      index = Number(op.index);
      count = Math.max(1, Math.abs(Number(op.count) || 1));
    } else {
      index = Number(op.start);
      count = -Math.max(1, Number(op.end) - Number(op.start) + 1);
    }
    if (!Number.isInteger(index) || index < 0 || !live.current.onStructureChange) return;
    flush();
    structureRef.current = true;
    clearTimeout(saveTimer.current);
    Promise.resolve(live.current.onStructureChange(axis, index, count)).finally(() => {
      structureRef.current = false;
    });
  }, [flush]);

  useImperativeHandle(ref, () => ({
    applyRemoteCells,
    applyRemoteStyles,
    setCellValue: (row, col, value) => {
      if (!workbookRef.current) return;
      workbookRef.current.setCellValue(row, col, value, { type: 'v' });
      workbookRef.current.calculateFormula();
      // A programmatic write does not always reach onChange, so record it in
      // the local snapshot and save it straight away: the agent sees the value
      // in the cell without pressing Enter or leaving it.
      const key = keyOf(row, col);
      const prev = dataRef.current.get(key);
      dataRef.current.set(key, {
        value: String(value ?? ''),
        formula: null,
        bold: !!(prev && prev.bold),
        italic: !!(prev && prev.italic),
        color: (prev && prev.color) || '',
        background: (prev && prev.background) || '',
      });
      flush();
    },
    // Select and scroll to a cell (used when jumping to a comment).
    // FortuneSheet's setSelection takes an array of selections (Range); a bare
    // object corrupts the stored selection and later redraws throw.
    selectCell: (row, col) => {
      if (!workbookRef.current) return;
      if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0) return;
      workbookRef.current.setSelection([{
        row: [row, row],
        column: [col, col],
        row_focus: row,
        column_focus: col,
      }]);
    },
    getCellValue: (row, col) => {
      const cell = dataRef.current.get(keyOf(row, col));
      return cell ? cell.value : '';
    },
    getSelection: () => {
      if (!workbookRef.current) return null;
      const sel = workbookRef.current.getSelection();
      if (!sel || !sel[0]) return null;
      return { row: sel[0].row[0], col: sel[0].column[0] };
    },
    exportRows: () => {
      let maxRow = -1;
      let maxCol = -1;
      dataRef.current.forEach((cell, key) => {
        if (!cell.value && !cell.formula) return;
        const [r, c] = key.split(':').map(Number);
        if (r > maxRow) maxRow = r;
        if (c > maxCol) maxCol = c;
      });
      if (maxRow < 0) return [];
      return Array.from({ length: maxRow + 1 }, (_, r) => (
        Array.from({ length: maxCol + 1 }, (_, c) => (dataRef.current.get(keyOf(r, c)) || {}).value || '')
      ));
    },
  }));

  const contextMenu = useMemo(() => (isAgent
    ? ['copy', 'paste', '|', 'clear', 'cell-format']
    : undefined), [isAgent]);
  const headerMenu = useMemo(() => (isAgent
    ? ['copy', 'paste', '|', 'clear']
    : undefined), [isAgent]);

  return (
    <div className="fortune-grid">
      <Workbook
        ref={workbookRef}
        data={workbookData}
        row={sheet.row}
        column={sheet.column}
        showToolbar={canEdit}
        showFormulaBar={canEdit}
        showSheetTabs={false}
        allowEdit={canEdit}
        lang="en"
        forceCalculation
        hooks={hooks}
        onChange={onChange}
        onOp={onOp}
        cellContextMenu={contextMenu}
        headerContextMenu={headerMenu}
      />
    </div>
  );
});

// Selecting a cell updates the parent's selection state on every click; without
// this memo the Workbook re-renders (and FortuneSheet recomputes its settings)
// for a change that only the library itself needs to draw.
export default memo(SheetGrid);
