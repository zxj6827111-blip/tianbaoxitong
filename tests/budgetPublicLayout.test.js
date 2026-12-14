const { issuerTitle, tableNine, edition, assertDistrict } = require('../src/services/budgetPublicLayout');
const { inspectBudget } = require('../src/services/pdfPreflightService').__private;
const { buildProjectExpenseBlock } = require('../src/services/excelFiller').__private;

describe('Putuo public budget editions', () => {
  it('does not retitle a different fiscal release, district or scope', () => {
    const departmentName = '上海市普陀区甲部门';
    expect(() => edition(2023)).toThrow(/上年依据/);
    expect(() => edition(2027)).toThrow(/模板/);
    expect(() => assertDistrict({ year: 2026, caliber: 'department', departmentName })).not.toThrow();
    expect(() => assertDistrict({ year: 2026, caliber: 'department', departmentName: '上海市甲部门' })).toThrow(/区级/);
    expect(() => assertDistrict({ year: 2025, caliber: 'unit', departmentName, unitName: '上海市乙学校' })).not.toThrow();
    expect(() => assertDistrict({ year: 2025, caliber: 'unit', departmentName, unitName: '上海市其他区乙学校' })).toThrow(/区级/);
    expect(issuerTitle(departmentName, 'department')).toBe(departmentName + '（部门）');
    expect(issuerTitle(departmentName + '（本部）', 'unit')).toBe(departmentName + '（本部）');
    expect(issuerTitle('上海市普陀区乙单位', 'unit')).toBe('上海市普陀区乙单位（单位）');
    expect(tableNine(2024, '单位')).toBe('单位“三公”经费和机关运行经费预算表');
    expect(tableNine(2025, '部门')).toBe('2025年部门“三公”经费和机关运行经费预算表');
    expect(tableNine(2026, '单位')).toBe('2026年单位“三公”经费和机关运行经费预算表');
  });

  it('permits a no-project statement only for a verified zero, never for missing facts', () => {
    const v = { manual_inputs: { project_not_applicable: { value_text: '本年度未安排项目支出。' } } };
    expect(() => buildProjectExpenseBlock(v)).toThrow(/项目/);
    expect(() => buildProjectExpenseBlock({ ...v, facts: { budget_expenditure_project: 1 } })).toThrow(/项目/);
    expect(buildProjectExpenseBlock({ ...v, facts: { budget_expenditure_project: 0 } }))
      .toBe('七、项目经费情况说明\n本年度未安排项目支出。');
  });

  it('rejects mismatched section order even when a PDF and its workbook agree', () => {
    const yy = 2024;
    const sections = ['一、2024年“三公”经费预算情况说明', '二、机关运行经费预算', '三、政府采购预算情况',
      '四、绩效目标设置情况', '五、国有资产占有使用情况'];
    const make = notes => {
      const workbook = { SheetNames: Array.from({length: 16}, (_,i) => String(i)),
        Sheets: { 15: { A3: { v: notes } } } };
      const pages = ['2024年区级单位预算 预算单位：测试（本部）', '目录', '测试（本部）主要职能',
        '测试（本部）机构设置', '名词解释', '2024年单位预算编制说明',
        '单位“三公”经费和机关运行经费预算表 编制单位：测试（本部） 单位：万元 合计',
        '其他相关情况说明' + notes].map(text => ({ text }));
      return inspectBudget({ workbook, pages, pageInfo: [], year: yy, caliber: 'unit', unitName: '测试（本部）' })
        .findings.filter(x => ['OTHER_SECTION_MISMATCH','NARRATIVE_ISSUER_MISMATCH'].includes(x.code));
    };
    expect(make(sections.join('\n'))).toEqual([]);
    expect(make(sections.slice().reverse().join('\n'))).not.toEqual([]);
    expect(make(sections.slice(0,4).join('\n'))).not.toEqual([]);
    expect(make(sections.concat(sections[3]).join('\n'))).not.toEqual([]);
  });
});

