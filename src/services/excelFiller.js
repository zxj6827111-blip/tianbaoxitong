const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const { AppError } = require('../errors');
const { disclosureHeadings, projectHeadings, edition, issuerTitle, tableNine } = require('./budgetPublicLayout');
const { fillBudgetTables } = require('./budgetTableExport');
const ExcelJS = require('exceljs');
const XLSX = require('xlsx');


const normalizeUnitName = (raw) => {
  if (!raw) return '';
  let text = String(raw).trim();
  text = text.replace(/预算单位[:：]?/, '').trim();
  text = text.replace(/（?部门）?主要职能.*$/, '').trim();
  text = text.replace(/（?单位）?主要职能.*$/, '').trim();
  text = text.replace(/主要职能.*$/, '').trim();
  text = text.replace(/[（(](部门|单位)[）)]$/g, '').trim();
  if (/^\d+$/.test(text)) return '';
  return text;
};

const resolveManualText = (values, key) => {
  const input = values?.manual_inputs?.[key];
  if (!input) return '';
  if (input.value_text) return String(input.value_text).trim();
  if (input.value_json !== null && input.value_json !== undefined) {
    return typeof input.value_json === 'string' ? input.value_json : JSON.stringify(input.value_json);
  }
  return '';
};

const ensureSentence = (text) => {
  const trimmed = String(text || '').trim().replace(/[。；;,.]+$/g, '');
  return trimmed ? `${trimmed}。` : '';
};

// Preserve supplemental explanations in full. An embedded amount (e.g. one
// component's cost) is not proof that a sentence already contains the total.
const buildLineItemLines = (values) => {
  const items = Array.isArray(values?.line_items_reason) ? values.line_items_reason : [];
  const lines = [];
  for (const item of items) {
    const value = item.amount_current_wanyuan;
    if (value == null || value === '' || !Number.isFinite(Number(value))) {
      failExport('预算明细金额待核实。');
    }
    if (Number(value) === 0) continue;
    const amount = Number(value).toLocaleString('en-US', {
      useGrouping: false, minimumFractionDigits: 2, maximumFractionDigits: 2
    });
    const displayed = Number(amount) === 0 ? (Number(value) * 10000).toFixed(2) + '元' : amount + '万元';
    const raw = String(item.reason_text || '').trim();
    const label = String(item.item_label || '').trim();
    if (!label) failExport('预算明细科目待核实。');
    const full = raw.match(/^[“"](.+?)[”"]科目\s*([\d,.]+)万元[，,](.*)$/s);
    let reason = raw;
    if (full) {
      if (full[1] !== label || Number(full[2].replace(/,/g, '')) !== Number(amount)) {
        failExport('科目说明与预算明细不符，请核对。');
      }
      reason = full[3];
    }
    reason = reason.replace(/^主要用于[:：]?\s*/, '');
    const suffix = reason ? '，主要用于' + ensureSentence(reason) : '。';
    lines.push((lines.length + 1) + '. “' + label + '”科目' + displayed + suffix);
  }
  return lines;
};

const normalizeBudgetChangeReason = (text) => {
  const reason = String(text || '')
    .trim()
    .replace(/^财政拨款收入支出(?:增加（减少）|增加|减少|持平)的主要原因是[:：]?\s*/g, '')
    .replace(/^主要原因是[:：]?\s*/g, '')
    .trim();
  return reason || '';
};

const BUDGET_CHANGE_REASON_LINE_REGEX = /财政拨款收入支出(?:增加（减少）|增加|减少|持平)的主要原因是[:：]?\s*[^。；;\n]*(?:[。；;]|$)/g;
const BUDGET_CHANGE_REASON_LINE_SINGLE_REGEX = /财政拨款收入支出(增加（减少）|增加|减少|持平)的主要原因是[:：]?\s*([^。；;\n]*)(?:[。；;]|$)/;

const stripBudgetChangeReasonLine = (text) => String(text || '')
  .replace(BUDGET_CHANGE_REASON_LINE_REGEX, '')
  .replace(/\n{3,}/g, '\n\n')
  .trim();

const extractBudgetChangeReasonFromOverview = (text) => {
  const matched = String(text || '').match(BUDGET_CHANGE_REASON_LINE_SINGLE_REGEX);
  if (!matched) return '';
  return normalizeBudgetChangeReason(matched[0]);
};

const inferFiscalTrend = (text) => {
  const source = String(text || '');
  const expenditureTrend = source.match(/财政拨款支出预算[^。；;\n]*比\d{4}年预算(增加|减少|持平)/);
  if (expenditureTrend?.[1]) return expenditureTrend[1];

  const revenueTrend = source.match(/财政拨款收入[^。；;\n]*比\d{4}年预算(增加|减少|持平)/);
  if (revenueTrend?.[1]) return revenueTrend[1];

  const reasonLine = source.match(BUDGET_CHANGE_REASON_LINE_SINGLE_REGEX);
  if (reasonLine?.[1]) return reasonLine[1];

  return '';
};

const buildProjectExpenseBlock = (values) => {
  const read = (key) => resolveManualText(values, key);
  if (read('project_not_applicable')) {
    if (values?.facts?.budget_expenditure_project !== 0 || read('project_not_applicable') !== '本年度未安排项目支出。') {
      failExport('无项目声明与原表项目支出不符。');
    }
    return '七、项目经费情况说明\n本年度未安排项目支出。';
  }
  const sections = [
    { title: '一、项目概述', text: read('project_overview') },
    { title: '二、立项依据', text: read('project_basis') },
    { title: '三、实施主体', text: read('project_subject') },
    { title: '四、实施方案', text: read('project_plan') },
    { title: '五、实施周期', text: read('project_cycle') },
    { title: '六、年度预算安排', text: read('project_budget_arrangement') },
    {
      title: '七、绩效目标',
      text: read('project_performance_goal') || read('performance_target') || read('performance_result')
    }
  ];

  const lines = ['七、项目经费情况说明'];
  for (const section of sections) {
    lines.push(section.title);
    lines.push(section.text && section.text.trim() ? section.text.trim() : '待填写');
  }
  return lines.join('\n');
};

const buildPayload = ({ values, year, caliber = 'unit' }) => {
  const resolvedYear = Number.isFinite(Number(year)) ? Number(year) : new Date().getFullYear();
  const normalizedCaliber = caliber === 'department' ? 'department' : 'unit';
  const isDepartment = normalizedCaliber === 'department';
  const subjectLabel = isDepartment ? '部门' : '单位';

  const unitName = normalizeUnitName(resolveManualText(values, 'unit_full_name'));
  const budgetExplanationRaw = resolveManualText(values, 'budget_explanation');
  const budgetExplanation = stripBudgetChangeReasonLine(budgetExplanationRaw);
  const budgetChangeReason = normalizeBudgetChangeReason(resolveManualText(values, 'budget_change_reason'))
    || extractBudgetChangeReasonFromOverview(budgetExplanationRaw);
  const fiscalTrend = inferFiscalTrend(budgetExplanationRaw);
  const otherNotes = resolveManualText(values, 'other_notes');
  const projectExpenseBlock = buildProjectExpenseBlock(values);
  // The Putuo unit template ends at section six; project disclosure is a
  // separate section of the department template only.
  const projectTitle = resolveManualText(values, 'project_not_applicable') ? '' : resolveManualText(values, 'project_title');

  const targetSheetNames = {
    functions: isDepartment ? '部门主要职能' : '单位职能',
    org: isDepartment ? '部门机构设置' : '单位机构设置',
    explanation: isDepartment ? '部门编制说明' : '单位编制说明',
    incomeExpense: isDepartment ? '部门收支总表' : '单位收支总表',
    income: isDepartment ? '部门收入总表' : '单位收入总表',
    expenditure: isDepartment ? '部门支出总表' : '单位支出总表',
    fiscalGrant: isDepartment ? '部门财政拨款收支总表' : '单位财政拨款收支总表',
    generalPublic: isDepartment ? '部门一般公共预算拨款表' : '单位一般公共预算拨款表',
    govFund: isDepartment ? '部门政府性基金拨款表' : '单位政府性基金拨款表',
    capital: isDepartment ? '部门国有资本经营预算拨款表 ' : '单位国有资本经营预算拨款表 ',
    basicDetail: isDepartment ? '部门一般公共预算拨款基本支出明细表' : '单位一般公共预算拨款基本支出明细表',
    threePublic: isDepartment ? '部门“三公”经费和机关运行费预算表' : '单位“三公”经费和机关运行费预算表',
    project: '项目经费情况说明'
  };

  const explanationLines = [];
  if (budgetExplanation) explanationLines.push(budgetExplanation);
  const reasonPrefix = !fiscalTrend || fiscalTrend === '增加（减少）'
    ? '财政拨款收支预算变动说明：' : '财政拨款收入支出' + fiscalTrend + '的主要原因是';
  explanationLines.push(reasonPrefix + ensureSentence(budgetChangeReason || '待填写'));
  if (values?.line_items_reason?.some(item => Number(item.amount_current_wanyuan))) {
    explanationLines.push('财政拨款支出主要内容如下：');
  }

  return {
    caliber: normalizedCaliber,
    subjectLabel,
    year: resolvedYear,
    prevYear: resolvedYear - 1,
    unitName,
    coverUnitText: unitName
      ? `${isDepartment ? '预算主管部门' : '预算单位'}：${unitName}`
      : '',
    sheetNames: {
      cover: '封面',
      directory: '目录',
      explanation: targetSheetNames.explanation,
      functions: targetSheetNames.functions,
      org: targetSheetNames.org,
      glossary: '名词解释',
      other: '其他相关情况说明',
      project: targetSheetNames.project,
      tableGovFund: targetSheetNames.govFund,
      tableCapital: targetSheetNames.capital,
      tableThreePublic: targetSheetNames.threePublic
    },
    tableSheets: [
      targetSheetNames.incomeExpense,
      targetSheetNames.income,
      targetSheetNames.expenditure,
      targetSheetNames.fiscalGrant,
      targetSheetNames.generalPublic,
      targetSheetNames.govFund,
      targetSheetNames.capital,
      targetSheetNames.basicDetail,
      targetSheetNames.threePublic
    ],
    yearUpdateSheets: ['封面', '目录', targetSheetNames.explanation, '其他相关情况说明', targetSheetNames.project],
    manualTexts: {
      main_functions: resolveManualText(values, 'main_functions'),
      organizational_structure: resolveManualText(values, 'organizational_structure'),
      glossary: resolveManualText(values, 'glossary'),
      other_notes: otherNotes,
      project_title: projectTitle,
      explanation_block: explanationLines.filter(Boolean).join('\n'),
      project_expense: projectExpenseBlock
    },
    lineItemLines: buildLineItemLines(values)
  };
};

