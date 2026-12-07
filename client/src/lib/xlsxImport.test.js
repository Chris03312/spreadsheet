/**
 * @jest-environment node
 */
// Node environment: exceljs needs real Buffers/streams, which jsdom lacks.
import * as XLSX from 'xlsx';
import ExcelJS from 'exceljs';
import { parseWorkbooksForImport, withoutBigTabs } from './xlsxParse';

const book = (sheets) => {
  const wb = XLSX.utils.book_new();
  Object.entries(sheets).forEach(([name, ws]) => XLSX.utils.book_append_sheet(wb, ws, name));
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
};
const parse = async (files) => JSON.parse((await parseWorkbooksForImport(files)).bodyString);
const valueAt = (sheet, row, col) => (sheet.cells.find((c) => c.row === row && c.col === col) || {}).value;
const styleAt = (sheet, row, col) => sheet.styles.find((s) => s.row === row && s.col === col);

test('cells come in as Excel shows them; long phone numbers stay whole', async () => {
  const ws = XLSX.utils.aoa_to_sheet([['Phone', 'Due', 'Rate', 'Name'], [639171234567, 45988, 0.25, 'Ana']]);
  ws.B2.z = 'm/d/yyyy';
  ws.C2.z = '0%';
  const [sheet] = (await parse([{ buf: book({ Leads: ws }), fileName: 'a.xlsx' }])).sheets;
  expect(sheet.name).toBe('Leads');
  expect(valueAt(sheet, 1, 0)).toBe('639171234567');
  expect(valueAt(sheet, 1, 1)).toBe('11/27/2025');
  expect(valueAt(sheet, 1, 2)).toBe('25%');
  expect(valueAt(sheet, 1, 3)).toBe('Ana');
});

test('CSV keeps leading zeros', async () => {
  const buf = Uint8Array.from(Buffer.from('Phone\n09171234567\n'));
  const [sheet] = (await parse([{ buf, fileName: 'b.csv' }])).sheets;
  expect(valueAt(sheet, 1, 0)).toBe('09171234567');
});

test('several files become one spreadsheet with a tab per file', async () => {
  const one = book({ Sheet1: XLSX.utils.aoa_to_sheet([['x']]) });
  const two = book({ A: XLSX.utils.aoa_to_sheet([['y']]), B: XLSX.utils.aoa_to_sheet([['z']]) });
  const same = book({ Sheet1: XLSX.utils.aoa_to_sheet([['w']]) });
  const body = await parse([
    { buf: one, fileName: 'MEC Nov.xlsx' },
    { buf: two, fileName: 'MPL.xlsx' },
    { buf: same, fileName: 'MEC Nov.xlsx' },
  ]);
  expect(body.name).toBe('MEC Nov');
  expect(body.sheets.map((s) => s.name)).toEqual(['MEC Nov', 'MPL - A', 'MPL - B', 'MEC Nov (2)']);
});

test('fonts, fills, alignment and column widths come along', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Leads');
  ws.getColumn(1).width = 30;
  ws.getCell('A1').value = 'Name';
  ws.getCell('A1').font = { bold: true, italic: true, size: 14, color: { argb: 'FFFF0000' }, underline: true };
  ws.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDAF2D0' } };
  ws.getCell('A1').alignment = { horizontal: 'center', vertical: 'top', wrapText: true };
  ws.getCell('B1').value = 'Plain';
  ws.getCell('B2').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } }; // empty but coloured
  const buf = new Uint8Array(await wb.xlsx.writeBuffer());

  const [sheet] = (await parse([{ buf, fileName: 'styled.xlsx' }])).sheets;
  expect(styleAt(sheet, 0, 0)).toEqual({
    row: 0, col: 0, bold: true, italic: true, color: '#FF0000', background: '#DAF2D0',
    extra: { un: 1, fs: 15, ht: 0, vt: 1, tb: 2 },
  });
  expect(styleAt(sheet, 0, 1)).toBeUndefined();
  expect(styleAt(sheet, 1, 1)).toMatchObject({ background: '#FFFF00' });
  expect(sheet.colWidths[0]).toBeGreaterThan(150);
});

