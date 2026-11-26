// node server/test/rowOrder.test.js  (needs the database; cleans up after itself)
require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env') });
const assert = require('assert');
const pool = require('../db/pool');
const { upsertCells } = require('../lib/cells');
const R = require('../lib/rowOrder');

// Runs fn(client) in a committed transaction, flushing the order cache after.
async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    R.flushOrder(client);
    client.release();
  }
}

(async () => {
  const u = (await pool.query('SELECT id FROM users ORDER BY id LIMIT 1')).rows[0].id;
  const sp = (await pool.query("INSERT INTO spreadsheets (name, created_by) VALUES ('ZZ row order test', $1) RETURNING id", [u])).rows[0].id;
  try {
    const sh = (await pool.query("INSERT INTO sheets (spreadsheet_id, name, position) VALUES ($1, 'T', 0) RETURNING id", [sp])).rows[0].id;
    await tx(async (c) => {
      await upsertCells(c, sp, sh, [0, 1, 2, 3, 4].map((r) => ({ row: r, col: 0, value: `r${r}` })), u);
      await R.createOrder(c, sh, 4);
    });
    const valuesInOrder = async () => {
      const o = await R.getOrder(sh);
      const { rows } = await pool.query('SELECT row_index, value FROM cells WHERE sheet_id = $1', [sh]);
      const byRid = new Map(rows.map((r) => [r.row_index, r.value]));
      return o.rids.map((rid) => byRid.get(rid) || '');
    };
    assert.deepStrictEqual(await valuesInOrder(), ['r0', 'r1', 'r2', 'r3', 'r4']);

    // Insert 1 row at position 2: nothing below moves in the database.
    await tx((c) => R.insertRows(c, sh, 2, 1));
    assert.deepStrictEqual(await valuesInOrder(), ['r0', 'r1', '', 'r2', 'r3', 'r4'], 'insert in the middle');
    const stored = (await pool.query("SELECT row_index FROM cells WHERE sheet_id = $1 AND value = 'r4'", [sh])).rows[0].row_index;
    assert.strictEqual(stored, 4, 'r4 kept its stored row id');

    // Write into the new row and past the end (adds rows at the bottom).
    await tx(async (c) => {
      const [ridNew, ridFar] = await R.ridsForWrite(c, sh, [2, 8]);
      await upsertCells(c, sp, sh, [{ row: ridNew, col: 0, value: 'new' }, { row: ridFar, col: 0, value: 'far' }], u);
    });
    assert.deepStrictEqual(await valuesInOrder(), ['r0', 'r1', 'new', 'r2', 'r3', 'r4', '', '', 'far'], 'typing in new rows');

    // Delete position 1 (r1): its cell goes, the rest close up.
    await tx((c) => R.deleteRows(c, sp, sh, 1, 1));
    assert.deepStrictEqual(await valuesInOrder(), ['r0', 'new', 'r2', 'r3', 'r4', '', '', 'far'], 'delete');
    assert.strictEqual((await pool.query("SELECT 1 FROM cells WHERE sheet_id = $1 AND value = 'r1'", [sh])).rows.length, 0, 'deleted row cells removed');

    // 60 inserts at the same spot exhaust the gap and force a renumber.
    for (let i = 0; i < 60; i += 1) await tx((c) => R.insertRows(c, sh, 1, 1));
    const after = await valuesInOrder();
    assert.strictEqual(after.length, 8 + 60);
    assert.deepStrictEqual([after[0], ...after.slice(61)], ['r0', 'new', 'r2', 'r3', 'r4', '', '', 'far'], 'order kept through renumbering');
    const { rows: [{ dupes }] } = await pool.query('SELECT count(*) - count(DISTINCT ord) AS dupes FROM sheet_rows WHERE sheet_id = $1', [sh]);
    assert.strictEqual(Number(dupes), 0, 'no two rows share an ord');
    console.log('row order tests passed');

    // Speed on the biggest real sheet (MEC, 106,838 rows), rolled back.
    const big = (await pool.query("SELECT sheet_id FROM sheet_rows GROUP BY 1 ORDER BY count(*) DESC LIMIT 1")).rows[0].sheet_id;
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const t = Date.now();
      await R.insertRows(c, big, 5, 1);
      console.log(`insert at row 6 of sheet ${big}: ${Date.now() - t} ms (rolled back)`);
    } finally {
      await c.query('ROLLBACK');
      R.flushOrder(c);
      c.release();
    }
  } finally {
    await pool.query('DELETE FROM spreadsheets WHERE id = $1', [sp]);
    await pool.end();
  }
})().catch((e) => { console.error('FAIL', e.stack || e.message); process.exit(1); });
