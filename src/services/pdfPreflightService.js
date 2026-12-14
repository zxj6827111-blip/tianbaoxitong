const fs = require('node:fs/promises');
const XLSX = require('xlsx');
const { AppError } = require('../errors');
const { disclosureHeadings, projectHeadings, tableNine, issuerTitle } = require('./budgetPublicLayout');

const norm = value => String(value ?? '').normalize('NFKC')
  .replace(/[\s\u200b\u00ad]/g, '').replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
const TABLES = [
  '财务收支预算总表', '收入预算总表', '支出预算总表', '财政拨款收支预算总表',
  '一般公共预算支出功能分类预算表', '政府性基金预算支出功能分类预算表',
  '国有资本经营预算支出功能分类预算表', '一般公共预算基本支出部门预算经济分类预算表',
  '“三公”经费和机关运行经费预算表'
];
const block = (message, details) => {
  throw new AppError({ statusCode: 422, code: 'PDF_PREFLIGHT_FAILED', message, details });
};

const pageContent = (text, pageNo) => {
  const lines = String(text || '').trim().split(/\r?\n/);
  if (norm(lines.at(-1)) === String(pageNo)) lines.pop();
  return norm(lines.join(''));
};

// The title in the table of contents is never evidence of an actual sheet.
// Validate physical order, header repetition, department/unit, currency,
// visible totals, complete narrative text and absence of error cells.
// Calc can paint the first and last lines in different content streams.
// Do not use the stream order for visual section order: sort the text objects
// by the actual baseline, preserving left-to-right order across font runs.
const visualPages = async bytes => {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(bytes), isEvalSupported: false });
  try {
    const doc = await task.promise;
    const result = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const { items } = await page.getTextContent();
      const ordered = items.filter(i => i.str?.trim()).sort((a, b) =>
        Math.round(b.transform[5]) - Math.round(a.transform[5]) || a.transform[4] - b.transform[4]);
      result.push(norm(ordered.map(i => i.str).join('')));
      page.cleanup();
    }
    return result;
  } finally { await task.destroy(); }
};