const parseCellText = (value) => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  if (value && typeof value === 'object' && Array.isArray(value.richText)) {
    return value.richText.map((part) => String(part?.text || '')).join('');
  }
  if (value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'result')) {
    return parseCellText(value.result);
  }
  if (value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'text')) {
    return String(value.text || '');
  }
  return String(value);
};

const getColumnSpanWidth = (sheet, colStart, span = 1) => {
  let total = 0;
  const safeSpan = Math.max(1, span);
  for (let idx = 0; idx < safeSpan; idx += 1) {
    const col = sheet.getColumn(colStart + idx);
    total += Number.isFinite(col.width) ? col.width : 8.43;
  }
  return total;
};

/**
 * Helper to adjust row height based on text content (autofit approximation)
 */
const adjustRowHeight = (row, text, options = {}) => {
  if (!text) return;
  const {
    charsPerLine = 40,
    minHeight = 20,
    maxHeight = 42,
    respectExistingHeight = true,
    lineHeight = 18.4
  } = options;
  const lines = String(text).split(/\r?\n/);
  const safeCharsPerLine = Math.max(12, charsPerLine);
  const estimateUnits = (line) => Array.from(line || '').reduce((total, ch) => {
    if (/\s/.test(ch)) return total + 0.5;
    const code = ch.codePointAt(0) || 0;
    return total + (code > 0x7f ? 1.8 : 1);
  }, 0);
  let visualLines = 0;
  for (const line of lines) {
    const units = estimateUnits(line);
    visualLines += Math.max(1, Math.ceil(units / safeCharsPerLine));
  }
  const currentHeight = Number(row.height);
  const lowerBound = respectExistingHeight && Number.isFinite(currentHeight) && currentHeight > 0
    ? Math.max(minHeight, currentHeight)
    : minHeight;
  const targetHeight = Math.min(maxHeight, Math.max(lowerBound, visualLines * lineHeight));
  row.height = targetHeight;
};

const estimateCharUnits = (ch) => {
  if (!ch) return 0;
  if (/[ \t]/.test(ch)) return 0.5;
  const code = ch.codePointAt(0) || 0;
  return code > 0x7f ? 1.6 : 1;
};

const estimateTextUnits = (text) => Array.from(String(text || ''))
  .reduce((total, ch) => total + estimateCharUnits(ch), 0);

const NUMERIC_TOKEN_REGEX = /^\d[\d,]*(?:\.\d+)?/;
const LATIN_TOKEN_REGEX = /^[A-Za-z][A-Za-z0-9_./-]*/;
const WHITESPACE_TOKEN_REGEX = /^[ \t]+/;
const PUNCTUATION_TOKEN_REGEX = /^[,，。；;：:、）》）】\]」』”’!?！？]/;

const tokenizeLineForWrap = (line) => {
  const source = String(line || '');
  const tokens = [];
  let cursor = 0;

  while (cursor < source.length) {
    const slice = source.slice(cursor);

    const ws = slice.match(WHITESPACE_TOKEN_REGEX);
    if (ws) {
      tokens.push(ws[0]);
      cursor += ws[0].length;
      continue;
    }

    const numeric = slice.match(NUMERIC_TOKEN_REGEX);
    if (numeric) {
      tokens.push(numeric[0]);
      cursor += numeric[0].length;
      continue;
    }

    const latin = slice.match(LATIN_TOKEN_REGEX);
    if (latin) {
      tokens.push(latin[0]);
      cursor += latin[0].length;
      continue;
    }

    const [ch] = Array.from(slice);
    tokens.push(ch);
    cursor += ch.length;
  }

  return tokens;
};

const wrapLineByVisualWidth = (line, charsPerLine) => {
  const safeWidth = Math.max(10, Number(charsPerLine) || 10);
  const text = String(line || '');
  if (!text) return [''];

  const pushChunk = (chunks, chunk) => {
    const trimmed = String(chunk || '').replace(/\s+$/g, '');
    if (trimmed) {
      chunks.push(trimmed);
    }
  };

  const breakOverlongToken = (token, width) => {
    const parts = [];
    let current = '';
    let units = 0;
    for (const ch of Array.from(String(token || ''))) {
      const charUnits = estimateCharUnits(ch);
      if (current && units + charUnits > width) {
        parts.push(current);
        current = ch;
        units = charUnits;
        continue;
      }
      current += ch;
      units += charUnits;
    }
    if (current) parts.push(current);
    return parts;
  };

  const chunks = [];
  let current = '';
  let units = 0;

  for (const token of tokenizeLineForWrap(text)) {
    const tokenUnits = estimateTextUnits(token);
    const tokenIsWhitespace = /^[ \t]+$/.test(token);

    if (!current && tokenIsWhitespace) {
      continue;
    }

    if (current && units + tokenUnits > safeWidth) {
      if (PUNCTUATION_TOKEN_REGEX.test(token)) {
        current += token;
        units += tokenUnits;
        continue;
      }

      pushChunk(chunks, current);
      current = token.replace(/^[ \t]+/g, '');
      units = estimateTextUnits(current);

      if (current && units > safeWidth) {
        const parts = breakOverlongToken(current, safeWidth);
        current = '';
        units = 0;
        for (const part of parts) {
          if (estimateTextUnits(part) >= safeWidth) {
            pushChunk(chunks, part);
          } else if (!current) {
            current = part;
            units = estimateTextUnits(part);
          } else if (units + estimateTextUnits(part) <= safeWidth) {
            current += part;
            units += estimateTextUnits(part);
          } else {
            pushChunk(chunks, current);
            current = part;
            units = estimateTextUnits(part);
          }
        }
      }
      continue;
    }

    current += token;
    units += tokenUnits;
  }

  if (current || chunks.length === 0) {
    pushChunk(chunks, current);
  }
  if (chunks.length === 0) return [''];
  return chunks;
};

const wrapTextToPhysicalLines = (text, charsPerLine) => {
  const logicalLines = String(text || '').split('\n');
  const physicalLines = [];
  for (const line of logicalLines) {
    if (!line || !line.trim()) {
      physicalLines.push('');
      continue;
    }
    physicalLines.push(...wrapLineByVisualWidth(line, charsPerLine));
  }
  return physicalLines;
};

