// Copy verified public values into a trusted template, never the source XLSX's
// merge graph, print settings, hidden sheets, formulas, metadata, or links.
const XLSX = require('xlsx');
const { tableNine } = require('./budgetPublicLayout');
const { AppError } = require('../errors');
const { asNumber: amount, toFen } = require('./budgetNumbers');

const reject = (message, details) => {
  throw new AppError({ code: 'BUDGET_EXPORT_UNVERIFIED', statusCode: 422, message, details });
};
const THREE_PUBLIC = [
  'three_public_total', 'three_public_outbound', 'three_public_reception',
  'three_public_vehicle_total', 'three_public_vehicle_purchase',
  'three_public_vehicle_operation', 'operation_fund'
];
const WIDTHS = [
  [29, 18, 30, 18, 18, 18, 18],
  [7, 7, 7, 44, 18, 18, 18, 18, 18],
  [7, 7, 7, 49, 20, 20, 20],
  [29, 18, 30, 18, 18, 18, 18],
  [7, 7, 7, 49, 20, 20, 20],
  [7, 7, 7, 49, 20, 20, 20],
  [7, 7, 7, 49, 20, 20, 20],
  [13, 13, 49, 19, 19, 19],
  [17, 20, 17, 17, 17, 17, 21]
];
const top = { style: 'thin', color: { argb: 'FF000000' } };
const border = { top, right: top, bottom: top, left: top };
const font = { name: '宋体', size: 10, color: { argb: 'FF000000' } };
const blank = v => v == null || (typeof v === 'string' && !v.trim());
const compact = v => String(v ?? '').replace(/\s/g, '');
const isAmount = (i, col) => {
  if (i === 0 || i === 3) return col === 2 || col >= 4;
  if (i === 7) return col >= 4;
  return col >= 5;
};
const toYuan = (n, unit, address) => n == null ? null : toFen(n, unit, address) / 100;

// Empty is a cross-table conclusion, not "there weren't any JS numbers".
// In the integrated-system exports a genuinely empty fund sheet can have
// blank F:G and a recalculated zero in E. Require its independent tie-out.
const checkAmount = (value, fact, sheet) => {
  if (blank(value) || blank(fact) || Math.round(value * 100) !== Math.round(fact * 100)) {
    reject(sheet + ' 的合计与已核定的跨表金额不符或缺证。', { sheet });
  }
};
const unmergeBelow = (sheet, row) => {
  for (const ref of sheet.model.merges) {
    if (XLSX.utils.decode_range(ref).e.r + 1 >= row) sheet.unMergeCells(ref);
  }
};

const checkMerges = (sheet, name) => {
  const occupied = new Set();
  for (const range of sheet['!merges'] || []) {
    if (range.e.r > 10000 || range.e.c > 256) reject(name + ' 的合并范围超出预算表边界。');
    for (let r = range.s.r; r <= range.e.r; r++) {
      for (let c = range.s.c; c <= range.e.c; c++) {
        const address = XLSX.utils.encode_cell({ r, c });
        const cell = sheet[address];
        if (occupied.has(address) || ((r !== range.s.r || c !== range.s.c) && (cell?.f || !blank(cell?.v)))) {
          reject(name + ' 公开表合并区域重叠或遮盖数据，请核实。', { address });
        }
        occupied.add(address);
      }
    }
  }
};