const inspectBudget = ({ pages, pageInfo, visual, workbook, caliber, year, unitName, departmentName }) => {
  const findings = [];
  const add = (code, details = {}) => findings.push({ code, ...details });
  const texts = pages.map((p, i) => pageContent(p.text, i + 1));
  const layout = visual || texts;
  const blankPages = [];
  const sparsePages = [];
  if (!texts.length) add('NO_PAGES');
  if (pageInfo.length !== texts.length) add('PAGE_COUNT_MISMATCH');
  const nonA4 = pageInfo.flatMap((p, i) => Math.abs(Number(p?.width || 0) - 841.89) <= 1.5
    && Math.abs(Number(p?.height || 0) - 595.28) <= 1.5 ? [] : [i + 1]);
  if (nonA4.length) add('PAGE_SIZE_NOT_A4', { pages: nonA4 });
  texts.forEach((text, i) => {
    if (!text || /^\d{1,4}$/.test(text)) blankPages.push(i + 1);
    if (/(?:x,xxx|xx|待填写|#REF!|#VALUE!|#DIV\/0!|###|#N\/A|#NAME\?|#NUM!|�|□{2})/i.test(text)) {
      add('PLACEHOLDER_OR_FORMULA_ERROR', { page: i + 1 });
    }
    if (text.length < 24 && text !== '项目经费情况说明本年度未安排项目支出。' && /(?:名词解释|主要职能|机构设置|预算编制说明|其他相关情况说明|项目经费情况说明)/.test(text)) {
      sparsePages.push({ page: i + 1, chars: text.length,
        heading: text.match(/名词解释|主要职能|机构设置|预算编制说明|其他相关情况说明|项目经费情况说明/)?.[0] });
    }
  });
  if (blankPages.length) add('BLANK_PAGES', { pages: blankPages });
  if (sparsePages.length) add('SPARSE_PAGES', { pages: sparsePages });
  const cover = texts[0] || '';
  const role = caliber === 'department' ? '部门' : caliber === 'unit' ? '单位' : cover.match(/区级(单位|部门)预算/)?.[1];
  const y = String(year || cover.match(/(\d{4})年区级/)?.[1] || '');
  const unit = role === '单位';
  const institution = norm(unit ? unitName : departmentName || unitName) || norm(workbook?.Sheets['封面']?.A9?.v).replace(/^预算(?:单位|主管部门):/, '');
  if (!role || !/^\d{4}$/.test(y) || !cover.includes(y + '年区级' + role + '预算')
    || !cover.includes((unit ? '预算单位:' : '预算主管部门:') + institution)) add('COVER_MISMATCH');
  const toc = texts[1] || '';
  if (!toc.includes('目录') || !toc.includes('六、其他相关情况说明')
    || toc.includes('七、项目经费情况说明') === unit) add('DIRECTORY_MISMATCH');
  const titles = TABLES.map((title, i) => norm(i === 8 && y === '2024'
    ? tableNine(y, role) : y + '年' + (unit && i !== 8 ? '预算单位' : role) + title));
  const expectedCount = unit ? 16 : 17;
  if (texts.length < expectedCount) add('TOO_FEW_PAGES', { minimum: expectedCount });
  const tablePages = [];
  for (const [idx, title] of titles.entries()) {
    if (!toc.includes(title) || (idx === 8 && y === '2024' && toc.includes(y + '年' + title))) add('MISSING_DIRECTORY_ENTRY', { table: idx + 1 });
    const group = [];
    for (let j = 2; j < texts.length; j++) {
      const text = texts[j];
      if (!layout[j]?.startsWith(title)) continue;
      if (!text.includes('编制' + role + ':' + institution)
        || !text.includes('单位:' + (idx === 8 ? '万元' : '元'))
        || !text.includes(idx === 0 ? '本年收入' : idx === 3 ? '财政拨款收入' : '合计')) {
        add('TABLE_HEADER_MISMATCH', { table: idx + 1, page: j + 1 });
      }
      group.push(j + 1);
    }
    if (!group.length) add('MISSING_TABLE_BODY', { table: idx + 1 });
    if (group.length && ((idx > 0 && group[0] !== tablePages[idx - 1].at(-1) + 1)
      || group.at(-1) - group[0] + 1 !== group.length)) {
      add('TABLE_ORDER_OR_CONTINUATION', { table: idx + 1, pages: group });
    }
    tablePages.push(group);
    const text = group.map(n => texts[n - 1]).join('');
    if (idx === 0 || idx === 3) {
      if (!/收入[合总]计/.test(text) || !/支出[合总]计/.test(text)) add('MISSING_TOTAL', { table: idx + 1 });
    } else if (idx !== 8 && (text.match(/合计/g) || []).length <= group.length) {
      add('MISSING_TOTAL', { table: idx + 1 });
    }
    if (!workbook) continue;
    const sheet = workbook.Sheets[workbook.SheetNames[6 + idx]];
    if (!sheet || norm(sheet.A2?.v) !== title) {
      add('WORKBOOK_TABLE_MISMATCH', { table: idx + 1 });
      continue;
    }
    // Compare every public amount with its displayed precision and multiplicity
    // (not just a revenue total that could also occur in the TOC/narrative).
    const digits = new Map();
    const missingLabels = [];
    let empty = false;
    const firstRow = idx === 8 ? 7 : idx === 3 ? 8 : idx === 0 ? (unit ? 10 : 8) : 9;
    const body = group.map(n => texts[n - 1]).join('');
    for (const [a, cell] of Object.entries(sheet)) {
      if (!/^[A-Z]+\d+$/.test(a)) continue;
      const { r, c } = XLSX.utils.decode_cell(a);
      if (r < firstRow - 1 || sheet['!rows']?.[r]?.hidden) continue;
      if (cell.f || cell.t === 'e') add('WORKBOOK_UNRESOLVED_FORMULA', { table: idx + 1, address: a });
      if (typeof cell.v === 'string' && norm(cell.v).includes('故本表为空表')) empty = true;
      if (typeof cell.v === 'string' && /[\u4e00-\u9fff]/.test(cell.v) && !body.includes(norm(cell.v))) {
        missingLabels.push(a);
      }
      if (cell.t !== 'n') continue;
      const amountCol = idx === 8 || ((idx === 0 || idx === 3) ? (c === 1 || c >= 3) : c >= (idx === 7 ? 3 : 4));
      if (!amountCol) continue;
      const shown = Number(cell.v).toLocaleString('en-US', {
        minimumFractionDigits: idx === 8 ? 2 : 0, maximumFractionDigits: idx === 8 ? 2 : 0
      });
      digits.set(shown, (digits.get(shown) || 0) + 1);
    }
    if (missingLabels.length) add('TABLE_TEXT_MISSING', { table: idx + 1, cells: missingLabels.slice(0, 8) });
    if (empty !== body.includes('故本表为空表')) add('EMPTY_NOTE_MISMATCH', { table: idx + 1 });
    // Count complete numbers in raw text: e.g. 8,320,279 must not stand
    // in for a missing 320,279; do not destroy column separators first.
    const tokens = new Map();
    for (const n of group) {
      const text = String(pages[n - 1].text || '').normalize('NFKC');
      for (const token of text.match(/(?<![\d,.\-])\-?\d+(?:,\d{3})*(?:\.\d+)?(?![\d,.])/g) || []) {
        tokens.set(token, (tokens.get(token) || 0) + 1);
      }
    }
    const missing = [];
    for (const [value, count] of digits) {
      if ((tokens.get(value) || 0) < count) missing.push(value);
    }
    if (missing.length) add('TABLE_VALUE_MISSING', { table: idx + 1, count: missing.length, values: missing.slice(0, 8) });
    if (!empty && digits.size === 0) add('EMPTY_WITHOUT_NOTE', { table: idx + 1 });
  }
  const starts = [0, 1];
  let cursor = 2;
  for (const heading of ['主要职能', '机构设置', '名词解释', y + '年' + role + '预算编制说明']) {
    const position = texts.findIndex((t, i) => i >= cursor && t.includes(heading));
    if (position === -1 || position >= tablePages[0][0] - 1) add('MISSING_REQUIRED_SECTIONS', { heading });
    starts.push(position);
    cursor = Math.max(cursor, position + 1);
  }
  starts.push(...tablePages.map(group => (group[0] || 0) - 1));
  const afterTables = tablePages[8].at(-1) || texts.length;
  const other = texts.findIndex((t, i) => i >= afterTables && t.includes('其他相关情况说明'));
  if (other !== afterTables) add('MISSING_REQUIRED_SECTIONS', { heading: '其他相关情况说明' });
  starts.push(other);
  if (!unit) {
    const project = texts.findIndex((t, i) => i > other && t.includes('项目经费情况说明'));
    if (project < 0) add('MISSING_REQUIRED_SECTIONS', { heading: '项目经费情况说明' });
    starts.push(project);
  }
  if (workbook) {
    // Check against the public edition, not merely against a possibly
    // misordered Excel. Only the actual narrative pages count, never the TOC.
    const issuer = norm(issuerTitle(institution, unit ? 'unit' : 'department'));
    for (const [i, heading] of [[2, '主要职能'], [3, '机构设置']]) {
      if (!layout[starts[i]]?.startsWith(issuer + heading)) add('NARRATIVE_ISSUER_MISMATCH', { heading });
    }
    const section = layout.slice(other, unit ? layout.length : starts[16]).join('');
    let last = -1;
    // Detect a converter ignoring manual page breaks. Only real section
    // pages in visual order count; never infer this from the TOC or metadata.
    for (let i = other; i >= 0 && i < layout.length; i++) {
      const headings = !unit && i >= starts[16] ? projectHeadings : disclosureHeadings(y);
      const heading = headings.find(h => layout[i].endsWith(norm(h)));
      if (heading) add('ORPHAN_DISCLOSURE_HEADING', { page: i + 1, heading });
    }
    for (const heading of disclosureHeadings(y)) {
      const marker = norm(heading);
      const at = section.indexOf(marker);
      if (at <= last || section.lastIndexOf(marker) !== at) add('OTHER_SECTION_MISMATCH', { heading });
      last = Math.max(last, at);
    }
    if (workbook.SheetNames.length !== expectedCount) add('WORKBOOK_SHEET_COUNT');
    for (const [i, start] of starts.entries()) {
      if (i >= 6 && i <= 14) continue;
      const sheet = workbook.Sheets[workbook.SheetNames[i]];
      const body = texts.slice(start, starts[i + 1] ?? texts.length).join('');
      if (!sheet || !body || start < 0) {
        add('NARRATIVE_MISSING', { sheet: i + 1 });
        continue;
      }
      const missing = Object.entries(sheet).filter(([address, cell]) => /^A\d+$/.test(address)
        && norm(cell.v) && !body.includes(norm(cell.v))).map(([address]) => address);
      if (missing.length) add('NARRATIVE_CLIPPED', { sheet: i + 1, cells: missing.slice(0, 8) });
    }
  }
  return { pageCount: texts.length, blankPages, sparsePages, tablePages, findings };
};

const validatePdfOutput = async ({ pdfPath, excelPath, caliber, year, unitName, departmentName }) => {
  let PDFParse;
  try {
    ({ PDFParse } = require('pdf-parse'));
  } catch {
    throw new AppError({ statusCode: 500, code: 'PDF_READER_UNAVAILABLE', message: 'PDF 阅读组件不可用，请核查当前平台的原生依赖。' });
  }
  const workbook = excelPath && XLSX.read(await fs.readFile(excelPath), { type: 'buffer', cellStyles: true });
  const bytes = await fs.readFile(pdfPath);
  const parser = new PDFParse({ data: new Uint8Array(bytes) });
  try {
    const info = await parser.getInfo({ parsePageInfo: true });
    const text = await parser.getText({ parsePageInfo: true });
    const report = inspectBudget({
      visual: workbook ? await visualPages(bytes) : undefined, pages: text.pages || [], pageInfo: info.pages || [], workbook, caliber, year, unitName, departmentName
    });
    if (report.findings.length) block('PDF 的章节、金额或排版未通过校验，请核对后重新生成。', report);
    return report;
  } finally {
    await parser.destroy();
  }
};

module.exports = { validatePdfOutput, __private: { inspectBudget } };