// The two disclosure sheets use one fixed-height Excel row per physical line.
// A printed page break is preferable to merging text or shrinking the font:
// the cell addresses, printed amounts and independently checked text stay intact.
const paginateDisclosure = (sheet, paragraphs, headings) => {
  if (!paragraphs?.length) return;
  const { top, bottom } = sheet.pageSetup.margins;
  const height = 210 * 72 / 25.4 - (top + bottom) * 72; // landscape A4 in points
  const line = sheet.getRow(3).height;
  const title = [1, 2].reduce((h, r) => h + (sheet.getRow(r).height || sheet.properties.defaultRowHeight), 0);
  const full = Math.floor(height / line);
  const first = Math.floor((height - title) / line);
  if (first < 3) failExport('情况说明可打印高度不足，请核对公开模板。');
  const lastHeading = paragraphs.findLastIndex(lines => headings.includes(lines[0]));
  let remaining = first;
  let row = 3;
  // After placing the final heading, Calc can flow the tail naturally.
  for (let i = 0; i <= lastHeading; i++) {
    const lines = paragraphs[i];
    let keep = 1;
    if (headings.includes(lines[0])) {
      const next = paragraphs[i + 1]?.length || 0;
      // If the first paragraph itself is longer than a page, keep its first
      // two lines with the heading and let the remainder continue normally.
      keep = 1 + next <= full ? 1 + next : 1 + Math.min(next, 2);
    }
    for (let j = 0; j < lines.length; j++, row++) {
      if (row > 3 && remaining < (j === 0 ? keep : 1)) {
        sheet.getRow(row - 1).addPageBreak(1, 16384);
        remaining = full;
      }
      remaining--;
    }
  }
};

const FIRST_LINE_INDENT = '\u3000\u3000';
const TOP_LEVEL_SECTION_REGEX = /([^\n])\s*(?=([一二三四五六七八九十]{1,3}、))/g;
const SUB_LEVEL_SECTION_REGEX = /([^\n])\s*(?=([（(][一二三四五六七八九十]{1,3}[）)]))/g;
const NOTE_LINE_REGEX = /^\u6ce8[:\uff1a]/;
const TOP_LEVEL_SECTION_LINE_REGEX = /^[一二三四五六七八九十]{1,3}、/;
const SUB_SECTION_LINE_REGEX = /^[（(][一二三四五六七八九十]{1,3}[）)]/;
// For line-by-line Chinese text leave room for fallback font metrics and
// punctuation. Automatic wrapped explanation cells require more leading.
const NARRATIVE_WRAP_WIDTH_FACTOR = 0.80;
const EXPLANATION_WRAP_WIDTH_FACTOR = 0.65;

const insertSectionParagraphBreaks = (text, { splitSubSections = true } = {}) => {
  if (!text) return '';
  let normalized = String(text)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n');

  normalized = normalized.replace(TOP_LEVEL_SECTION_REGEX, '$1\n');
  if (splitSubSections) {
    normalized = normalized.replace(SUB_LEVEL_SECTION_REGEX, '$1\n');
  }

  return normalized.replace(/\n{3,}/g, '\n\n').trim();
};

const formatParagraphIndent = (text, options = {}) => {
  const {
    splitSections = false,
    splitSubSections = true,
    indentSubSectionHeadings = false,
    indentTopLevelHeadings = false
  } = options;
  const input = splitSections
    ? insertSectionParagraphBreaks(text, { splitSubSections })
    : text;
  const normalized = String(input || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n{3,}/g, '\n\n');

  return normalized
    .split('\n')
    .map((line) => {
      const trimmed = line.replace(/\s+$/g, '');
      const compact = trimmed.trimStart();
      if (!compact) return '';
      if (compact.startsWith(FIRST_LINE_INDENT) || compact.startsWith('  ')) return compact;
      if (NOTE_LINE_REGEX.test(compact)) return compact;
      if (!indentTopLevelHeadings && TOP_LEVEL_SECTION_LINE_REGEX.test(compact)) return compact;
      if (!indentSubSectionHeadings && SUB_SECTION_LINE_REGEX.test(compact)) return compact;
      return `${FIRST_LINE_INDENT}${compact}`;
    })
    .join('\n');
};

const resolveMergedSpan = (sheet, rowNumber, colNumber) => {
  const merges = Array.isArray(sheet?.model?.merges) ? sheet.model.merges : [];
  const rowIdx = rowNumber - 1;
  const colIdx = colNumber - 1;

  for (const mergeRef of merges) {
    let range;
    try {
      range = XLSX.utils.decode_range(mergeRef);
    } catch (error) {
      continue;
    }

    if (
      rowIdx >= range.s.r && rowIdx <= range.e.r
      && colIdx >= range.s.c && colIdx <= range.e.c
    ) {
      return {
        rows: range.e.r - range.s.r + 1,
        cols: range.e.c - range.s.c + 1
      };
    }
  }

  return { rows: 1, cols: 1 };
};

const findMergedRangeRef = (sheet, rowNumber, colNumber) => {
  const merges = Array.isArray(sheet?.model?.merges) ? sheet.model.merges : [];
  const rowIdx = rowNumber - 1;
  const colIdx = colNumber - 1;

  for (const mergeRef of merges) {
    let range;
    try {
      range = XLSX.utils.decode_range(mergeRef);
    } catch (error) {
      continue;
    }

    if (
      rowIdx >= range.s.r && rowIdx <= range.e.r
      && colIdx >= range.s.c && colIdx <= range.e.c
    ) {
      return mergeRef;
    }
  }
  return null;
};

const cloneValue = (value) => {
  if (value === null || value === undefined) return value;
  return JSON.parse(JSON.stringify(value));
};

const hasFont = (font) => !!(font && (font.name || font.size || font.bold || font.italic));

const findSheetBodyFont = (sheet, startRow = 1, startCol = 1, maxProbeRows = 30) => {
  const endRow = startRow + maxProbeRows;
  for (let rowNo = startRow; rowNo <= endRow; rowNo += 1) {
    const cell = sheet.getRow(rowNo).getCell(startCol);
    if (hasFont(cell.font)) {
      return cloneValue(cell.font);
    }
  }
  return null;
};

const isMeaningfulCellValue = (value) => {
  if (value === null || value === undefined || value === '') return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (typeof value === 'number') return true;
  if (value instanceof Date) return true;
  if (typeof value === 'object') {
    if (Array.isArray(value.richText)) {
      return value.richText.some((part) => String(part?.text || '').trim() !== '');
    }
    if (Object.prototype.hasOwnProperty.call(value, 'result')) {
      return isMeaningfulCellValue(value.result);
    }
    return true;
  }
  return String(value).trim() !== '';
};

const resolveSheetUsedRange = (sheet) => {
  if (!sheet) return { maxRow: 1, maxCol: 1 };
  let maxRow = 0;
  let maxCol = 0;

  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    let rowHasValue = false;
    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      if (!isMeaningfulCellValue(cell.value)) return;
      rowHasValue = true;
      if (colNumber > maxCol) maxCol = colNumber;
    });
    if (rowHasValue && rowNumber > maxRow) maxRow = rowNumber;
  });

  const merges = Array.isArray(sheet.model?.merges) ? sheet.model.merges : [];
  for (const mergeRef of merges) {
    let range;
    try {
      range = XLSX.utils.decode_range(mergeRef);
    } catch (error) {
      continue;
    }
    const topLeftCell = sheet.getRow(range.s.r + 1).getCell(range.s.c + 1);
    if (!isMeaningfulCellValue(topLeftCell.value)) continue;
    maxRow = Math.max(maxRow, range.e.r + 1);
    maxCol = Math.max(maxCol, range.e.c + 1);
  }

  if (maxRow <= 0) {
    maxRow = Math.max(1, sheet.actualRowCount || sheet.rowCount || 1);
  }
  if (maxCol <= 0) {
    maxCol = Math.max(1, sheet.actualColumnCount || sheet.columnCount || 1);
  }

  return { maxRow, maxCol };
};

const normalizeTableSheetLayout = (sheet, { endRowOverride = null } = {}) => {
  if (!sheet) return;
  const { maxRow, maxCol } = resolveSheetUsedRange(sheet);
  const endRow = Number.isFinite(endRowOverride) && endRowOverride > 0
    ? endRowOverride
    : maxRow;
  const endCol = XLSX.utils.encode_col(Math.max(0, maxCol - 1));
  const nextPageSetup = {
    ...sheet.pageSetup,
    paperSize: 9,
    orientation: 'landscape',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    horizontalCentered: true,
    verticalCentered: false,
    printArea: `A1:${endCol}${endRow}`
  };
  delete nextPageSetup.scale;
  sheet.pageSetup = nextPageSetup;
};

