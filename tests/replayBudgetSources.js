// Read-only replay of the supplied two-year X sample set. Run from repo root:
// node tests/replayBudgetSources.js /path/to/X > /path/outside/X/replay.json
// No business DB, server, or credentials are needed. Assertions use the
// original leaf cells directly, not source formula caches or the production
// parser's own helper functions.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const X = require('xlsx');
const { parseBudgetWorkbook } = require('../src/services/excelParser');
const { BUDGET_MAPPING, BUDGET_MAPPING_DEPARTMENT } = require('../src/services/budgetMapping');

const hash = buf => crypto.createHash('sha256').update(buf).digest('hex');
const cents = value => {
  assert.equal(typeof value, 'number');
  assert(Number.isFinite(value));
  return Math.round(value * 100);
};
const sum = a => a.reduce((x, y) => x + y, 0);
const rowsWhere = (s, col, test) => Object.keys(s)
  .filter(k => k[0] === col && /^\d+$/.test(k.slice(1)) && test(s[k].v)).map(k => Number(k.slice(1)));
const row = (s, col, label) => {
  const rows = rowsWhere(s, col, v => v === label);
  assert.equal(rows.length, 1);
  return rows[0];
};

async function main() {
  const dir = process.argv[2];
  assert(dir, '请提供脱机 X 样稿目录');
  const paths = fs.readdirSync(dir, { recursive: true }).filter(p => p.endsWith('.xlsx')).sort();
  const read = f => fs.readFileSync(path.join(dir, f));
  const before = paths.map(f => hash(read(f)));
  assert.equal(paths.length, 32);
  assert.equal(new Set(before).size, 32);
  const config = JSON.parse(fs.readFileSync(process.env.BUDGET_EXPECTATIONS_PATH, 'utf8'));
  const records = [];
  for (const [index, f] of paths.entries()) {
    const buf = read(f);
    const year = Number(f.match(/20\d\d年/)[0].slice(0, 4));
    const unit = f.includes('下各单位');
    const caliber = unit ? 'unit' : 'department';
    const name = path.basename(f, '.xlsx').replace(/^\d{6}-/, '').replace(/-人代会报表制作$/, '');
    const record = { file: f, sha256: before[index], year, caliber };
    records.push(record);
    const expected = config.cases[record.sha256];
    assert(expected, 'Workbook not present in the private test manifest');
    const expectedError = expected.error || null;
    const missing = expectedError === 'MISSING_VALUE';
    const promise = parseBudgetWorkbook(buf, unit ? BUDGET_MAPPING : BUDGET_MAPPING_DEPARTMENT,
      { year, caliber, [unit ? 'unitName' : 'departmentName']: name });
    if (expectedError) {
      await assert.rejects(promise, err => {
        record.reason = err.message;
        record.result = err.code;
        return err.code === expectedError && (!missing || err.details?.evidence?.cell_address === 'B20');
      });
      continue;
    }
    const { facts, identity, parsedCells } = await promise;
    assert.equal(identity.sha256, record.sha256);
    assert.equal(identity.year, year);
    assert.equal(identity.caliber, caliber);
    assert.equal(identity.name, name);
    assert.equal(identity.sheets.length, 9);
    assert(identity.sheets.every(s => ['verified', 'empty'].includes(s.status)));
    assert(facts.every(f => f.evidence_cells.length && f.evidence_cells.every(c => parsedCells.includes(c))));
    const values = Object.fromEntries(facts.map(v => [v.key, cents(v.value_numeric)]));
    assert.equal(Object.keys(values).length, facts.length);
    const wb = X.read(buf, { type: 'buffer' });
    const sheet = prefix => wb.Sheets[wb.SheetNames.find(n => n.startsWith(prefix))];
    const fiscal = sheet(unit ? '2.18' : '3.19');
    const rows = rowsWhere(fiscal, 'C', v => /^[一二三四五六七八九十]+、/.test(v));
    const [general, fund, capital] = [...'EFG'].map(col => sum(rows.map(r => cents(fiscal[col + r].v))));
    const sumFund = general + fund + capital;
    assert.equal(values.fiscal_grant_expenditure_general, general);
    assert.equal(values.fiscal_grant_expenditure_gov_fund, fund);
    assert.equal(values.fiscal_grant_expenditure_capital, capital);
    assert.equal(values.fiscal_grant_expenditure_total, sumFund);
    assert.equal(values.fiscal_grant_revenue_total, sumFund);
    assert.equal(values.budget_revenue_fiscal, sumFund);
    assert.equal(sum(Object.keys(values).filter(k => k.startsWith('amount_line_item_')).map(k => values[k])), sumFund);
    const summary = sheet(unit ? '2.15' : '3.15');
    const total = cents(summary['B' + row(summary, 'A', '收入总计')].v);
    const spend = sheet(unit ? '2.17' : '3.17');
    const leaves = rowsWhere(spend, 'C', v => /^\d{2}$/.test(v));
    const [basic, project] = [...'FG'].map(col => sum(leaves.map(r => cents(spend[col + r].v))));
    assert.equal(values.budget_expenditure_basic, basic);
    assert.equal(values.budget_expenditure_project, project);
    assert.equal(basic + project, total);
    assert.equal(values.budget_expenditure_total, total);
    assert.equal(values.budget_revenue_total, total);
    if (!unit) assert.equal(total, cents(summary['D' + row(summary, 'C', '支出总计')].v));
    const three = sheet(unit ? '2.25' : '3.25');
    const readWan = a => cents(three[a].v * 10000);
    const r = unit ? 10 : 9;
    const operation = readWan(unit ? 'H10' : 'G9');
    const costs = [...'BCEF'].map(c => readWan(c + r));
    assert.equal(values.operation_fund, operation);
    assert.equal(values.three_public_total, sum(costs));
    assert.equal(values.three_public_vehicle_total, costs[2] + costs[3]);
    const gap = expected.gapYuan || 0;
    if (gap) {
      assert.equal(identity.warnings.length, 1);
      assert.equal(identity.warnings[0].code, 'SOURCE_CONFLICT');
      assert.equal(identity.warnings[0].blocking, true);
      assert.equal(identity.warnings[0].differenceYuan, gap);
    } else assert.deepEqual(identity.warnings, []);
    Object.assign(record, {
      result: gap ? 'SOURCE_CONFLICT' : 'NUMERIC_PASS',
      warnings: identity.warnings, basicYuan: basic / 100, projectYuan: project / 100, totalYuan: total / 100,
      generalYuan: general / 100, fundYuan: fund / 100, capitalYuan: capital / 100, fiscalYuan: sumFund / 100,
      threePublicYuan: sum(costs) / 100, operationYuan: operation / 100, evidenceCount: parsedCells.length,
      mixedScale: identity.sheets[2].normalization || null
    });
  }
  assert.deepEqual(paths.map(f => hash(read(f))), before);
  const counts = records.reduce((out, r) => { out[r.result] = (out[r.result] || 0) + 1; return out; }, {});
  assert.deepEqual(counts, { NUMERIC_PASS: 19, SOURCE_CONFLICT: 2, YEAR_MISMATCH: 6, MISSING_VALUE: 1, SUPPLEMENT_ONLY: 4 });
  console.log(JSON.stringify({ sourceCount: paths.length, unchanged: true, counts, records }, null, 2));
}
main().catch(err => { console.error(err); process.exitCode = 1; });
