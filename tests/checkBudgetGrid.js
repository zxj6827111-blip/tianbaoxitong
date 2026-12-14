// Offline replay: node tests/checkBudgetGrid.js before.xlsx after.xlsx
// Compare public values, including the nine tables' hidden audit totals. Then
// check all four borders at every visible data cell, not the PDF text stream.
const assert = require('node:assert/strict');
const Excel = require('exceljs');

async function summary(file) {
  const wb = new Excel.Workbook();
  await wb.xlsx.readFile(file);
  assert.ok([16, 17].includes(wb.worksheets.length));
  const cells = {};
  const missing = [];
  let count = 0;
  for (let i = 0; i < 9; i++) {
    const sheet = wb.worksheets[6 + i];
    const start = i === 8 ? 7 : i === 3 ? 8 : i === 0 ? (wb.worksheets.length === 17 ? 8 : 10) : 9;
    sheet.eachRow((row, r) => {
      row.eachCell(cell => {
        if (cell.master !== cell || cell.value == null) return;
        const key = sheet.name + '!' + cell.address;
        cells[key] = cell.value;
        if (r < start || row.hidden || /^注[:：]/.test(row.getCell(1).text)) return;
        count++;
        if (!['top','bottom','left','right'].every(b => cell.border?.[b]?.style)) missing.push(key);
      });
    });
  }
  return { cells, count, missing };
}

async function compare(before, after) {
  const first = await summary(before);
  const last = await summary(after);
  assert.deepEqual(first.cells, last.cells);
  assert.equal(first.count, last.count);
  assert.ok(last.count > 0);
  assert.deepEqual(last.missing, []);
  return { compared: Object.keys(last.cells).length, visible: last.count, before: first.missing.length, after: last.missing.length };
}
if (require.main === module) compare(...process.argv.slice(2)).then(console.log).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
module.exports = { compare };