const resolveLastMeaningfulRow = (sheet) => {
  if (!sheet) return 1;
  const { maxRow, maxCol } = resolveSheetUsedRange(sheet);
  const safeMaxCol = Math.max(1, maxCol);

  for (let rowNo = Math.max(1, maxRow); rowNo >= 1; rowNo -= 1) {
    const row = sheet.getRow(rowNo);
    let hasValue = false;
    for (let colNo = 1; colNo <= safeMaxCol; colNo += 1) {
      if (isMeaningfulCellValue(row.getCell(colNo).value)) {
        hasValue = true;
        break;
      }
    }
    if (hasValue) return rowNo;
  }

  return 1;
};

const normalizeNarrativeSheetLayout = (sheet, { minLastRow = 3 } = {}) => {
  if (!sheet) return;
  const { maxCol } = resolveSheetUsedRange(sheet);
  const endRow = Math.max(minLastRow, resolveLastMeaningfulRow(sheet));
  const endCol = XLSX.utils.encode_col(Math.max(0, maxCol - 1));
  const nextPageSetup = {
    ...sheet.pageSetup,
    paperSize: 9,
    orientation: 'landscape',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    horizontalCentered: true,
    verticalCentered: false,
    printArea: `A1:${endCol}${endRow}`
  };
  delete nextPageSetup.scale;
  sheet.pageSetup = nextPageSetup;
};

const pruneSheetAfterRow = (sheet, lastRowToKeep) => {
  if (!sheet || !Number.isFinite(lastRowToKeep) || lastRowToKeep < 1) return;
  const merges = Array.isArray(sheet.model?.merges) ? [...sheet.model.merges] : [];
  for (const mergeRef of merges) {
    let range;
    try {
      range = XLSX.utils.decode_range(mergeRef);
    } catch (error) {
      continue;
    }
    const startRow = range.s.r + 1;
    const endRow = range.e.r + 1;
    if (startRow > lastRowToKeep || endRow > lastRowToKeep) {
      try {
        sheet.unMergeCells(mergeRef);
      } catch (error) {
        // Ignore invalid/unapplied merge refs.
      }
    }
  }

  if (sheet.rowCount > lastRowToKeep) {
    sheet.spliceRows(lastRowToKeep + 1, sheet.rowCount - lastRowToKeep);
  }

  // Excel template rows may still carry visual styles after splice.
  // Clear a safe trailing window to avoid ghost grid lines in PDF conversion.
  const clearColEnd = Math.max(7, Math.min(16, sheet.actualColumnCount || sheet.columnCount || 7));
  const clearRowEnd = Math.min(sheet.rowCount || lastRowToKeep, lastRowToKeep + 180);
  for (let rowNo = lastRowToKeep + 1; rowNo <= clearRowEnd; rowNo += 1) {
    const row = sheet.getRow(rowNo);
    row.height = undefined;
    for (let colNo = 1; colNo <= clearColEnd; colNo += 1) {
      const cell = row.getCell(colNo);
      cell.value = null;
      cell.style = { ...cell.style, border: undefined, fill: undefined };
    }
  }
};

const isPlaceholderDots = (text) => {
  const normalized = String(text || '').replace(/\s+/g, '');
  if (!normalized) return false;
  return /^[.…·]+$/.test(normalized);
};

const cleanupEmptyCodeTableRows = (sheet, options = {}) => {
  if (!sheet) return;
  const { keepLastTotal = true, codeCols = 4 } = options;
  const { maxRow, maxCol } = resolveSheetUsedRange(sheet);
  const safeMaxCol = Math.max(1, Math.min(maxCol, 12));
  const inspectCodeCols = Math.max(1, Math.min(codeCols, safeMaxCol));
  const totalRows = [];

  const clearRow = (rowNo) => {
    const row = sheet.getRow(rowNo);
    for (let colNo = 1; colNo <= safeMaxCol; colNo += 1) {
      row.getCell(colNo).value = null;
    }
  };

  for (let rowNo = 1; rowNo <= maxRow; rowNo += 1) {
    const row = sheet.getRow(rowNo);
    const firstCellText = parseCellText(row.getCell(1).value).trim();
    if (firstCellText === '合计') {
      totalRows.push(rowNo);
    }

    let hasDots = false;
    let hasContent = false;
    for (let colNo = 1; colNo <= inspectCodeCols; colNo += 1) {
      const text = parseCellText(row.getCell(colNo).value).trim();
      if (!text) continue;
      if (isPlaceholderDots(text)) {
        hasDots = true;
      } else {
        hasContent = true;
      }
    }
    if (hasDots && !hasContent) {
      clearRow(rowNo);
    }
  }

  if (totalRows.length <= 1) return;
  const keepRowNo = keepLastTotal ? totalRows[totalRows.length - 1] : totalRows[0];
  for (const rowNo of totalRows) {
    if (rowNo === keepRowNo) continue;
    clearRow(rowNo);
  }
};

const normalizeEmptyCodeTableLayout = (sheet, options = {}) => {
  if (!sheet) return;
  const {
    dataStartRow = 9,
    dataEndRow = 20,
    totalRow = 21,
    colCount = 7,
    totalLabelMergeCols = 4
  } = options;

  const thinBlackBorder = {
    top: { style: 'thin', color: { argb: 'FF000000' } },
    left: { style: 'thin', color: { argb: 'FF000000' } },
    right: { style: 'thin', color: { argb: 'FF000000' } },
    bottom: { style: 'thin', color: { argb: 'FF000000' } }
  };

  const merges = Array.isArray(sheet.model?.merges) ? [...sheet.model.merges] : [];
  for (const mergeRef of merges) {
    let range;
    try {
      range = XLSX.utils.decode_range(mergeRef);
    } catch (error) {
      continue;
    }
    const rowStart = range.s.r + 1;
    const rowEnd = range.e.r + 1;
    const colStart = range.s.c + 1;
    const colEnd = range.e.c + 1;

    const inDataArea = rowStart <= dataEndRow && rowEnd >= dataStartRow;
    const overlapTotalCodeArea = rowStart <= totalRow
      && rowEnd >= totalRow
      && colStart <= totalLabelMergeCols
      && colEnd >= 1;

    if (!inDataArea && !overlapTotalCodeArea) continue;
    try {
      sheet.unMergeCells(mergeRef);
    } catch (error) {
      // Ignore invalid merge refs.
    }
  }

  // Data rows should be a clean empty grid.
  for (let rowNo = dataStartRow; rowNo <= dataEndRow; rowNo += 1) {
    const row = sheet.getRow(rowNo);
    for (let colNo = 1; colNo <= colCount; colNo += 1) {
      const cell = row.getCell(colNo);
      cell.value = null;
      cell.style = { ...cell.style, border: cloneValue(thinBlackBorder) };
    }
  }

  const total = sheet.getRow(totalRow);
  for (let colNo = 1; colNo <= colCount; colNo += 1) {
    const cell = total.getCell(colNo);
    cell.value = null;
    cell.style = { ...cell.style, border: cloneValue(thinBlackBorder) };
  }
  total.getCell(1).value = '合计';

  try {
    const endCol = XLSX.utils.encode_col(Math.max(0, totalLabelMergeCols - 1));
    sheet.mergeCells(`A${totalRow}:${endCol}${totalRow}`);
  } catch (error) {
    // Ignore merge errors when already merged.
  }
};

/**
 * Helper to set an "Empty Table" note at the bottom
 */
