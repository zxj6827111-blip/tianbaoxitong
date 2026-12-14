const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const XLSX = require('xlsx');
const { create, calc } = require('./helpers/createBudgetSource');
const { fillExcelTemplate } = require('../src/services/excelFiller');
const { resolveTemplatePath } = require('../src/services/reportExcelService');

const sha = buffer => crypto.createHash('sha256').update(buffer).digest('hex');
const supplemental = () => ({
  manual_inputs: Object.fromEntries([
    ['unit_full_name', '试验机构'],
    ['main_functions', '一、职能说明。这是验证预算报告的测试样稿，不是真实业务。'],
    ['organizational_structure', '本机构为预算编制测试机构，包含一个内部测试部门。'],
    ['glossary', '财政拨款收入：预算报告中来源于财政拨款的预算数。'],
    ['budget_explanation', '2025年，试验机构收入预算0.01万元，支出预算0.01万元。'],
    ['budget_change_reason', '预算结构调整'],
    ['other_notes', '一、其他相关经费预算情况。本段为人工补录的测试说明。']
  ].map(([k, value_text]) => [k, { value_text }])),
  line_items_reason: [{
    item_key: 'amount_line_item_2296002', item_label: '其他支出（类）某款（款）某项（项）',
    amount_current_wanyuan: 0.012, reason_text: '验证完整说明，包含0.01万元的组成部分'
  }]
});

describe('budget workbook public projection', () => {
  jest.setTimeout(60000);
  let tmp;
  beforeEach(async () => {
    const base = path.resolve(__dirname, '..', '.tmp');
    await fs.mkdir(base, { recursive: true });
    tmp = await fs.mkdtemp(path.join(base, 'export-'));
  });
  afterEach(async () => {
    await fs.rm(tmp, { force: true, recursive: true });
  });

  const exportUnit = async (buffer, override = {}) => {
    const sourcePath = path.join(tmp, 'source.xlsx');
    const outputPath = path.join(tmp, 'report.xlsx');
    await fs.writeFile(sourcePath, buffer);
    const { identity, templateSha } = await fillExcelTemplate({
      templatePath: resolveTemplatePath('unit'), sourcePath, outputPath,
      values: supplemental(), expectedSourceSha: sha(buffer), year: 2025, caliber: 'unit', ...override
    });
    expect(sha(await fs.readFile(sourcePath))).toBe(sha(buffer));
    expect(identity.sha256).toBe(sha(buffer));
    expect(templateSha).toBe(sha(await fs.readFile(resolveTemplatePath('unit'))));
    const report = XLSX.read(await fs.readFile(outputPath), { type: 'buffer', cellFormula: true });
    const sheets = report.SheetNames.map(name => report.Sheets[name]);
    expect(sheets).toHaveLength(16);
    for (const s of sheets) {
      expect(Object.values(s).some(c => c.f || /[xX]{2}|待填写|#REF!/.test(c.v))).toBe(false);
    }
    return sheets;
  };

  it('uses recalculated cells, not stale caches or duplicate merges in an unrelated 2.19 sheet', async () => {
    const src = create(data => {
      data[4].G11 = calc('10+10');
      data[5].G11 = '0,015.00';
    });
    const wb = XLSX.read(src, { type: 'buffer' });
    const unrelated = XLSX.utils.aoa_to_sheet([['未选用的内部表', null, null]]);
    unrelated['!merges'] = ['A1:B1', 'A1:C1'].map(a => XLSX.utils.decode_range(a));
    XLSX.utils.book_append_sheet(wb, unrelated, '2.19单位内部测算页');
    const sheets = await exportUnit(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
    expect(sheets[10].G11.v).toBe(20);
    expect(sheets[11].G11.v).toBe(15);
    expect(sheets[9].E12.v).toBe(100);
    expect(sheets[7].C11.v).toBe('02');
    expect(sheets[14].A7.v).toBe(0);
    expect(sheets[14].G7.v).toBe(12.34);
    expect(JSON.stringify(sheets[14])).not.toContain('故本表为空表');
    expect(JSON.stringify(sheets[5])).toContain('包含0.01万元的组成部分');
    expect(JSON.stringify(sheets[15])).not.toContain('七、项目经费情况说明');
  });

  it('never mixes new public tables with a stale amount, duplicated label or missing detail', async () => {
    const src = create();
    for (const mutate of [
      v => { v.line_items_reason = []; },
      v => { v.line_items_reason[0].amount_current_wanyuan = 0.013; },
      v => { v.line_items_reason.push(v.line_items_reason[0]); },
      v => { v.line_items_reason[0].item_label = '同额的其他科目'; },
      v => { v.facts = { budget_expenditure_total: 555 }; }
    ]) {
      const values = supplemental();
      mutate(values);
      await expect(exportUnit(src, { values })).rejects.toMatchObject({ code: 'BUDGET_EXPORT_UNVERIFIED' });
    }
    await expect(fs.stat(path.join(tmp, 'report.xlsx'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('adds a note below, never in place of, the seven verified zeros', async () => {
    const values = supplemental();
    const paragraph = '本单位内部机构的具体职能与职责分工以批准文件为准。'.repeat(8);
    values.manual_inputs.organizational_structure.value_text = paragraph;
    const sheets = await exportUnit(create(data => { data[8].H10 = 0; }), { values });
    const org = sheets[3];
    // Vertical merge on an unbroken long paragraph can shrink the entire
    // page to 3.5 pt in Calc even though extraction returns every character.
    expect((org['!merges'] || []).some(m => m.s.r === 2 && m.e.r > m.s.r)).toBe(false);
    const text = Array.from({ length: 15 }, (_, i) => org['A' + (3 + i)]?.v || '').join('');
    expect(org.A4?.v).toBeTruthy();
    expect(text.trim()).toBe(paragraph);
    for (const c of 'ABCDEFG') expect(sheets[14][c + '7'].v).toBe(0);
    expect(sheets[14].A8.v).toContain('故本表为空表');
  });

  it('rejects changed identity, unmatched supplements and missing evidence instead of emitting a sample', async () => {
    const src = create();
    await expect(exportUnit(src, { expectedSourceSha: 'different' })).rejects.toMatchObject({ statusCode: 422 });
    await expect(exportUnit(src, { unitName: '另一单位' })).rejects.toMatchObject({ statusCode: 422 });
    await expect(exportUnit(src, { values: { manual_inputs: {} } })).rejects.toMatchObject({ statusCode: 422 });
    await expect(exportUnit(create(data => { delete data[8].H10; }))).rejects.toMatchObject({ statusCode: 422 });
    await expect(fs.stat(path.join(tmp, 'report.xlsx'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
