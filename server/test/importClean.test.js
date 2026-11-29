// node server/test/importClean.test.js
const assert = require('assert');
const { prepareImportSheets } = require('../lib/importClean');

// Header + rows r1..r7, at most 3 rows per tab (header + 2 data rows).
const cells = [{ row: 0, col: 0, value: 'Name' }];
for (let r = 1; r <= 7; r++) cells.push({ row: r, col: 0, value: `r${r}` });
const { sheets } = prepareImportSheets([{ name: 'S', cells }], [], 3);

const grid = (sheet) => sheet.cells.reduce((g, c) => ({ ...g, [c.row]: c.value }), {});
assert.deepStrictEqual(sheets.map((s) => s.name), ['S (1)', 'S (2)', 'S (3)', 'S (4)']);
assert.deepStrictEqual(sheets.map(grid), [
  { 0: 'Name', 1: 'r1', 2: 'r2' },
  { 0: 'Name', 1: 'r3', 2: 'r4' },
  { 0: 'Name', 1: 'r5', 2: 'r6' },
  { 0: 'Name', 1: 'r7' },
]);
sheets.forEach((s) => assert.strictEqual(s.cells.filter((c) => c.row === 0).length, 1, 'one header cell per tab'));

// Exactly at the limit: no split.
const fits = [{ row: 0, col: 0, value: 'H' }, { row: 1, col: 0, value: 'a' }, { row: 2, col: 0, value: 'b' }];
assert.strictEqual(prepareImportSheets([{ name: 'F', cells: fits }], [], 3).sheets.length, 1);

// No limit by default: 25,000 data rows stay one tab called what was uploaded.
const big = [{ row: 0, col: 0, value: 'Name' }, { row: 0, col: 1, value: 'Phone' }];
for (let r = 1; r <= 25000; r++) big.push({ row: r, col: 0, value: `lead ${r}` });
const out = prepareImportSheets([{ name: 'Leads', cells: big }], ['phone']).sheets;
assert.strictEqual(out.length, 1);
assert.strictEqual(out[0].name, 'Leads');
assert.strictEqual(out[0].cells.filter((c) => c.row === 0).length, 2);
assert.strictEqual(out[0].cells.filter((c) => c.row > 0).length, 25000);
assert.strictEqual(out[0].cells.find((c) => c.row === 1).value, 'lead 1');

// An explicit limit still splits (used by the tab-splitting code path).
const limited = prepareImportSheets([{ name: 'Leads', cells: big }], ['phone'], 10000).sheets;
assert.strictEqual(limited.length, 3);
limited.forEach((s) => {
  const header = s.cells.filter((c) => c.row === 0).map((c) => c.value);
  assert.deepStrictEqual(header, ['Name', 'Phone']);
  assert.ok(Math.max(...s.cells.map((c) => c.row)) < 10000);
});
const leads = limited.flatMap((s) => s.cells.filter((c) => c.row > 0).map((c) => c.value));
assert.strictEqual(leads.length, 25000);
assert.strictEqual(new Set(leads).size, 25000);
assert.strictEqual(limited[1].cells.find((c) => c.row === 1).value, 'lead 10000');

// Formatting and column widths survive cleanup, and split with their rows.
{
  const styles = [{ row: 0, col: 0, bold: true }, { row: 3, col: 0, background: '#FFFF00' }];
  const kept = prepareImportSheets([{ name: 'S', cells, styles, colWidths: { 0: 120 } }], []).sheets[0];
  assert.deepStrictEqual(kept.styles, styles);
  assert.deepStrictEqual(kept.colWidths, { 0: 120 });
  const split = prepareImportSheets([{ name: 'S', cells, styles, colWidths: { 0: 120 } }], [], 3).sheets;
  assert.deepStrictEqual(split.map((s) => s.styles), [
    [{ row: 0, col: 0, bold: true }],
    [{ row: 0, col: 0, bold: true }, { row: 1, col: 0, background: '#FFFF00' }], // row 3 -> tab 2, row 1
    [{ row: 0, col: 0, bold: true }],
    [{ row: 0, col: 0, bold: true }],
  ]);
  split.forEach((s) => assert.deepStrictEqual(s.colWidths, { 0: 120 }));
}

console.log('import split tests passed');