const setEmptyTableNote = (sheet, noteText, mergeToCol = 7, options = {}) => {
  if (!sheet || !noteText) return;

  const {
    preferLastTotalRow = false,
    afterData = false,
    pruneAfterNote = true,
    outsideTable = false
  } = options;

  const { maxRow, maxCol } = resolveSheetUsedRange(sheet);
  let targetRowIdx = maxRow + 1;
  let firstTotalRowIdx = 0;
  let lastTotalRowIdx = 0;
  let noteRowIdx = 0;

  sheet.eachRow((row, rowNumber) => {
    const firstCellText = parseCellText(row.getCell(1).value).trim();
    if (firstCellText === '合计') {
      if (firstTotalRowIdx === 0) firstTotalRowIdx = rowNumber;
      lastTotalRowIdx = rowNumber;
    }
    if (firstCellText.match(/^注[:：]/)) {
      noteRowIdx = rowNumber;
    }
  });

  if (afterData) {
    targetRowIdx = maxRow + 1;
  } else if (preferLastTotalRow && lastTotalRowIdx > 0) {
    targetRowIdx = lastTotalRowIdx + 1;
  } else if (noteRowIdx > 0) {
    targetRowIdx = noteRowIdx;
  } else if (firstTotalRowIdx > 0) {
    // Empty function tables may contain placeholder rows between duplicated totals.
    // Put note right after the first "合计" row to avoid keeping visual blank rows.
    targetRowIdx = firstTotalRowIdx + 1;
  }

  const safeMergeToCol = Math.max(1, Math.min(mergeToCol, maxCol));
  const row = sheet.getRow(targetRowIdx);
  const cell = row.getCell(1);
  const fallbackFont = findSheetBodyFont(sheet, 1, 1, 80);

  for (let colNo = 1; colNo <= safeMergeToCol; colNo += 1) {
    row.getCell(colNo).style = { ...row.getCell(colNo).style };
    row.getCell(colNo).value = null;
  }

  cell.value = noteText;
  cell.alignment = { wrapText: true, vertical: 'top', horizontal: 'left' };
  if (!hasFont(cell.font) && hasFont(fallbackFont)) {
    cell.font = cloneValue(fallbackFont);
  }

  try {
    sheet.mergeCells(targetRowIdx, 1, targetRowIdx, safeMergeToCol);
  } catch (e) {
    // Ignore merge errors
  }

  if (!outsideTable) {
    cell.border = {
      top: { style: 'thin', color: BLACK_FONT_COLOR },
      left: { style: 'thin', color: BLACK_FONT_COLOR },
      right: { style: 'thin', color: BLACK_FONT_COLOR },
      bottom: { style: 'thin', color: BLACK_FONT_COLOR }
    };
  } else {
    for (let colNo = 1; colNo <= safeMergeToCol; colNo += 1) {
      row.getCell(colNo).border = undefined;
      row.getCell(colNo).fill = undefined;
    }
  }

  const width = getColumnSpanWidth(sheet, 1, safeMergeToCol);
  adjustRowHeight(row, noteText, {
    charsPerLine: Math.max(14, Math.floor(width * 0.85)),
    minHeight: 22,
    maxHeight: 36,
    respectExistingHeight: false
  });

  if (pruneAfterNote) {
    // For empty tables, remove all rows below note to match official layout.
    pruneSheetAfterRow(sheet, targetRowIdx);
    normalizeTableSheetLayout(sheet, { endRowOverride: targetRowIdx });
    return;
  }

  normalizeTableSheetLayout(sheet);
};

const BLACK_FONT_COLOR = { argb: 'FF000000' };

const normalizeCellTextColorToBlack = (cell) => {
  if (!cell) return;

  const value = cell.value;
  if (value && typeof value === 'object' && Array.isArray(value.richText)) {
    cell.value = {
      ...value,
      richText: value.richText.map((part) => ({
        ...part,
        font: {
          ...(part.font || {}),
          color: BLACK_FONT_COLOR
        }
      }))
    };
  }

  if (cell.font) {
    cell.font = {
      ...cell.font,
      color: BLACK_FONT_COLOR
    };
  }
};

const applyCoverTypography = (sheet) => {
  if (!sheet) return;

  const coverTitleCell = sheet.getCell('A3');
  const coverUnitCell = sheet.getCell('A9');
  const applyMergedRangeTypography = (cellAddr, font, alignment) => {
    const cell = sheet.getCell(cellAddr);
    const rowNo = cell.row;
    const colNo = cell.col;
    let colStart = colNo;
    let colEnd = colNo;
    const mergeRef = findMergedRangeRef(sheet, rowNo, colNo);
    if (mergeRef) {
      try {
        const range = XLSX.utils.decode_range(mergeRef);
        colStart = range.s.c + 1;
        colEnd = range.e.c + 1;
      } catch (error) {
        colStart = colNo;
        colEnd = colNo;
      }
    }

    for (let c = colStart; c <= colEnd; c += 1) {
      const target = sheet.getRow(rowNo).getCell(c);
      target.font = cloneValue(font);
      target.alignment = {
        ...(target.alignment || {}),
        ...(alignment || {})
      };
    }
  };

  // Flatten rich text runs on cover title to avoid inherited red fragments in PDF.
  const coverTitleText = parseCellText(coverTitleCell.value).trim();
  const coverUnitText = parseCellText(coverUnitCell.value).trim();

  const coverTitleFont = {
    // Prefer widely-supported sans-serif bold to keep uniform stroke weight in PDF conversion.
    name: '\u9ed1\u4f53',
    size: 36,
    bold: true,
    charset: 134,
    color: BLACK_FONT_COLOR
  };
  const coverUnitFont = {
    name: '\u6977\u4f53_GB2312',
    size: 18,
    bold: false,
    charset: 134,
    color: BLACK_FONT_COLOR
  };

  coverTitleCell.value = coverTitleText
    ? {
      richText: Array.from(coverTitleText).map((ch) => ({
        text: ch,
        font: cloneValue(coverTitleFont)
      }))
    }
    : '';
  coverUnitCell.value = coverUnitText;

  applyMergedRangeTypography('A3', coverTitleFont, { horizontal: 'center', vertical: 'middle' });
  applyMergedRangeTypography('A9', coverUnitFont, { horizontal: 'center', vertical: 'middle' });

  sheet.eachRow({ includeEmpty: false }, (row) => {
    row.eachCell({ includeEmpty: false }, (cell) => {
      normalizeCellTextColorToBlack(cell);
    });
  });
};

const applyDirectoryTypography = (sheet) => {
  if (!sheet) return;
  const titleCell = sheet.getCell('A1');
  titleCell.value = parseCellText(titleCell.value);
  titleCell.font = {
    name: '\u5b8b\u4f53',
    size: 20,
    bold: false,
    color: BLACK_FONT_COLOR
  };

  sheet.eachRow((row, rowNo) => {
    if (rowNo < 4) return;
    const cell = row.getCell(1);
    if (cell.value === null || cell.value === undefined || String(cell.value).trim() === '') return;
    cell.value = parseCellText(cell.value);
    cell.font = {
      name: '\u4eff\u5b8b_GB2312',
      size: 14,
      bold: false,
      color: BLACK_FONT_COLOR
    };
  });
};

const applyBodyTypography = (sheet) => {
  if (!sheet) return;
  sheet.eachRow((row, rowNo) => {
    if (rowNo < 3) return;
    row.eachCell({ includeEmpty: false }, (cell) => {
      cell.font = {
        name: '\u5b8b\u4f53',
        size: 12,
        bold: false,
        color: BLACK_FONT_COLOR
      };
    });
  });
};

const applyNarrativeTitleAlignment = (sheet) => {
  if (!sheet) return;
  const titleCell = sheet.getCell('A1');
  const titleText = parseCellText(titleCell.value).trim();
  if (!titleText) return;

  titleCell.value = titleText;
  titleCell.alignment = {
    horizontal: 'center',
    vertical: 'middle'
  };
  titleCell.font = {
    ...(titleCell.font || {}),
    name: '\u5b8b\u4f53',
    size: 18,
    bold: false,
    color: BLACK_FONT_COLOR
  };

  const row = sheet.getRow(1);
  if (!Number.isFinite(row.height) || row.height < 24) {
    row.height = 24;
  }
  sheet.pageSetup = {
    ...(sheet.pageSetup || {}),
    horizontalCentered: true
  };
};

const BUDGET_EXPLANATION_TITLE_REGEX = /(?:单位|部门)?预算编制说明/;

const enforceBudgetExplanationTitleCenter = (workbook) => {
  if (!workbook) return;
  workbook.eachSheet((sheet) => {
    const titleCell = sheet.getCell('A1');
    const titleText = parseCellText(titleCell.value).trim();
    if (!titleText || !BUDGET_EXPLANATION_TITLE_REGEX.test(titleText)) return;

    titleCell.value = titleText;
    titleCell.alignment = {
      ...(titleCell.alignment || {}),
      horizontal: 'center',
      vertical: 'middle'
    };
    titleCell.font = {
      ...(titleCell.font || {}),
      name: '\u5b8b\u4f53',
      size: 18,
      bold: false,
      color: BLACK_FONT_COLOR
    };

    const row = sheet.getRow(1);
    if (!Number.isFinite(row.height) || row.height < 24) {
      row.height = 24;
    }

    sheet.pageSetup = {
      ...(sheet.pageSetup || {}),
      horizontalCentered: true,
      verticalCentered: false
    };
  });
};