const resetBody = (sheet, start, widths, payload, i) => {
  unmergeBelow(sheet, start);
  // The templates contain up to 3,381 styled sample rows and stale totals.
  // Drop only the TEMPLATE body before writing any customer content.
  if (sheet.rowCount >= start) sheet.spliceRows(start, sheet.rowCount - start + 1);
  // ExcelJS spliceRows can retain the last row in a tail-only deletion.
  sheet.eachRow((row, r) => {
    if (r >= start) row.values = [];
  });
  widths.forEach((width, c) => { sheet.getColumn(c + 1).width = width; });
  const last = widths.length;
  const labelRow = i === 8 ? 3 : 4;
  for (const ref of sheet.model.merges) {
    const { s } = XLSX.utils.decode_range(ref);
    if (s.r + 1 === labelRow || s.r === 1) sheet.unMergeCells(ref);
  }
  sheet.mergeCells(2, 1, 2, last);
  sheet.mergeCells(labelRow, 1, labelRow, last - 1);
  // ExcelJS shares a template style object between otherwise unrelated
  // cells and even sheets. Isolate every public header before editing it.
  for (let r = 1; r < start; r++) {
    sheet.getRow(r).eachCell({ includeEmpty: true }, cell => { cell.style = { ...cell.style }; });
  }
  const title = sheet.getCell('A2');
  title.value = i === 8 ? tableNine(payload.year, payload.subjectLabel) : title.text.replace(/^20\d{2}年/, payload.year + '年');
  title.font = { ...font, size: 16 };
  title.alignment = { horizontal: 'center', vertical: 'middle', shrinkToFit: true };
  sheet.getRow(1).height = 5;
  sheet.getRow(2).height = 30;
  const issuer = sheet.getRow(labelRow).getCell(1);
  issuer.value = '编制' + payload.subjectLabel + '：' + payload.unitName;
  issuer.font = { ...font, size: 11 };
  issuer.alignment = { horizontal: 'left', vertical: 'middle', shrinkToFit: true };
  const currency = sheet.getRow(labelRow).getCell(last);
  currency.value = i === 8 ? '单位：万元' : '单位：元';
  currency.font = { ...font, size: 11 };
  currency.alignment = { horizontal: 'right', vertical: 'middle', shrinkToFit: true };
  sheet.getRow(labelRow).height = 22;
  for (let r = i === 8 ? 4 : 6; r < start; r++) {
    const row = sheet.getRow(r);
    row.height = i === 8 ? 34 : 25;
    row.eachCell((cell) => {
      cell.font = { ...font, size: 10 };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      cell.border = border;
    });
  }
};

const writeValue = (cell, value, isMoney, isTotal, isThree) => {
  // A blank fund table note may remove its own borders later. Never let
  // that mutation bleed into a populated income or expenditure table.
  cell.style = {};
  cell.value = value;
  cell.font = { ...font, bold: isTotal };
  cell.border = border;
  cell.alignment = {
    horizontal: isMoney ? 'right' : isTotal || (cell.col <= 3 && /^\d+$/.test(value)) ? 'center' : 'left',
    vertical: 'middle', wrapText: !isMoney, shrinkToFit: isMoney
  };
  // Preserve the verified value to cents. Only the printed view is rounded.
  if (isMoney) cell.numFmt = isThree ? '#,##0.00' : '#,##0';
};