describe('edition-specific public Excel exports with real nine-sheet projection', () => {
  const fs = require('node:fs/promises');
  const path = require('node:path');
  const crypto = require('node:crypto');
  const XLSX = require('xlsx');
  const { create } = require('./helpers/createBudgetSource');
  const { readBudgetSource } = require('../src/services/budgetSource');
  const { renderExcel } = require('../src/services/reportExcelService');
  const { getReportFilePath } = require('../src/services/reportStorage');
  const putuo = '上海市普陀区预算测试机构';
  const examples = [
    ['unit', 2024, putuo, true], ['department', 2026, putuo, true],
    ['unit', 2023, putuo, false], ['department', 2025, '上海市徐汇区预算测试机构', false]
  ];
  it.each(examples)('%s %i %s (formal version: %s)', async (caliber, year, departmentName, allowed) => {
    const unitName = departmentName + (caliber === 'unit' ? '（本部）' : '');
    const bytes = create(data => {
      for (const sheet of data) {
        sheet.A2 = sheet.A2.replace('2025', year);
        sheet.A4 = sheet.A4.replace('试验机构', departmentName);
      }
      data[8].G6 = (year - 1) + '年机关运行经费预算数';
      if (caliber === 'department') {
        data[0].D10 = data[0].D17 = 120;
        for (const k of ['E9','F9','G8','E10','F10','G10','E17','F17','G17']) delete data[0][k];
      }
    }, caliber);
    const identity = { year, caliber, unitName, departmentName };
    const source = readBudgetSource(bytes, identity);
    // Still a valid source for later reference; only public export is scoped.
    expect(source.identity.year).toBe(year);
    expect(source.identity.warnings).toEqual([]);
    const text = '模拟验收段落，仅供预算版式校验，不用于任何实际对外披露。';
    const manual_inputs = Object.fromEntries(['main_functions','organizational_structure','glossary',
      'budget_explanation','budget_change_reason','other_notes','project_overview','project_basis','project_subject',
      'project_plan','project_cycle','project_budget_arrangement','project_performance_goal']
      .map(k => [k, { value_text: text }]));
    manual_inputs.unit_full_name = { value_text: unitName };
    const values = { manual_inputs, line_items_reason: [{
      item_key:'line_item_2296002', item_label:'其他支出（类）某款（款）某项（项）',
      amount_current_wanyuan:0.012, reason_text:'合成版式测试。'
    }]};
    const root = path.resolve(__dirname, '..', '.tmp');
    await fs.mkdir(root, { recursive: true });
    const dir = await fs.mkdtemp(path.join(root, 'putuo-layout-'));
    const sourcePath = path.join(dir, 'test.xlsx');
    const reportVersionId = 'test_' + crypto.randomUUID();
    const outputPath = getReportFilePath({ reportVersionId, suffix: 'report.xlsx' });
    try {
      await fs.writeFile(sourcePath, bytes);
      const exportPromise = renderExcel({ ...identity, sourcePath, values, expectedSourceSha: source.identity.sha256, reportVersionId });
      if (!allowed) {
        await expect(exportPromise).rejects.toMatchObject({code:'BUDGET_TEMPLATE_UNAVAILABLE'});
        await expect(fs.stat(outputPath)).rejects.toMatchObject({code:'ENOENT'});
        return;
      }
      const { excelPath } = await exportPromise;
      const wb = XLSX.readFile(excelPath);
      expect(wb.Sheets['封面'].A9.v).toContain(unitName);
      expect(wb.Sheets[wb.SheetNames[2]].A1.v).toBe(issuerTitle(unitName, caliber) + '主要职能');
      const title = tableNine(year, caliber === 'unit' ? '单位' : '部门');
      expect(wb.Sheets[wb.SheetNames[14]].A2.v).toBe(title);
      expect(wb.Sheets['目录'].A17.v).toContain(title);
      expect(wb.SheetNames.includes('项目经费情况说明')).toBe(caliber === 'department');
    } finally {
      await fs.rm(outputPath, { force:true });
      await fs.rm(dir, { recursive:true, force:true });
    }
  }, 45000);
});