const normalizeTextCellIndent = ({ sheet, cellAddr = 'A3', formatOptions = {} }) => {
  if (!sheet) return;
  const cell = sheet.getCell(cellAddr);
  const raw = parseCellText(cell.value);
  if (!raw) return;
  const formatted = formatParagraphIndent(raw, formatOptions);
  if (formatted === raw) return;
  cell.value = formatted;
};

const failExport = (message, details) => {
  throw new AppError({ statusCode: 422, code: 'BUDGET_EXPORT_UNVERIFIED', message, details });
};

// The preview and the public tables must use the same facts. Recheck
// the persisted snapshot against the original instead of trusting a draft
// left behind by an older parser or accepting a hand-edited line amount.
const verifyBudgetSnapshot = (source, values) => {
  const names = new Map(source.texts.map(t => [t.key, t.value_text]));
  const items = new Map();
  const fen = n => n == null || n === '' || !Number.isFinite(Number(n)) ? null : Math.round(n * 100);
  for (const { key, value_numeric: value } of source.facts) {
    if (values?.facts && fen(values.facts[key]) !== fen(value)) {
      failExport('草稿与原件金额不一致，请重新导入并核对。', { key });
    }
    const code = key.match(/^amount_line_item_(\d{7})$/)?.[1];
    if (!code || value === 0) continue;
    const label = [['class_' + code.slice(0, 3), '类'], ['type_' + code.slice(0, 5), '款'], ['line_item_' + code, '项']]
      .map(([id, level]) => names.has('name_' + id) ? names.get('name_' + id) + '（' + level + '）' : '').join('');
    items.set('line_item_' + code, { label, value });
  }
  for (const item of values?.line_items_reason || []) {
    const key = String(item.item_key || '').replace(/^amount_/, '');
    const fact = items.get(key);
    if (!fact || !fact.label || String(item.item_label).trim() !== fact.label
      || fen(Number(item.amount_current_wanyuan) * 10000) !== fen(fact.value)) {
      failExport('科目说明与原件不符或重复，请核对。', { key });
    }
    if (!String(item.reason_text || '').replace(/^主要用于[:：]?/, '').trim()) {
      failExport('请填写该科目的实际用途。', { key });
    }
    items.delete(key);
  }
  if (items.size) failExport('编制说明缺少财政拨款支出科目。', { keys: [...items.keys()] });
};

