// The source contract is shared by import, preview, and rendering.  A 1.x draft
// annex is not a budget source, and a 3.x aggregate is never a 2.x lead unit.
const fs = require('node:fs');
const crypto = require('node:crypto');
const XLSX = require('xlsx');
const { AppError } = require('../errors');

const TABLES = [
  ['incomeExpense', '2.15单位收支总表', '3.15部门收支总表', '财务收支预算总表'],
  ['income', '2.16单位收入总表', '3.16部门收入总表', '收入预算总表'],
  ['expenditure', '2.17单位支出总表', '3.17部门支出总表', '支出预算总表'],
  ['fiscalGrant', '2.18单位财政拨款收支总表', '3.19部门财政拨款收支总表', '财政拨款收支预算总表'],
  ['generalPublic', '2.20单位一般公共预算拨款表', '3.21部门一般公共预算支出功能分类预算表', '一般公共预算支出功能分类预算表'],
  ['govFund', '2.21单位政府性基金拨款表', '3.22部门政府性基金预算支出功能分类预算表', '政府性基金预算支出功能分类预算表'],
  ['capital', '2.22单位国有资本经营预算拨款表 ', '3.23部门国有资本经营预算支出功能分类预算表', '国有资本经营预算支出功能分类预算表'],
  ['basicDetail', '2.23单位一般公共预算拨款基本支出明细表', '3.24部门一般公共预算基本支出部门预算经济分类预算表', '一般公共预算基本支出部门预算经济分类预算表'],
  ['threePublic', '2.25单位“三公”经费和机关运行费预算表', '3.25部门“三公”经费和机关运行经费预算表', '三公经费和机关运行经费预算表']
];

