// Per-sheet (tab) routes: tabs, cells, row/column insert & delete, formatting
// and layout. Mounted under /api/spreadsheets behind `authenticate`.
//
// Admins and owners manage everything. Agents (assigned to the spreadsheet's
// campaign) read and edit cells only in the rows they can see — in sheets
// with an Agent column, the rows carrying their full name — and never the
// header row or the Agent column itself. Every write is broadcast to other
// viewers, trimmed to each viewer's rows.
const express = require('express');
const pool = require('../db/pool');
const { requireSpreadsheetAccess } = require('../middleware/auth');
const { agentColumn, visibleRows, onlyVisible } = require('../lib/rows');
const {
  cellRef, logActivity, sheetBelongsTo, touchSpreadsheet, upsertCells,
  shiftSheet, broadcastToSheet, rowFilters, notifyAdmins,
} = require('../lib/cells');

const router = express.Router();
const canView = requireSpreadsheetAccess('view');
const canManage = requireSpreadsheetAccess('manage');

// 404s unless :sheetId belongs to :id; then sets req.visible (see lib/rows.js).
async function sheetParam(req, res, next) {
  try {
    if (!(await sheetBelongsTo(req.params.id, req.params.sheetId))) {
      return res.status(404).json({ error: 'Sheet not found.' });
    }
    req.visible = await visibleRows(req.user, req.spreadsheetAccess, req.params.id, req.params.sheetId);
    next();
  } catch (err) {
    res.status(500).json({ error: 'Server error.' });
  }
}

// Why an agent may not change these cells, or null if they may.
// Agents can't touch the header row, the Agent column, or rows they can't see.
function agentEditError(req, cells) {
  if (req.spreadsheetAccess !== 'agent') return null;
  for (const c of cells) {
    const row = Number(c.row_index);
    if (row === 0) return 'The header row can only be changed by an admin.';
    if (req.visible && Number(c.col_index) === req.visible.agentCol) return 'The Agent column can only be changed by an admin.';
    if (req.visible && !req.visible.rows.has(row)) return 'You can only change your own rows.';
  }
  return null;
}

// Runs handler(req, client) in a transaction. The handler returns
// { status?, body, after? }; the response is sent (and `after`, e.g. a
// broadcast, runs) only once the COMMIT has succeeded.
function withTransaction(label, handler) {
  return async (req, res) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const out = await handler(req, client);
      await client.query('COMMIT');
      res.status(out.status || 200).json(out.body);
      if (out.after) out.after();
    } catch (err) {
      await client.query('ROLLBACK');
      console.error(`${label} error:`, err);
      if (!res.headersSent) res.status(500).json({ error: 'Server error.' });
    } finally {
      client.release();
    }
  };
}

// Keeps the last entry per cell (upserts can't touch a key twice).
function uniqueCells(list) {
  const byKey = new Map();
  for (const c of list) {
    const r = Number(c.row_index);
    const col = Number(c.col_index);
    if (Number.isInteger(r) && r >= 0 && Number.isInteger(col) && col >= 0) byKey.set(`${r}:${col}`, { ...c, row_index: r, col_index: col });
  }
  return [...byKey.values()];
}

function tabsChanged(req) {
  const io = req.app.get('io');
  if (io) io.to(`spreadsheet:${req.params.id}`).emit('sheets-changed');
}

// ---- Sheets (tabs) ----