const fillExcelTemplate = async ({
  templatePath, sourcePath, outputPath, values, year, caliber = 'unit',
  expectedSourceSha, unitName, departmentName
}) => {
  const { readBudgetSource } = require('./budgetSource');
  const manualName = normalizeUnitName(resolveManualText(values, 'unit_full_name'));
  const source = readBudgetSource(sourcePath, {
    year, caliber,
    unitName: unitName || (caliber === 'unit' ? manualName || undefined : undefined),
    departmentName: departmentName || (caliber === 'department' ? manualName || undefined : undefined)
  });
  const { identity } = source;
  if (expectedSourceSha && expectedSourceSha !== identity.sha256) failExport('原件已改变，请重新核对。');
  if (identity.warnings?.length) failExport('源表存在尚未核实的差异。', { warnings: identity.warnings });
  edition(identity.year);
  verifyBudgetSnapshot(source, values);
  const name = (caliber === 'department' ? departmentName : unitName) || manualName || identity.name;
  const comparable = v => v.normalize('NFKC').replace(/\s/g, '');
  if (manualName && comparable(manualName) !== comparable(name)) failExport('报告名称与所选编制主体不一致。');
  const payload = buildPayload({
    year: identity.year, caliber,
    values: { ...values, manual_inputs: { ...values?.manual_inputs, unit_full_name: { value_text: name } } }
  });
  const required = ['main_functions', 'organizational_structure', 'glossary', 'other_notes', 'explanation_block'];
  if (!resolveManualText(values, 'budget_explanation')) failExport('请先补充预算编制说明。');
  if (caliber === 'department') required.push('project_expense');
  for (const key of required) {
    if (!payload.manualTexts[key] || /待填写/.test(payload.manualTexts[key])) failExport('请先补充预算说明。', { key });
  }
  const template = await fs.readFile(templatePath);
  const templateSha = crypto.createHash('sha256').update(template).digest('hex');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(template);
  const tables = fillBudgetTables({ source, workbook, payload });

  // 4. Update Year Wrappers
  const yearNum = Number(payload.year);
  const prevYearNum = Number(payload.prevYear);

  for (const sheetName of payload.yearUpdateSheets) {
    const sheet = workbook.getWorksheet(sheetName);
    if (!sheet) continue;

    sheet.eachRow((row) => {
      row.eachCell((cell) => {
        if (typeof cell.value === 'string') {
          let val = cell.value;
          val = val
            .replace(/2026/g, '__CURR_YEAR__')
            .replace(/2025/g, '__PREV_YEAR__')
            .replace(/__CURR_YEAR__/g, String(yearNum))
            .replace(/__PREV_YEAR__/g, String(prevYearNum));

          val = val
            .replace(/比\s*20\d{2}\s*年预算/g, `比${prevYearNum}年预算`)
            .replace(/与\s*20\d{2}\s*年预算/g, `与${prevYearNum}年预算`)
            .replace(/较\s*20\d{2}\s*年预算/g, `较${prevYearNum}年预算`);

          if (/预算编制说明/.test(val) || /“三公”经费预算情况说明/.test(val) || /区级(?:单位|部门)?预算/.test(val)) {
            val = val.replace(/20\d{2}年/g, `${yearNum}年`);
          }
          if (val !== cell.value) cell.value = val;
        }
      });
    });
  }

  // 5. Build Directory Project Section
  const directorySheet = workbook.getWorksheet(payload.sheetNames.directory);
  if (directorySheet) {
    directorySheet.eachRow((row) => {
      const cell = row.getCell(1);
      const text = parseCellText(cell.value);
      if (/^\s*9[.．]/.test(text)) {
        cell.value = '    9. ' + tableNine(payload.year, payload.subjectLabel);
      } else if (text) cell.value = text.replace(/…+\s*$/, '').trimEnd();
    });
    applyDirectoryTypography(directorySheet);
  }

  // 6. Cover Unit Text
  const coverSheet = workbook.getWorksheet(payload.sheetNames.cover);
  if (coverSheet) {
    if (payload.coverUnitText) {
      coverSheet.getCell('A9').value = payload.coverUnitText;
    }
    coverSheet.getCell('A3').value = '上海市普陀区' + payload.year + '年区级' + payload.subjectLabel + '预算';
    coverSheet.getRow(3).height = 63;
    coverSheet.getRow(9).height = 48;
    applyCoverTypography(coverSheet);
  }

  for (const [sheet, area] of [[coverSheet, 'A1:M19'], [directorySheet, 'A1:A' + resolveLastMeaningfulRow(directorySheet)]]) {
    if (!sheet) failExport('预算模板缺少封面或目录。');
    sheet.pageSetup = {
      ...sheet.pageSetup, paperSize: 9, orientation: 'landscape', fitToPage: true,
      fitToHeight: 1, fitToWidth: 1, horizontalCentered: true, printArea: area
    };
    delete sheet.pageSetup.scale;
  }
  // LibreOffice cannot scale an over-wide, single-column sheet reliably.
  // Leave a real margin on each side instead of letting it clip the first glyphs.
  directorySheet.getColumn(1).width = 100;
  directorySheet.eachRow((row, n) => {
    if (n < 4) return;
    const cell = row.getCell(1);
    cell.alignment = { horizontal: 'left', vertical: 'middle', shrinkToFit: true };
  });
  for (const key of ['functions', 'org', 'glossary', 'other', 'project', 'explanation']) {
    const sheet = workbook.getWorksheet(payload.sheetNames[key]);
    if (sheet) sheet.getColumn(1).width = 104;
  }
  if (caliber === 'department') {
    const projectSheet = workbook.getWorksheet(payload.sheetNames.project);
    if (!projectSheet) failExport('部门预算模板缺少项目章节。');
    const project = payload.manualTexts.project_title;
    projectSheet.getCell('A1').value = project ? '项目经费情况说明（' + project + '）' : '项目经费情况说明';
  }

  const issuer = issuerTitle(payload.unitName, caliber);
  for (const [key, title] of [['functions', '主要职能'], ['org', '机构设置']]) {
    const sheet = workbook.getWorksheet(payload.sheetNames[key]);
    if (!sheet) failExport('模板缺少' + title + '章节。');
    sheet.getCell('A1').value = issuer + title;
  }

  // 7. Manual Texts Block Writing
  const mergeSingleColumnRange = ({ sheet, rowStart, rowEnd, col }) => {
    if (!sheet || rowEnd < rowStart) return;
    const merges = Array.isArray(sheet.model?.merges) ? [...sheet.model.merges] : [];
    for (const mergeRef of merges) {
      let range;
      try {
        range = XLSX.utils.decode_range(mergeRef);
      } catch (error) {
        continue;
      }
      const mergeRowStart = range.s.r + 1;
      const mergeRowEnd = range.e.r + 1;
      const mergeColStart = range.s.c + 1;
      const mergeColEnd = range.e.c + 1;
      const overlapsRows = !(mergeRowEnd < rowStart || mergeRowStart > rowEnd);
      const overlapsCol = mergeColStart <= col && mergeColEnd >= col;
      if (overlapsRows && overlapsCol) {
        try {
          sheet.unMergeCells(mergeRef);
        } catch (error) {
          // Ignore invalid merge refs and continue.
        }
      }
    }

    if (rowEnd > rowStart) {
      try {
        sheet.mergeCells(rowStart, col, rowEnd, col);
      } catch (error) {
        // Ignore merge conflicts and continue best effort.
      }
    }
  };

  const disclosureLines = new Map();
  const setTextBlock = (sheetName, cellAddr, text, maxRows = 220, options = {}) => {
    const {
      splitSections = false,
      splitSubSections = true,
      indentSubSectionHeadings = false,
      indentTopLevelHeadings = false,
      minRows = 15,
      lineHeight = 20,
      forceLineLayout = false
    } = options;
    const sheet = workbook.getWorksheet(sheetName);
    if (!sheet || !text) return;

    const startCell = sheet.getCell(cellAddr);
    const startRow = startCell.row;
    const startCol = startCell.col;
    const templateFont = hasFont(startCell.font)
      ? cloneValue(startCell.font)
      : findSheetBodyFont(sheet, startRow, startCol, 40);
    const formattedText = formatParagraphIndent(text, {
      splitSections,
      splitSubSections,
      indentSubSectionHeadings,
      indentTopLevelHeadings
    });

    const baseSpan = resolveMergedSpan(sheet, startRow, startCol);
    const firstWidth = getColumnSpanWidth(sheet, startCol, Math.max(1, baseSpan.cols));
    const charsPerLine = Math.max(12, Math.floor(firstWidth * NARRATIVE_WRAP_WIDTH_FACTOR));
    const paragraphs = splitSections
      ? formattedText.split('\n').map(line => wrapTextToPhysicalLines(line, charsPerLine)) : null;
    const physicalLines = paragraphs ? paragraphs.flat() : wrapTextToPhysicalLines(formattedText, charsPerLine);
    if (physicalLines.length > maxRows) failExport('说明篇幅超出模板容量，无法完整显示。', { sheetName, maxRows });
    // LibreOffice can auto-scale an entire sheet to fit a single long
    // paragraph in a vertical merge, ignoring wrapText (12 pt -> 3.5 pt).
    // Only merge short hard lines; soft-wrapped lines get real separate rows.
    const fitsWithoutWrapping = formattedText.split(/\r?\n/)
      .every(line => estimateTextUnits(line) <= charsPerLine);
    const useMergedLayout = !forceLineLayout && fitsWithoutWrapping
      && baseSpan.cols === 1 && baseSpan.rows > 1 && physicalLines.length <= 14;

    if (!useMergedLayout) {
      if (splitSections) disclosureLines.set(sheetName, paragraphs);
      const mergeRef = findMergedRangeRef(sheet, startRow, startCol);
      if (mergeRef) {
        try {
          sheet.unMergeCells(mergeRef);
        } catch (error) {
          // Ignore invalid merge refs and continue.
        }
      }

      const writeCount = Math.min(maxRows, Math.max(1, physicalLines.length));
      for (let idx = 0; idx < writeCount; idx += 1) {
        const rowNo = startRow + idx;
        const row = sheet.getRow(rowNo);
        const cell = row.getCell(startCol);
        cell.value = physicalLines[idx];
        cell.alignment = { wrapText: false, vertical: 'top', horizontal: 'left' };
        if (!hasFont(cell.font) && hasFont(templateFont)) {
          cell.font = cloneValue(templateFont);
        }
        row.height = lineHeight;
      }

      const clearStart = startRow + writeCount;
      const clearEnd = sheet.rowCount;
      for (let rowNo = clearStart; rowNo <= clearEnd; rowNo += 1) {
        const cell = sheet.getRow(rowNo).getCell(startCol);
        if (cell.value !== null && cell.value !== undefined) {
          cell.value = null;
        }
      }

      normalizeNarrativeSheetLayout(sheet, {
        minLastRow: Math.max(startRow, startRow + writeCount - 1)
      });
      return;
    }

    const minRowsByTemplate = Math.max(1, baseSpan.rows);
    const targetRows = Math.max(
      minRowsByTemplate,
      minRows,
      Math.min(maxRows, Math.max(1, physicalLines.length + 1))
    );
    const endRow = startRow + targetRows - 1;

    mergeSingleColumnRange({
      sheet,
      rowStart: startRow,
      rowEnd: endRow,
      col: startCol
    });

    const startCellAfterMerge = sheet.getCell(cellAddr);
    startCellAfterMerge.value = formattedText;
    startCellAfterMerge.alignment = { wrapText: true, vertical: 'top', horizontal: 'left' };
    if (!hasFont(startCellAfterMerge.font) && hasFont(templateFont)) {
      startCellAfterMerge.font = cloneValue(templateFont);
    }

    for (let rowNo = startRow; rowNo <= endRow; rowNo += 1) {
      sheet.getRow(rowNo).height = lineHeight;
    }

    const clearEnd = sheet.rowCount;
    for (let rowNo = endRow + 1; rowNo <= clearEnd; rowNo += 1) {
      const cell = sheet.getRow(rowNo).getCell(startCol);
      if (cell.value !== null && cell.value !== undefined) {
        cell.value = null;
      }
    }

    normalizeNarrativeSheetLayout(sheet, { minLastRow: endRow });
  };

  const setExplanationBlocks = (sheetName, introText, lineItems = []) => {
    const sheet = workbook.getWorksheet(sheetName);
    if (!sheet) return;

    const intro = String(introText || '').trim();
    const detail = Array.isArray(lineItems)
      ? lineItems.map((item) => String(item || '').trim()).filter(Boolean)
      : [];

    if (!intro && detail.length === 0) return;

    const formattedIntro = formatParagraphIndent(intro, {
      splitSections: false,
      splitSubSections: true,
      indentSubSectionHeadings: false,
      indentTopLevelHeadings: false
    });

    const startCell = sheet.getCell('A3');
    const startRow = startCell.row;
    const startCol = startCell.col;

    const templateFont = hasFont(startCell.font)
      ? cloneValue(startCell.font)
      : findSheetBodyFont(sheet, startRow, startCol, 40);

    const baseSpan = resolveMergedSpan(sheet, startRow, startCol);
    const baseCols = Math.max(1, baseSpan.cols);
    const firstWidth = getColumnSpanWidth(sheet, startCol, baseCols);
    const charsPerLine = Math.max(12, Math.floor(firstWidth * EXPLANATION_WRAP_WIDTH_FACTOR));

    const mergeRef = findMergedRangeRef(sheet, startRow, startCol);
    if (mergeRef) {
      try {
        sheet.unMergeCells(mergeRef);
      } catch (error) {
        // Ignore
      }
    }

    let currentRow = startRow;
    const FIRST_LINE_INDENT = '\u3000\u3000';

    const writeBlockToRow = (text, isParagraph) => {
      const cellText = isParagraph ? text : (text.startsWith(FIRST_LINE_INDENT) ? text : `${FIRST_LINE_INDENT}${text}`);
      if (estimateTextUnits(cellText) > charsPerLine * 8 || cellText.split('\n').length > 8) {
        const parts = wrapTextToPhysicalLines(cellText, charsPerLine);
        for (let offset = 0; offset < parts.length; offset += 5) {
          writeBlockToRow(parts.slice(offset, offset + 5).join('\n'), true);
        }
        return;
      }
      if (baseCols > 1) {
        try {
          sheet.mergeCells(currentRow, startCol, currentRow, startCol + baseCols - 1);
        } catch (error) {
          // Ignore
        }
      }
      const cell = sheet.getRow(currentRow).getCell(startCol);
      cell.value = cellText;
      cell.alignment = { wrapText: true, vertical: 'middle', horizontal: 'left' };
      if (!hasFont(cell.font) && hasFont(templateFont)) {
        cell.font = cloneValue(templateFont);
      }
      adjustRowHeight(sheet.getRow(currentRow), cellText, {
        charsPerLine: Math.floor(charsPerLine * 0.95),
        minHeight: 24,
        maxHeight: 390,
        respectExistingHeight: false,
        lineHeight: 18
      });
      currentRow += 1;
    };

    if (formattedIntro) {
      writeBlockToRow(formattedIntro, true);
    }

    for (const item of detail) {
      writeBlockToRow(item, false);
    }

    const clearEnd = sheet.rowCount;
    for (let rowNo = currentRow; rowNo <= clearEnd; rowNo += 1) {
      if (baseCols > 1) {
        try {
          sheet.unMergeCells(rowNo, startCol, rowNo, startCol + baseCols - 1);
        } catch (e) { }
      }
      const cell = sheet.getRow(rowNo).getCell(startCol);
      if (cell.value !== null && cell.value !== undefined) {
        cell.value = null;
      }
      sheet.getRow(rowNo).height = undefined;
    }

    normalizeNarrativeSheetLayout(sheet, { minLastRow: Math.max(startRow, currentRow - 1) });
  };

  const projectSheetText = String(payload.manualTexts.project_expense || '')
    .replace(/^\s*七、项目经费情况说明\s*\n?/u, '');

  setTextBlock(payload.sheetNames.functions, 'A3', payload.manualTexts.main_functions, 400, {
    forceUnmergeVertical: true,
    indentTopLevelHeadings: true,
    minRowHeight: 18,
    maxRowHeight: 44,
    lineHeight: 20,
    uniformLineHeight: true,
    respectExistingHeight: false
  });
  setTextBlock(payload.sheetNames.org, 'A3', payload.manualTexts.organizational_structure, 400, {
    forceUnmergeVertical: true,
    minRowHeight: 18,
    maxRowHeight: 44,
    lineHeight: 20,
    uniformLineHeight: true,
    respectExistingHeight: false
  });
  setTextBlock(payload.sheetNames.glossary, 'A3', payload.manualTexts.glossary, 220, {
    indentSubSectionHeadings: true,
    forceUnmergeVertical: true,
    minRowHeight: 20,
    maxRowHeight: 36,
    lineHeight: 20,
    uniformLineHeight: true,
    respectExistingHeight: false
  });
  setTextBlock(payload.sheetNames.other, 'A3', payload.manualTexts.other_notes, 800, {
    splitSections: true,
    splitSubSections: true,
    forceUnmergeVertical: true,
    minRowHeight: 18,
    maxRowHeight: 56,
    lineHeight: 20,
    uniformLineHeight: true,
    respectExistingHeight: false
  });
  setTextBlock(payload.sheetNames.project, 'A3', projectSheetText, 600, {
    splitSections: true,
    splitSubSections: false,
    forceUnmergeVertical: true,
    minRowHeight: 18,
    maxRowHeight: 44,
    lineHeight: 20,
    uniformLineHeight: true,
    respectExistingHeight: false
  });
  setExplanationBlocks(payload.sheetNames.explanation, payload.manualTexts.explanation_block, payload.lineItemLines);

  [
    payload.sheetNames.functions,
    payload.sheetNames.org,
    payload.sheetNames.glossary,
    payload.sheetNames.other,
    payload.sheetNames.project,
    payload.sheetNames.explanation
  ].forEach((sheetName) => {
    const sheet = workbook.getWorksheet(sheetName);
    const isGlossarySheet = sheetName === payload.sheetNames.glossary;
    const isFunctionsSheet = sheetName === payload.sheetNames.functions;
    normalizeTextCellIndent({
      sheet,
      cellAddr: 'A3',
      formatOptions: isGlossarySheet
        ? { indentSubSectionHeadings: true }
        : (isFunctionsSheet ? { indentTopLevelHeadings: true } : {})
    });
    applyBodyTypography(sheet);
    applyNarrativeTitleAlignment(sheet);
  });

  // Names were written only to template headings. Never rewrite a source
  // cell or a free-text supplement to hide a leftover XX placeholder.
  payload.tableSheets.forEach((sheetName, idx) => {
    normalizeTableSheetLayout(workbook.getWorksheet(sheetName), { endRowOverride: tables[idx].end });
  });

  // 10. Empty Table Notes
  for (const i of [4, 7]) {
    if (!tables[i].empty) continue;
    const sheet = workbook.getWorksheet(payload.tableSheets[i]);
    const text = i === 4 ? '一般公共预算财政拨款' : '一般公共预算财政拨款基本支出';
    const cols = i === 4 ? 7 : 6;
    normalizeEmptyCodeTableLayout(sheet, { colCount: cols, totalLabelMergeCols: cols - 3 });
    setEmptyTableNote(sheet, '注：本' + payload.subjectLabel + payload.year + '年无' + text + '安排，故本表为空表。',
      cols, { preferLastTotalRow: true, pruneAfterNote: true, outsideTable: true });
  }
  // Government Fund
  const govSheet = workbook.getWorksheet(payload.sheetNames.tableGovFund);
  if (tables[5].empty) {
    cleanupEmptyCodeTableRows(govSheet);
    normalizeEmptyCodeTableLayout(govSheet);
    setEmptyTableNote(
      govSheet,
      `注:本${payload.subjectLabel}${payload.year}年无政府性基金预算财政拨款安排的预算，故本表为空表。`,
      7,
      { preferLastTotalRow: true, pruneAfterNote: true, outsideTable: true }
    );
  }

  // Capital Fund
  const capSheet = workbook.getWorksheet(payload.sheetNames.tableCapital);
  if (tables[6].empty) {
    cleanupEmptyCodeTableRows(capSheet);
    normalizeEmptyCodeTableLayout(capSheet);
    setEmptyTableNote(
      capSheet,
      `注:本${payload.subjectLabel}${payload.year}年无国有资本经营预算财政拨款安排的预算，故本表为空表。`,
      7,
      { preferLastTotalRow: true, pruneAfterNote: true, outsideTable: true }
    );
  }

  // Three Public
  const threePublicSheet = workbook.getWorksheet(payload.sheetNames.tableThreePublic);
  if (tables[8].empty) {
    setEmptyTableNote(threePublicSheet, `注:本${payload.subjectLabel}${payload.year}年无“三公”经费和机关运行经费预算，故本表为空表。`, 7, { afterData: true, outsideTable: true });
  }

  [
    payload.sheetNames.functions,
    payload.sheetNames.org,
    payload.sheetNames.glossary,
    payload.sheetNames.other,
    payload.sheetNames.project,
    payload.sheetNames.explanation
  ].forEach((sheetName) => {
    const s = workbook.getWorksheet(sheetName);
    if (!s) return;
    s.getCell('A1').alignment = { ...s.getCell('A1').alignment, shrinkToFit: true };
    s.getRow(1).height = 35;
    normalizeNarrativeSheetLayout(s, { minLastRow: 3 });
    if (disclosureLines.has(sheetName)) {
      paginateDisclosure(s, disclosureLines.get(sheetName),
        sheetName === payload.sheetNames.other ? disclosureHeadings(payload.year) : projectHeadings);
    }
  });

  enforceBudgetExplanationTitleCenter(workbook);

  workbook.eachSheet((sheet) => {
    sheet.eachRow((row) => row.eachCell((cell) => {
      if (cell.master !== cell) return;
      if (cell.formula || /(?:[xX]{2,}|[xX],[xX]{3}|待填写|#REF!|#DIV\/0!)/.test(parseCellText(cell.value))) {
        failExport('工作簿含模板残留或未核实的公式。', { sheet: sheet.name, address: cell.address });
      }
    }));
    // A template-local "page 1" reset would number every sheet 1.
    delete sheet.pageSetup.firstPageNumber;
    sheet.headerFooter = {};
  });
  await workbook.xlsx.writeFile(outputPath);
  return { identity, templateSha };
};

module.exports = { fillExcelTemplate };
module.exports.__private = {
  paginateDisclosure,
  buildPayload,
  buildProjectExpenseBlock,
  insertSectionParagraphBreaks,
  formatParagraphIndent,
  resolveSheetUsedRange,
  setEmptyTableNote,
  cleanupEmptyCodeTableRows,
  normalizeEmptyCodeTableLayout
};
