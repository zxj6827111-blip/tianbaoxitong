const { parseBudgetWorkbook } = require('../src/services/excelParser');
const { BUDGET_MAPPING, BUDGET_MAPPING_DEPARTMENT } = require('../src/services/budgetMapping');
const { identifyBudgetSource, readBudgetSource } = require('../src/services/budgetSource');

const { create, calc } = require('./helpers/createBudgetSource');

describe('预算公开主表闭环', () => {
  test('三类拨款相加；同一末级科目跨三类汇总一次；去掉旧公式缓存；机关运行经费不加历史列', async () => {
    const source = create(data => { data[4].G11 = calc('10+10'); });
    const p = await parseBudgetWorkbook(source, BUDGET_MAPPING, { year: 2025, unitName: '试验机构（本部）', departmentName: '试验机构' });
    expect(Object.fromEntries(p.facts.map(f => [f.key, f.value_numeric]))).toMatchObject({
      budget_revenue_total: 120, budget_expenditure_basic: 80, budget_expenditure_project: 40,
      fiscal_grant_revenue_total: 120, fiscal_grant_expenditure_total: 120, fiscal_grant_expenditure_general: 100,
      fiscal_grant_expenditure_gov_fund: 15, fiscal_grant_expenditure_capital: 5,
      amount_line_item_2296002: 120, three_public_total: 0, operation_fund: 123400
    });
    expect(p.identity.sheets[8].status).toBe('verified');
    expect(p.facts.every(f => f.evidence_cells.length && f.evidence_cells.every(c => p.parsedCells.includes(c)))).toBe(true);
    expect(p.parsedCells.find(c => c.cell_address === 'G11' && c.sheet_name.startsWith('2.20'))).toMatchObject({
      normalized_value: '20', value_type: 'formula', raw_value: expect.stringContaining('10+10')
    });
  });
  test('3.17 分项用元、合计用万元时必须和 3.16 的明细相互印证', async () => {
    const bytes = create(data => {
      Object.assign(data[2], { G4: '单位：万元', F12: 0.008, G12: 0.004 });
    }, 'department');
    const result = readBudgetSource(bytes, { year: '2025', caliber: 'department' });
    expect(result.identity.units[2]).toBe('元');
    expect(result.workbook.Sheets[result.identity.sheetNames[2]].F12.v).toBe(80);
    const parsed = await parseBudgetWorkbook(bytes, BUDGET_MAPPING_DEPARTMENT);
    expect(parsed.facts.find(f => f.key === 'budget_expenditure_project').value_numeric).toBe(40);
  });
  test('收入细分冲突可核对、保留原额，标记正式导出阻断', () => {
    const { identity, workbook } = readBudgetSource(create(data => { data[0].B12 = 16; }));
    expect(identity.warnings).toEqual([expect.objectContaining({ code: 'SOURCE_CONFLICT', blocking: true, differenceYuan: 1 })]);
    expect(workbook.Sheets[identity.sheetNames[0]].B12.v).toBe(16);
  });
  test.each([
    ['YEAR_MISMATCH', d => { d[7].A2 = d[7].A2.replace('2025', '2024'); }],
    ['CATEGORY_MISMATCH', d => { d[5].A2 = d[5].A2.replaceAll('预算', '决算'); }],
    ['SOURCE_NAME_CONFLICT', d => { d[1].A4 = '编制单位：另一机构'; }],
    ['SOURCE_UNIT_UNKNOWN', d => { delete d[1].G4; }],
    ['MISSING_SHEET', (d, n) => { n.pop(); }],
    ['MISSING_VALUE', d => { delete d[0].B17; }],
    ['MISSING_VALUE', d => { delete d[2].G11; }],
    ['BUDGET_NOT_BALANCED', d => { d[2].G12 = 0; }],
    ['BUDGET_NOT_BALANCED', d => { d[2].G4 = '单位：万元'; }],
    ['UNSUPPORTED_FORMULA', d => { d[3].D9 = calc('OTHER!C1'); }],
    ['UNSUPPORTED_FORMULA', d => { d[3].D9 = calc('D9'); }],
    ['MISSING_ANCHOR', d => { d[3].E7 = '政府性基金预算'; }],
    ['BUDGET_NOT_BALANCED', d => { d[3].C9 = '一、教育支出'; }],
    ['INVALID_AMOUNT', d => { d[3].F9 = '1,5'; }]
  ])('拒绝 %s 而非填零或复用缓存', async (code, edit) => {
    await expect(parseBudgetWorkbook(create(edit))).rejects.toMatchObject({ code });
  });
  test('按实际年度、口径和机构拒绝错配', async () => {
    const bytes = create();
    expect(() => identifyBudgetSource(bytes, { year: 2026 })).toThrow(/2025/);
    expect(() => identifyBudgetSource(bytes, { unitName: '其他机构' })).toThrow(/其他机构/);
    await expect(parseBudgetWorkbook(bytes, BUDGET_MAPPING_DEPARTMENT)).rejects.toMatchObject({ code: 'CALIBER_MISMATCH' });
  });
  test('1.x 草案附表不是主表', async () => {
    const bytes = create((d, names) => { names.splice(0, names.length, '1.3部门财务收支总表'); });
    await expect(parseBudgetWorkbook(bytes, BUDGET_MAPPING_DEPARTMENT)).rejects.toMatchObject({ code: 'SUPPLEMENT_ONLY' });
  });
});