it('keeps an unrelated A21 data grid intact when a shared style is cleared for a note', () => {
  const { setEmptyTableNote } = require('../src/services/excelFiller').__private;
  const workbook = new (require('exceljs').Workbook)();
  const data = workbook.addWorksheet('单位收入总表');
  const empty = workbook.addWorksheet('单位政府性基金拨款表');
  const shared = { border: Object.fromEntries(['left','right','top','bottom'].map(k => [k, { style: 'thin' }])) };
  data.getCell('A21').value = '221';
  data.getCell('A21').style = shared;
  empty.getCell('A21').value = '合计';
  empty.getCell('G21').value = 0;
  empty.getCell('A22').style = shared;
  setEmptyTableNote(empty, '注：故本表为空表。', 7, { preferLastTotalRow: true, outsideTable: true });
  expect(empty.getCell('A22').border).toBeUndefined();
  expect(data.getCell('A21').border.top.style).toBe('thin');
  expect(data.getCell('A21').value).toBe('221');
});

describe('public disclosure headings and paragraph pagination', () => {
  const { paginateDisclosure } = require('../src/services/excelFiller').__private;
  const { disclosureHeadings, projectHeadings } = require('../src/services/budgetPublicLayout');
  const assets = '五、国有资产占有使用情况';
  const body = n => Array.from({ length: n }, (_, i) => '正文' + i);
  function breaks(paragraphs, headings = disclosureHeadings(2025)) {
    const sheet = new (require('exceljs').Workbook)().addWorksheet('其他相关情况说明');
    sheet.pageSetup.margins = { top: 1, bottom: 1 };
    sheet.getRow(1).height = 35;
    sheet.getRow(2).height = 24;
    paragraphs.flat().forEach((line, i) => {
      const row = sheet.getRow(i + 3);
      row.getCell(1).value = line;
      row.height = 20;
    });
    paginateDisclosure(sheet, paragraphs, headings);
    paragraphs.flat().forEach((line, i) => {
      expect(sheet.getCell('A' + (i + 3)).value).toBe(line);
      expect(sheet.getRow(i + 3).height).toBe(20);
    });
    return sheet.rowBreaks.map(r => r.id);
  }
  it('keeps the complete asset opening paragraph on the title page without changing cells', () => {
    expect(breaks([body(19), [assets], body(3), body(3)])).toEqual([21]);
    expect(breaks([body(17), [assets], body(3)])).toEqual([19]);
    expect(breaks([body(15), [assets], body(3)])).toEqual([]);
    expect(breaks([body(3), [assets], body(3)])).toEqual([]);
  });
  it('flows long paragraphs without isolating a project heading or producing a title-only page', () => {
    expect(breaks([body(18), ['四、实施方案'], body(55), ['五、实施周期'], body(3)], projectHeadings))
      .toEqual([20, 42, 64]);
    expect(breaks([['一、项目概述'], body(20), ['二、立项依据'], body(2)], projectHeadings)).toEqual([21]);
  });
  it('checks the printed page end even if the workbook contains the right ordered text', () => {
    const workbook = { SheetNames: Array.from({ length: 16 }, (_, i) => String(i)), Sheets: {} };
    const sample = (before, after) => {
      const pages = ['2025年区级单位预算 预算单位：合成机构', '目录',
        '2025年单位“三公”经费和机关运行经费预算表 编制单位：合成机构 单位：万元 合计',
        '其他相关情况说明' + before, after].map(text => ({ text }));
      return inspectBudget({ pages, workbook, pageInfo: [], year: 2025, caliber: 'unit', unitName: '合成机构' })
        .findings.filter(f => f.code === 'ORPHAN_DISCLOSURE_HEADING');
    };
    expect(sample('绩效说明。' + assets, '截至上年末。'.repeat(200))).toEqual([
      { code: 'ORPHAN_DISCLOSURE_HEADING', page: 4, heading: assets }
    ]);
    expect(sample('绩效说明。', assets + '截至上年末。'.repeat(200))).toEqual([]);
  });
});