const compact = (v) => String(v ?? '').normalize('NFKC').replace(/\s/g, '');
const label = (v) => compact(v).replace(/[“”"]/g, '');
const fail = (code, message, details) => { throw new AppError({ statusCode: 422, code, message, details }); };
const getBudgetSheetNames = (caliber) => {
  if (!['unit', 'department'].includes(caliber)) fail('INVALID_CALIBER', '请选择单位预算或部门预算。');
  return TABLES.map(t => t[caliber === 'unit' ? 1 : 2]);
};

const load = (source, options = {}) => {
  const bytes = Buffer.isBuffer(source) ? source : fs.readFileSync(source);
  let workbook;
  try {
    if (bytes[0] !== 80 || bytes[1] !== 75) throw new Error();
    // Overlapping merges on *unpublished* source sheets must not break parsing.
    workbook = XLSX.read(bytes, { type: 'buffer', cellNF: true, cellFormula: true, cellHTML: false });
  } catch {
    fail('INVALID_FILE_TYPE', '无法读取预算主表，请重新导出未加密的 .xlsx 工作簿。');
  }
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const available = workbook.SheetNames;
  const has = (prefix) => available.some(n => label(n).startsWith(prefix));
  if (has('2.') && has('3.')) fail('AMBIGUOUS_CALIBER', '不能在同一主表中混用单位和部门口径。请分别导入。');
  const caliber = has('2.') ? 'unit' : has('3.') ? 'department' : null;
  if (!caliber && has('1.')) fail('SUPPLEMENT_ONLY', '这是草案附表，不能代替部门预算主表。请上传含 3.15 至 3.25 公开表的部门查询工作簿。');
  if (!caliber) fail('MISSING_SHEET', '没有找到预算主表。请使用单位或部门的完整预算查询工作簿。', {
    evidence: { sheet_name: '预算汇总', available_sheets: available }
  });
  const role = caliber === 'unit' ? '单位' : '部门';
  if (options.caliber != null && options.caliber !== caliber) {
    fail('CALIBER_MISMATCH', '文件为' + role + '预算，与选择的口径不符。请区分部门汇总与本部单位。', { caliber });
  }
  if (options.category != null && String(options.category).toUpperCase() !== 'BUDGET') {
    fail('CATEGORY_MISMATCH', '本入口只支持预算主表。');
  }
  const names = new Set();
  const years = new Set();
  const sheets = getBudgetSheetNames(caliber).map((expected, index) => {
    const matches = available.filter(n => label(n) === label(expected));
    if (matches.length !== 1) fail(matches.length ? 'AMBIGUOUS_SHEET' : 'MISSING_SHEET',
      (matches.length ? '工作表名称重复：' : '缺少预算公开工作表：') + expected.trim(), {
        evidence: { sheet_name: expected, available_sheets: available }
      });
    const name = matches[0];
    const sheet = workbook.Sheets[name];
    const title = label(sheet?.A2?.v);
    const header = /^(\d{4})年度?(?:预算)?(单位|部门)(.+)$/.exec(title);
    if (!header || header[2] !== role || header[3] !== TABLES[index][3] || sheet.A2.f) {
      fail('CATEGORY_MISMATCH', name + ' A2 表题无法证明对应的年度、预算类别和' + role + '口径，请检查原表。');
    }
    years.add(Number(header[1]));
    const units = new Set();
    for (const [address, cell] of Object.entries(sheet)) {
      if (!/^[A-Z]+[1-5]$/.test(address)) continue;
      const text = compact(cell.v);
      const issuer = /^编制(单位|部门):(.+)$/.exec(text);
      if (issuer) {
        if (issuer[1] !== role || cell.f) fail('CALIBER_MISMATCH', name + ' ' + address + ' 编制口径与主表不一致。');
        names.add(issuer[2]);
      }
      const unit = /^单位:(万元|元)$/.exec(text);
      if (unit && !cell.f) units.add(unit[1]);
    }
    if (units.size !== 1) fail('SOURCE_UNIT_UNKNOWN', name + ' 表头金额单位缺失或冲突，请确认元、万元。');
    return { name, role: TABLES[index][0], unit: [...units][0], status: 'unverified' };
  });
  if (years.size !== 1) fail('YEAR_MISMATCH', '九张预算表的表题年度不一致：' + [...years].join('、') + '。请重新导出同一年度。');
  const [year] = years;
  if (options.year != null && (!/^\d{4}$/.test(String(options.year)) || Number(options.year) !== year)) {
    fail('YEAR_MISMATCH', '选择的是 ' + options.year + ' 年，但九张预算表表题均为 ' + year + ' 年。请重新导出正确年度，不要改文件名。', { year });
  }
  for (const n of available.filter(n => /^[23]\.1[12]/.test(n))) {
    const title = compact(workbook.Sheets[n]?.A1?.v);
    const match = /^(.+)\((单位|部门)\)(?:主要职能|机构设置)$/.exec(title);
    if (match) {
      if (match[2] !== role) fail('CALIBER_MISMATCH', n + ' 与预算表口径不一致。');
      names.add(match[1]);
    }
  }
  if (names.size !== 1) fail('SOURCE_NAME_CONFLICT', '未找到唯一的编制' + role + '，请核对各表表头与机构名称。', { names: [...names] });
  const [name] = names;
  const expectedName = caliber === 'unit' ? options.unitName : options.departmentName;
  const requested = compact(expectedName);
  // Only a typed lead-unit relation can disambiguate the same department name.
  const leadUnit = caliber === 'unit' && name === compact(options.departmentName)
    && /\(本级\)|\(本部\)/.test(requested) && requested.replace(/\(本级\)$|\(本部\)$/, '') === name;
  if (expectedName != null && requested !== name && !leadUnit) {
    fail('SOURCE_NAME_MISMATCH', '编制' + role + '为“' + name + '”，与所选“' + expectedName + '”不一致。');
  }
  const identity = {
    year, caliber, name, sha256, category: 'BUDGET', sheets, warnings: [],
    sheetNames: sheets.map(s => s.name), units: sheets.map(s => s.unit)
  };
  return { identity, workbook };
};

const identifyBudgetSource = (source, options) => load(source, options).identity;
const readBudgetSource = (source, options) => {
  const { identity, workbook } = load(source, options);
  const parsed = require('./budgetTables').readBudgetTables(workbook, identity);
  return { identity, workbook, ...parsed };
};

module.exports = { getBudgetSheetNames, identifyBudgetSource, readBudgetSource };