const renderRows = ({ source, index: i, output, widths, start, facts }) => {
  const { identity, workbook } = source;
  const name = identity.sheetNames[i];
  const sheet = workbook.Sheets[name];
  if (!sheet) reject('缺失公开预算表：' + name);
  checkMerges(sheet, name);
  if (i === 8) {
    // Source 2.25 may include prior-year G and current H, combined in
    // an internal subtotal. Only the seven current-year facts are public.
    const nums = THREE_PUBLIC.map(key => {
      const v = amount(facts.get(key), key);
      if (v == null) reject('“三公”或机关运行经费待核对。', { key });
      return toYuan(v, '元', key);
    });
    checkAmount(nums[0], nums[1] + nums[2] + nums[3], name);
    checkAmount(nums[3], nums[4] + nums[5], name);
    const row = output.getRow(7);
    nums.forEach((n, j) => writeValue(row.getCell(j + 1), n / 10000, true, false, true));
    row.height = 42;
    return { empty: nums.every(v => v === 0), end: 7 };
  }
  const unit = identity.units[i];
  if (!['元', '万元'].includes(unit)) reject(name + ' 未确认金额单位。');
  const summary = i === 0 || i === 3;
  const lastCol = widths.length;
  const range = XLSX.utils.decode_range(sheet['!ref'] || 'A1');
  if (range.e.r > 10000 || range.e.c > 256) reject(name + ' 的数据范围超出模板支持范围。');
  const numeric = [];
  const totals = [];
  const pendingSubtotals = [];
  let end = start - 1;
  for (let r = start; r <= range.e.r + 1; r++) {
    const row = output.getRow(r);
    let used = false;
    const values = [];
    for (let c = 1; c <= Math.max(lastCol, range.e.c + 1); c++) {
      const address = XLSX.utils.encode_cell({ r: r - 1, c: c - 1 });
      const cell = sheet[address];
      const v = cell?.v;
      if (cell?.t === 'e' || (cell?.f && blank(v))) reject(name + ' 的公式没有可核验的结果。', { address });
      if (c > lastCol) {
        if (!blank(v)) reject(name + ' 超出公开表列范围，不能静默丢弃。', { address });
        continue;
      }
      if (!blank(v)) used = true;
      if (isAmount(i, c)) {
        const n = toYuan(amount(v, name + '!' + address), unit, address);
        if (n != null) numeric.push(n);
        values.push(n);
      } else {
        // Codes must retain a leading zero, including numeric cells with "00".
        const width = c === 1 ? 3 : 2;
        values.push(blank(v) ? null : !summary && c <= (i === 7 ? 2 : 3) && /^\d+$/.test(v)
          ? String(v).padStart(width, '0') : String(v));
      }
    }
    if (!used) { row.hidden = true; continue; }
    end = r;
    const total = summary
      ? /^收入[总合]计$/.test(compact(values[0])) && /^支出[总合]计$/.test(compact(values[2]))
      : compact(values[0]) === '合计';
    if (total) totals.push({ r, values });
    if (i === 3 && !values[0] && !values[2]) pendingSubtotals.push({ r, values });
    row.hidden = false;
    row.height = 22;
    values.forEach((value, j) => {
      const money = isAmount(i, j + 1);
      writeValue(row.getCell(j + 1), value, money, total, false);
      if (!money && value) {
        row.height = Math.max(row.height, 15 * Math.ceil(value.length / Math.max(1, Math.floor(widths[j] * 0.45))));
      }
    });
    if (!summary && total) {
      const span = i === 7 ? 3 : 4;
      if (values.slice(1, span).some(v => !blank(v))) reject(name + ' 合计栏含未知内容。');
      output.mergeCells(r, 1, r, span);
      row.height = 24;
    }
  }
  if (totals.length !== 1 || totals[0].r !== end) reject(name + ' 需要唯一、明确的末行合计。');
  const total = totals[0].values;
  for (const subtotal of pendingSubtotals) {
    if (![1, 3, 4, 5, 6].every(col => subtotal.values[col] === total[col])) {
      reject(name + ' 财政拨款内部合计与末行不一致。');
    }
    // Audit values stay in XLSX at the source address; print exactly once.
    output.getRow(subtotal.r).hidden = true;
  }
  const key = [
    'budget_expenditure_total', 'budget_revenue_total', 'budget_expenditure_total',
    'fiscal_grant_expenditure_total', 'fiscal_grant_expenditure_general',
    'fiscal_grant_expenditure_gov_fund', 'fiscal_grant_expenditure_capital'
  ][i];
  let empty = false;
  if (identity.sheets[i].status === 'empty') {
    if (![4, 5, 6, 7].includes(i) || (key && facts.get(key) !== 0) || numeric.some(n => n !== 0)) {
      reject(name + ' 空表与核定金额矛盾。');
    }
    empty = true;
  } else if (key) checkAmount(total[summary ? 3 : 4], facts.get(key), name);
  if (summary) checkAmount(total[1], total[3], name);
  return { empty, end };
};

const fillBudgetTables = ({ source, workbook, payload }) => {
  const facts = new Map(source.facts.map(f => [f.key, f.value_numeric]));
  return payload.tableSheets.map((target, index) => {
    const output = workbook.getWorksheet(target);
    if (!output) reject('模板缺少公开预算表：' + target);
    const widths = index === 0 && payload.caliber === 'department' ? [36, 24, 38, 24] : WIDTHS[index];
    const start = index === 8 ? 7 : index === 3 ? 8 : index === 0 ? (widths.length === 4 ? 8 : 10) : 9;
    resetBody(output, start, widths, payload, index);
    const result = renderRows({ source, index, output, widths, start, facts });
    output.pageSetup.printTitlesRow = '1:' + (start - 1);
    output.pageSetup.margins = { left: 0.45, right: 0.45, top: 0.45, bottom: 0.45, header: 0, footer: 0.23 };
    return result;
  });
};

module.exports = { fillBudgetTables };