router.get('/:id/sheets', canView, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT id, spreadsheet_id, name, position FROM sheets WHERE spreadsheet_id = $1 ORDER BY position, id',
      [req.params.id]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('List sheets error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.post('/:id/sheets', canManage, async (req, res) => {
  try {
    const name = String(req.body.name || '').trim().slice(0, 255);
    if (!name) return res.status(400).json({ error: 'Sheet name is required.' });
    const result = await pool.query(
      `INSERT INTO sheets (spreadsheet_id, name, position)
       SELECT $1, $2, COALESCE(MAX(position), -1) + 1 FROM sheets WHERE spreadsheet_id = $1
       RETURNING id, spreadsheet_id, name, position`,
      [req.params.id, name]
    );
    await logActivity(req.params.id, req.user.id, 'add_sheet', `Added sheet "${name}"`);
    tabsChanged(req);
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('Create sheet error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.put('/:id/sheets/:sheetId', canManage, sheetParam, async (req, res) => {
  try {
    const name = String(req.body.name || '').trim().slice(0, 255);
    if (!name) return res.status(400).json({ error: 'Sheet name is required.' });
    const result = await pool.query(
      'UPDATE sheets SET name = $1 WHERE id = $2 RETURNING id, spreadsheet_id, name, position',
      [name, req.params.sheetId]
    );
    await logActivity(req.params.id, req.user.id, 'rename_sheet', `Renamed sheet to "${name}"`);
    tabsChanged(req);
    res.json(result.rows[0]);
  } catch (err) {
    console.error('Rename sheet error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.delete('/:id/sheets/:sheetId', canManage, sheetParam, async (req, res) => {
  try {
    const count = await pool.query('SELECT count(*)::int AS n FROM sheets WHERE spreadsheet_id = $1', [req.params.id]);
    if (count.rows[0].n <= 1) {
      return res.status(400).json({ error: 'Cannot delete the only sheet.' });
    }
    await pool.query('DELETE FROM sheets WHERE id = $1', [req.params.sheetId]);
    await logActivity(req.params.id, req.user.id, 'delete_sheet', 'Deleted sheet');
    tabsChanged(req);
    res.json({ message: 'Sheet deleted.' });
  } catch (err) {
    console.error('Delete sheet error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// ---- Cells ----

// Cells the caller can see, with their real row numbers. `visibleRows` tells
// the grid which rows to show (null = all), `agentCol` which column is locked.
router.get('/:id/sheets/:sheetId/cells', canView, sheetParam, async (req, res) => {
  try {
    const params = [req.params.id, req.params.sheetId];
    let rowClause = '';
    if (req.visible) {
      params.push([...req.visible.rows]);
      rowClause = 'AND row_index = ANY($3::int[])';
    }
    const result = await pool.query(
      `SELECT row_index, col_index, value FROM cells WHERE spreadsheet_id = $1 AND sheet_id = $2 ${rowClause}`,
      params
    );
    const agentCol = req.visible ? req.visible.agentCol : await agentColumn(req.params.id, req.params.sheetId);
    res.json({
      cells: result.rows,
      visibleRows: req.visible ? [...req.visible.rows].sort((a, b) => a - b) : null,
      agentCol,
    });
  } catch (err) {
    console.error('Load cells error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// The single save path for cell edits (typing, paste, fill, replace).
router.put('/:id/sheets/:sheetId/cells', canView, sheetParam, withTransaction('Update cells', async (req, client) => {
  const { cells } = req.body;
  if (!Array.isArray(cells) || cells.length === 0) {
    return { status: 400, body: { error: 'cells array is required.' } };
  }
  const denied = agentEditError(req, cells);
  if (denied) return { status: 403, body: { error: denied } };

  const list = cells.map((c) => ({ row: c.row_index, col: c.col_index, value: c.value ?? '' }));
  await upsertCells(client, req.params.id, req.params.sheetId, list, req.user.id, { skipBlank: false });
  await touchSpreadsheet(req.params.id, client);

  // Header or Agent-column changes move rows between agents: everyone reloads.
  const agentCol = req.spreadsheetAccess === 'agent' ? null : await agentColumn(req.params.id, req.params.sheetId);
  const reassigns = list.some((c) => Number(c.row) === 0 || (agentCol !== null && Number(c.col) === agentCol));

  return {
    body: { message: 'Cells updated.' },
    after: () => {
      if (reassigns) {
        broadcastToSheet(req, req.params.sheetId, 'sheet-reload', { reason: 'agents', updatedBy: req.user.username });
      } else {
        broadcastToSheet(req, req.params.sheetId, 'cells-batch-changed', { cells: list, updatedBy: req.user.username }, rowFilters.cells);
      }
      notifyAdmins(req, {
        spreadsheetId: Number(req.params.id),
        sheetId: Number(req.params.sheetId),
        type: list.length === 1 ? 'cell-edit' : 'batch-edit',
        cellCount: list.length,
        cellRef: cellRef(Number(list[0].row) || 0, Number(list[0].col) || 0),
      });
    },
  };
}));

// Insert or delete rows/columns (admin/owner). Body: { axis: 'row' | 'col', index, count }
// with count > 0 to insert and count < 0 to delete. Shifts cells, formatting,
// comments, sizes and call history so every user stays on the same rows.
router.post('/:id/sheets/:sheetId/structure', canManage, sheetParam, withTransaction('Structure change', async (req, client) => {
  const { axis } = req.body;
  const index = Number(req.body.index);
  const count = Number(req.body.count);
  if (!['row', 'col'].includes(axis) || !Number.isInteger(index) || index < 0
      || !Number.isInteger(count) || count === 0 || Math.abs(count) > 10000) {
    return { status: 400, body: { error: 'axis (row|col), index >= 0 and a non-zero count are required.' } };
  }
  await shiftSheet(client, req.params.id, req.params.sheetId, axis, index, count);
  await touchSpreadsheet(req.params.id, client);
  const what = `${Math.abs(count)} ${axis === 'row' ? 'row' : 'column'}${Math.abs(count) > 1 ? 's' : ''}`;
  const where = axis === 'row' ? `row ${index + 1}` : `column ${cellRef(0, index).replace(/\d+$/, '')}`;
  await logActivity(req.params.id, req.user.id, count > 0 ? 'insert' : 'delete',
    `${count > 0 ? 'Inserted' : 'Deleted'} ${what} at ${where}`, client);
  return {
    body: { message: 'Structure updated.' },
    after: () => broadcastToSheet(req, req.params.sheetId, 'sheet-reload', { reason: 'structure', updatedBy: req.user.username }),
  };
}));

// ---- Formatting ----

router.get('/:id/sheets/:sheetId/styles', canView, sheetParam, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT row_index, col_index, bold, italic, color, background, highlighted, highlight_color
       FROM cell_styles WHERE spreadsheet_id = $1 AND sheet_id = $2`,
      [req.params.id, req.params.sheetId]
    );
    res.json(onlyVisible(result.rows, req.visible));
  } catch (err) {
    console.error('List styles error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.put('/:id/sheets/:sheetId/styles', canView, sheetParam, async (req, res) => {
  try {
    const styles = Array.isArray(req.body.styles) ? uniqueCells(req.body.styles) : [];
    if (styles.length === 0) return res.status(400).json({ error: 'styles array is required.' });
    const denied = agentEditError(req, styles);
    if (denied) return res.status(403).json({ error: denied });
    await pool.query(
      `INSERT INTO cell_styles (spreadsheet_id, sheet_id, row_index, col_index, bold, italic, color, background, updated_at)
       SELECT $1, $2, r, c, b, i, fg, bg, NOW()
       FROM unnest($3::int[], $4::int[], $5::bool[], $6::bool[], $7::text[], $8::text[]) AS t(r, c, b, i, fg, bg)
       ON CONFLICT (spreadsheet_id, sheet_id, row_index, col_index)
       DO UPDATE SET bold = EXCLUDED.bold, italic = EXCLUDED.italic, color = EXCLUDED.color,
                     background = EXCLUDED.background, updated_at = NOW()`,
      [
        req.params.id, req.params.sheetId,
        styles.map((s) => s.row_index), styles.map((s) => s.col_index),
        styles.map((s) => !!s.bold), styles.map((s) => !!s.italic),
        styles.map((s) => s.color || null), styles.map((s) => s.background || null),
      ]
    );
    await logActivity(req.params.id, req.user.id, 'format', `Formatted ${styles.length} cell${styles.length > 1 ? 's' : ''}`);
    res.json({ message: 'Styles updated.' });
    broadcastToSheet(req, req.params.sheetId, 'styles-changed', {
      styles: styles.map(({ row_index, col_index, bold, italic, color, background }) => ({
        row_index, col_index, bold: !!bold, italic: !!italic, color: color || '', background: background || '',
      })),
    }, rowFilters.styles);
    notifyAdmins(req, { spreadsheetId: Number(req.params.id), sheetId: Number(req.params.sheetId), type: 'style-change' });
  } catch (err) {
    console.error('Update styles error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Clear formatting from cells.
router.delete('/:id/sheets/:sheetId/styles', canView, sheetParam, async (req, res) => {
  try {
    const cells = Array.isArray(req.body.cells) ? uniqueCells(req.body.cells) : [];
    if (cells.length === 0) return res.status(400).json({ error: 'cells array is required.' });
    const denied = agentEditError(req, cells);
    if (denied) return res.status(403).json({ error: denied });
    await pool.query(
      `DELETE FROM cell_styles
       WHERE spreadsheet_id = $1 AND sheet_id = $2
         AND (row_index, col_index) IN (SELECT * FROM unnest($3::int[], $4::int[]))`,
      [req.params.id, req.params.sheetId, cells.map((c) => c.row_index), cells.map((c) => c.col_index)]
    );
    res.json({ message: 'Styles cleared.' });
    broadcastToSheet(req, req.params.sheetId, 'styles-changed', {
      styles: cells.map(({ row_index, col_index }) => ({ row_index, col_index, remove: true })),
    }, rowFilters.styles);
  } catch (err) {
    console.error('Clear styles error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Set/clear the "done" highlight with a user-picked color. Only touches the
// highlight fields so bold/italic/colors on the same cell are kept.
router.put('/:id/sheets/:sheetId/highlight', canView, sheetParam, async (req, res) => {
  try {
    const { highlighted, color } = req.body;
    const cells = Array.isArray(req.body.cells) ? uniqueCells(req.body.cells) : [];
    if (cells.length === 0 || typeof highlighted !== 'boolean') {
      return res.status(400).json({ error: 'cells array and highlighted boolean are required.' });
    }
    const denied = agentEditError(req, cells);
    if (denied) return res.status(403).json({ error: denied });
    const highlightColor = highlighted ? (color || null) : null;
    await pool.query(
      `INSERT INTO cell_styles (spreadsheet_id, sheet_id, row_index, col_index, highlighted, highlight_color, updated_at)
       SELECT $1, $2, r, c, $5, $6, NOW() FROM unnest($3::int[], $4::int[]) AS t(r, c)
       ON CONFLICT (spreadsheet_id, sheet_id, row_index, col_index)
       DO UPDATE SET highlighted = EXCLUDED.highlighted, highlight_color = EXCLUDED.highlight_color, updated_at = NOW()`,
      [req.params.id, req.params.sheetId, cells.map((c) => c.row_index), cells.map((c) => c.col_index), highlighted, highlightColor]
    );
    await logActivity(req.params.id, req.user.id, 'highlight', `${highlighted ? 'Highlighted' : 'Unhighlighted'} ${cells.length} cell${cells.length > 1 ? 's' : ''}`);
    res.json({ message: 'Highlight updated.' });
    broadcastToSheet(req, req.params.sheetId, 'styles-changed', {
      styles: cells.map(({ row_index, col_index }) => ({ row_index, col_index, highlighted, highlightColor: highlightColor || '' })),
    }, rowFilters.styles);
    notifyAdmins(req, { spreadsheetId: Number(req.params.id), sheetId: Number(req.params.sheetId), type: 'style-change' });
  } catch (err) {
    console.error('Update highlight error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// ---- Layout (column widths + row heights) ----

router.get('/:id/sheets/:sheetId/layout', canView, sheetParam, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT layout_type, index, size FROM spreadsheet_layouts WHERE spreadsheet_id = $1 AND sheet_id = $2',
      [req.params.id, req.params.sheetId]
    );
    const colWidths = {};
    const rowHeights = {};
    result.rows.forEach((r) => {
      if (r.layout_type === 'col_width') colWidths[r.index] = r.size;
      // Row heights are by real row number; agents' compact view doesn't use them.
      else if (r.layout_type === 'row_height' && !req.visible) rowHeights[r.index] = r.size;
    });
    res.json({ colWidths, rowHeights });
  } catch (err) {
    console.error('Load layout error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.put('/:id/sheets/:sheetId/layout', canManage, sheetParam, withTransaction('Save layout', async (req, client) => {
  const { colWidths, rowHeights } = req.body;
  await client.query(
    'DELETE FROM spreadsheet_layouts WHERE spreadsheet_id = $1 AND sheet_id = $2',
    [req.params.id, req.params.sheetId]
  );

  const values = [];
  const params = [];
  const add = (sizes, type, min) => {
    if (!sizes || typeof sizes !== 'object') return;
    Object.entries(sizes).forEach(([idx, size]) => {
      const i = Number(idx);
      const s = Number(size);
      if (!Number.isInteger(i) || i < 0 || !Number.isInteger(s) || s < min) return;
      const b = params.length;
      params.push(req.params.id, req.params.sheetId, type, i, s);
      values.push(`($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, NOW())`);
    });
  };
  add(colWidths, 'col_width', 20);
  add(rowHeights, 'row_height', 14);

  if (values.length > 0) {
    await client.query(
      `INSERT INTO spreadsheet_layouts (spreadsheet_id, sheet_id, layout_type, index, size, updated_at)
       VALUES ${values.join(', ')}`,
      params
    );
  }
  return { body: { message: 'Layout saved.' } };
}));

module.exports = router;