test('keeps row heights that differ from the normal row', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('S');
  for (let r = 1; r <= 4; r += 1) ws.getCell(`A${r}`).value = 'x';
  ws.getRow(2).height = 21; // points
  ws.getRow(3).height = 15.75; // Google's normal row
  ws.getRow(4).height = 6;
  const tall = wb.addWorksheet('Tall', { properties: { defaultRowHeight: 30 } });
  tall.getCell('A2').value = 'x';
  const { sheets } = JSON.parse((await parseWorkbooksForImport([{ buf: await wb.xlsx.writeBuffer(), fileName: 'h.xlsx' }])).bodyString);
  expect(sheets[0].rowHeights).toEqual({ 1: 28, 3: 14 });
  expect(sheets[1].rowHeights[1]).toBe(40);
});

test('keeps merged cells, fonts and borders', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('S');
  ws.getCell('A1').value = 'TITLE';
  ws.mergeCells('A1:C2');
  ws.getCell('A1').font = { name: 'Times New Roman', bold: true };
  ws.getCell('A3').value = 'x';
  ws.getCell('A3').border = { top: { style: 'thin', color: { argb: 'FFFF0000' } }, bottom: { style: 'thick' }, left: { style: 'dashed' } };
  ws.getCell('B3').value = 'y';
  ws.getCell('B3').font = { name: 'Calibri' }; // Excel's default: stays plain
  const buf = await wb.xlsx.writeBuffer();
  const { bodyString } = await parseWorkbooksForImport([{ buf, fileName: 'st.xlsx' }]);
  const sheet = JSON.parse(bodyString).sheets[0];
  expect(sheet.merges).toEqual([{ r: 0, c: 0, rs: 2, cs: 3 }]);
  const at = (r, c) => sheet.styles.find((s) => s.row === r && s.col === c);
  expect(at(0, 0)).toMatchObject({ bold: true, extra: { ff: 'Times New Roman' } });
  expect(at(2, 0).extra.bd).toEqual({ t: [1, '#FF0000', 0], b: [3, '#000000', 0], l: [1, '#000000', 1] });
  expect(at(2, 1)).toBeUndefined();
});

test('keeps cells and merges where Excel has them (a title in B3 stays in B3)', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('T');
  ws.getCell('B3').value = 'TEMPLATE';
  ws.mergeCells('B3:L3');
  ws.getCell('B3').font = { bold: true };
  const sheet = JSON.parse((await parseWorkbooksForImport([{ buf: await wb.xlsx.writeBuffer(), fileName: 't.xlsx' }])).bodyString).sheets[0];
  expect(valueAt(sheet, 2, 1)).toBe('TEMPLATE');
  expect(sheet.merges).toEqual([{ r: 2, c: 1, rs: 1, cs: 11 }]);
  expect(styleAt(sheet, 2, 1)).toMatchObject({ bold: true });
});

test('a big tab is blanked out so the small tabs keep their formatting', async () => {
  const wb = new ExcelJS.Workbook();
  const data = wb.addWorksheet('Data');
  for (let r = 1; r <= 2000; r += 1) data.addRow([`name ${r}`, r, 'x'.repeat(20)]);
  const tpl = wb.addWorksheet('Template');
  tpl.getCell('B5').value = 'Hello';
  tpl.getCell('B5').alignment = { wrapText: true, vertical: 'middle' };
  const out = await withoutBigTabs(await wb.xlsx.writeBuffer(), 10 * 1024);
  const back = new ExcelJS.Workbook();
  await back.xlsx.load(out);
  expect(back.getWorksheet('Data').actualRowCount).toBe(0);
  expect(back.getWorksheet('Template').getCell('B5').alignment).toMatchObject({ wrapText: true, vertical: 'middle' });
});
