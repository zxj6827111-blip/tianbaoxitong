const XLSX = require('xlsx');
const { table, fail, sum, requireEqual: equal } = require('./budgetNumbers');

const fiscalKeys = ['general', 'gov_fund', 'capital'];
const sourceKinds = [/^(?:[一1][、.])?一般公共预算资金$/, /^(?:[二2][、.])?政府性基金(?:预算)?$/, /^(?:[三3][、.])?国有资本经营预算$/];
const rowOf = (t, pattern) => 'B' + t.row('A', pattern);
const sumCols = (t, cols, r, unit) => sum([...cols].map(c => t.fen(c + r, '', unit)));

const readSummary = (t, fact, caliber) => {
  t.headers({ A6: /^本年收入$/, C6: /^本年支出$/, B7: /^预算数$/, D7: /^预算数$/ });
  const revenue = rowOf(t, /^收入[总合]计$/);
  const expense = t.row('C', /^支出[总合]计$/);
  const total = t.fen(revenue, '收入总计');
  fact('budget_revenue_total', total, t.proof([revenue]));
  const parts = [
    ['fiscal', /^(一、)?财政拨款收入$/], ['business', /^(二、)?事业收入$/],
    ['operation', /^(三、)?事业单位经营收入$/], ['other', /^(四、)?其他收入$/]
  ].map(([key, pattern]) => {
    const addr = rowOf(t, pattern);
    const value = t.fen(addr, '收入分项');
    fact('budget_revenue_' + key, value, t.proof([addr]));
    return value;
  });
  equal(sum(parts), total, t.loc(revenue) + ' 与四类收入');
  const totalExp = t.fen('D' + expense, '右侧支出总计');
  equal(total, totalExp, t.loc('D' + expense) + ' 与收入总计');
  const rows = t.rows.filter(r => r > 7 && r < expense && t.text('C' + r));
  if (!rows.length && totalExp) fail('MISSING_VALUE', t.loc('C') + ' 缺少支出分类。');
  const right = rows.map(r => {
    const value = t.fen('D' + r);
    if (caliber === 'unit') equal(value, sumCols(t, 'EFG', r), t.loc('D' + r) + ' 与该行分项');
    return value;
  });
  equal(sum(right), totalExp, t.loc('D' + expense) + ' 与支出分类');
  fact('budget_expenditure_total', totalExp, t.proof(['D' + expense, ...rows.map(r => 'D' + r)]));
  if (caliber === 'unit') {
    t.headers({ E9: /^人员经费$/, F9: /^公用经费$/, G8: /^项目支出$/ });
    for (const col of 'EFG') equal(t.fen(col + expense), sum(rows.map(r => t.fen(col + r))), t.loc(col + expense) + ' 与明细');
  }
  const split = sourceKinds.map(p => {
    const address = rowOf(t, p);
    return { address, amount: t.fen(address) };
  });
  t.meta.status = 'verified';
  return { parts, split, total, expense };
};

const readFiscal = (t, summary, first, identity, fact) => {
  t.headers({ B7: /^预算数$/, D7: /^合计$/, E7: /^一般公共预算$/, F7: /^政府性基金预算$/, G7: /^国有资本经营预算$/ });
  const end = t.row('C', /^支出[总合]计$/);
  const rows = t.rows.filter(r => r > 7 && r < end && t.text('C' + r));
  if (!rows.length) fail('MISSING_VALUE', t.loc('E:G') + ' 缺少财政拨款分类金额。');
  for (const r of rows) equal(t.fen('D' + r), sumCols(t, 'EFG', r), t.loc('D' + r) + ' 与财政分类');
  const components = fiscalKeys.map((key, i) => {
    const col = 'EFG'[i];
    const addresses = rows.map(r => col + r);
    const value = sum(addresses.map(a => t.fen(a)));
    equal(t.fen(col + end), value, t.loc(col + end) + ' 与支出分类明细');
    const rev = rowOf(t, sourceKinds[i]);
    // A blank on the income side is only compatible with a proven zero
    // from both the primary split and this column of explicit expenditure.
    if (t.number(rev) !== null || value || summary.split[i].amount) {
      equal(t.fen(rev), value, t.loc(rev) + ' 与 ' + col + end);
    }
    const source = summary.split[i];
    if (source.amount !== value) {
      const message = first.loc(source.address) + ' ' + first.text('A' + source.address.slice(1))
        + ' 为 ' + source.amount / 100 + ' 元，与 ' + t.loc(rev) + ' 的 ' + value / 100
        + ' 元不一致，相差 ' + Math.abs(source.amount - value) / 100 + ' 元。请核对原表后重新导入。';
      identity.warnings.push({ code: 'SOURCE_CONFLICT', message, blocking: true,
        cells: [first.loc(source.address), t.loc(rev)], differenceYuan: (source.amount - value) / 100 });
    }
    fact('fiscal_grant_expenditure_' + key, value, t.proof([col + end, ...addresses, rev]));
    return value;
  });
  const total = sum(components);
  const income = rowOf(t, /^收入[总合]计$/);
  equal(t.fen(income), total, t.loc(income) + ' 与财政拨款支出');
  equal(t.fen('D' + end), total, t.loc('D' + end) + ' 与三类财政拨款');
  equal(total, summary.parts[0], '财政拨款与收支总表');
  fact('fiscal_grant_revenue_total', total, t.proof([income]));
  fact('fiscal_grant_expenditure_total', total, t.proof(['D' + end, 'E' + end, 'F' + end, 'G' + end]));
  t.meta.status = 'verified';
  return components;
};

// Verify every hierarchy independently. Never total a mixture of 类/款/项.
// The 3.17 export can contain 元 in all coded rows and 万元 *only* at the
// bottom. Accept that layout only if every node, both splits, and the other
// income/expenditure tables reconcile, then normalize the rendering copy.
const readHierarchy = (t, expected, opts = {}) => {
  const { economic, income, allowMixed } = opts;
  const columns = economic ? 'EF' : income ? 'FGHI' : 'FG';
  const totalCol = economic ? 'D' : 'E';
  const depth = economic ? 5 : 7;
  const title = economic ? 'C' : 'D';
  const bottom = t.row('A', /^合计$/);
  t.headers(economic
    ? { D7: /^合计$/, E7: /^人员经费$/, F7: /^公用经费$/ }
    : income ? { E7: /^合计$/, F7: /^财政拨款收入$/, G7: /^事业收入$/, H7: /^事业单位经营收入$/, I7: /^其他收入$/ }
      : { E7: /^合计$/, F7: /^基本支出$/, G7: /^项目支出$/ });
  const rows = t.rows.filter(r => r > 8 && r < bottom);
  const coded = new Map();
  for (const r of rows) {
    const main = t.text('A' + r);
    const sub = t.text('B' + r);
    const item = economic ? '' : t.text('C' + r);
    const name = t.text(title + r);
    if (!main && !sub && !item && !name) {
      for (const c of totalCol + columns) {
        const a = c + r;
        if (t.number(a) != null && t.number(a) !== 0 && !t.isFormula(a)) {
          fail('UNCLASSIFIED_AMOUNT', t.loc(a) + ' 有金额但没有科目，请重新核对原表。');
        }
        // Unlabelled source helper formulae (including SUM over all levels)
        // are not a report subtotal. They must never reach a published table.
        if (t.isFormula(a)) delete t.sheet[a];
      }
      continue;
    }
    if (!/^\d{3}$/.test(main) || (sub && !/^\d{1,2}$/.test(sub)) || (item && (!sub || !/^\d{1,2}$/.test(item))) || !name) {
      fail('INVALID_BUDGET_CODE', t.loc('A' + r) + ' 科目代码层级或名称不完整。');
    }
    const code = main + (sub ? sub.padStart(2, '0') : '') + (item ? item.padStart(2, '0') : '');
    if (coded.has(code)) fail('DUPLICATE_BUDGET_CODE', t.loc('A' + r) + ' 科目代码重复：' + code);
    coded.set(code, { code, name, r });
  }
  const leaves = [...coded.values()].filter(item => item.code.length === depth);
  if (!coded.size && expected === 0 && ['govFund', 'capital', 'generalPublic', 'basicDetail'].includes(t.meta.role)) {
    for (const col of totalCol + columns) {
      if (t.number(col + bottom) !== null) equal(t.fen(col + bottom), 0, t.loc(col + bottom) + ' 与财政拨款零值');
    }
    t.meta.status = 'empty';
    return { totals: [...columns].map(() => 0), coded, leaves, bottom, unit: t.meta.unit };
  }
  if (!leaves.length) fail('MISSING_VALUE', t.loc('A' + bottom) + ' 缺少可核对的末级科目。');
  const totals = [...columns].map(c => t.fen(c + bottom));
  equal(sum(totals), expected, t.loc(totalCol + bottom) + ' 与收支来源');
  equal(t.fen(totalCol + bottom), expected, t.loc(totalCol + bottom) + ' 与分项');
  let unit = t.meta.unit;
  if (allowMixed && unit === '万元' && expected !== 0) {
    const raw = sum(leaves.map(({ r }) => sum([...columns].map(c => t.number(c + r)))));
    if (Math.abs(raw * 100 - expected) < 0.01) unit = '元';
  }
  for (const node of coded.values()) {
    const { code, r } = node;
    if (code.length > 3 && !coded.has(code.slice(0, -2))) fail('MISSING_PARENT', t.loc('A' + r) + ' 缺少上级科目。');
    node.parts = [...columns].map(c => t.fen(c + r, '科目分项', unit));
    node.value = t.fen(totalCol + r, '科目合计', unit);
    equal(node.value, sum(node.parts), t.loc(totalCol + r) + ' 与该行分项');
  }
  const children = new Map();
  for (const node of coded.values()) {
    const parent = node.code.length === 3 ? '' : node.code.slice(0, -2);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(node);
  }
  const checkChildren = (key, values) => {
    const list = children.get(key);
    if (!list) fail('MISSING_VALUE', t.meta.name + ' 缺少 ' + key + ' 下级科目。');
    values.forEach((value, i) => equal(value, sum(list.map(child => child.parts[i])),
      t.loc(columns[i] + (key ? coded.get(key).r : bottom)) + ' 与下级科目'));
  };
  checkChildren('', totals);
  for (const node of coded.values()) if (node.code.length < depth) checkChildren(node.code, node.parts);
  if (unit !== t.meta.unit) {
    t.meta.sourceUnit = t.meta.unit;
    t.meta.detailUnit = unit;
    t.meta.unit = unit;
    t.meta.normalization = '明细为元，合计为万元；各层分项、收支逐项一致后，合计折算为元。';
    for (const [index, col] of [...(totalCol + columns)].entries()) {
      t.sheet[col + bottom].v = (index ? totals[index - 1] : expected) / 100;
      delete t.sheet[col + bottom].w;
    }
    t.sheet.G4 = { t: 's', v: '单位：元' };
    for (const r of t.rows) if (r > bottom && /^注:.*万元/.test(t.text('A' + r))) delete t.sheet['A' + r];
  }
  t.meta.status = 'verified';
  return { totals, leaves, coded, bottom, unit };
};
// A balanced grand total is not enough if amounts moved between categories.
const checkClasses = (summary, end, column, hierarchy) => {
  const classes = new Map();
  for (const node of hierarchy.coded.values()) {
    if (node.code.length !== 3) continue;
    if (classes.has(node.name)) fail('DUPLICATE_BUDGET_CODE', '类级科目名称重复：' + node.name);
    classes.set(node.name, node.value);
  }
  const seen = new Set();
  for (const r of summary.rows.filter(r => r > 7 && r < end && summary.text('C' + r))) {
    const name = summary.text('C' + r).replace(/^[一二三四五六七八九十\d]+[、.]/, '');
    if (seen.has(name)) fail('DUPLICATE_BUDGET_CODE', summary.loc('C' + r) + ' 类级科目名称重复。');
    seen.add(name);
    equal(summary.fen(column + r), classes.get(name) ?? 0, summary.loc(column + r) + ' 与分类表 ' + name);
  }
  for (const [name, value] of classes) {
    if (value && !seen.has(name)) fail('BUDGET_CODE_MISMATCH', summary.meta.name + ' 缺少 ' + name + ' 支出。');
  }
};

const readThreePublic = (t, year, fact) => {
  t.headers({ A7: /^合计$/, B7: /^因公出国\(境\)费$/, C7: /^公务接待费$/, D7: /^公务用车购置[及和]运行费$/, D8: /^小计$/, E8: /^购置费$/, F8: /^运行费$/ });
  const current = ['G', 'H'].filter(c => ['机关运行经费预算数', year + '年机关运行经费预算数'].includes(t.text(c + 6)));
  if (current.length !== 1) fail('MISSING_ANCHOR', t.loc('G6:H6') + ' 无法唯一确认当年机关运行经费。');
  const fields = ['total', 'outbound', 'reception', 'vehicle_total', 'vehicle_purchase', 'vehicle_operation'];
  const amounts = fields.map((key, i) => {
    const c = 'ABCDEF'[i];
    const value = t.fen(c + 9, '三公经费');
    if (t.number(c + 10) !== null) equal(value, t.fen(c + 10), t.loc(c + 9) + ' 与三公明细');
    fact('three_public_' + key, value, t.proof([c + 9]));
    return value;
  });
  equal(amounts[0], sum(amounts.slice(1, 4)), t.loc('A9') + ' 与三公经费分项');
  equal(amounts[3], amounts[4] + amounts[5], t.loc('D9') + ' 与车辆经费分项');
  // Unit exports place a historic year in G6 and the current year in H6.
  // G9 often *adds both years*; this is not a current-year observation.
  const col = current[0];
  const a = col + (t.number(col + 10) !== null ? 10 : 9);
  const operation = t.fen(a, '当年机关运行经费');
  if (a !== col + 9 && t.number(col + 9) !== null) equal(operation, t.fen(col + 9), t.loc(a) + ' 与当年机关运行经费');
  fact('operation_fund', operation, t.proof([a]));
  t.meta.status = amounts[0] || operation ? 'verified' : 'empty';
};

const readBudgetTables = (workbook, identity) => {
  const registry = new Map();
  const facts = [];
  const texts = [{ key: 'unit_full_name', value_text: identity.name }];
  const fact = (key, amount, proof) => {
    if (!Number.isSafeInteger(amount) || !proof.length) fail('MISSING_VALUE', key + ' 缺少可核对来源，不能导入。');
    facts.push({ key, value_numeric: amount / 100, evidence_cells: proof });
  };
  const get = i => table(workbook.Sheets[identity.sheetNames[i]], identity.sheets[i], registry);
  const first = get(0);
  const summary = readSummary(first, fact, identity.caliber);
  const fiscal = get(3);
  const sources = readFiscal(fiscal, summary, first, identity, fact);
  const revenue = readHierarchy(get(1), summary.total, { income: true });
  revenue.totals.forEach((v, i) => equal(v, summary.parts[i], '收入总表与财务收支总表分项'));
  const spend = get(2);
  const expense = readHierarchy(spend, summary.total, { allowMixed: identity.caliber === 'department' });
  for (const code of new Set([...revenue.coded.keys(), ...expense.coded.keys()])) {
    const left = revenue.coded.get(code);
    const right = expense.coded.get(code);
    if (!left || !right || left.name !== right.name) fail('BUDGET_CODE_MISMATCH', '收支两表科目 ' + code + ' 名称或行缺失，请核对。');
    equal(left.value, right.value, '收支两表科目 ' + code);
  }
  ['basic', 'project'].forEach((key, i) => {
    const col = 'FG'[i];
    const proof = [
      ...spend.proof([col + expense.bottom], spend.meta.sourceUnit || spend.meta.unit),
      ...spend.proof(expense.leaves.map(x => col + x.r), expense.unit)
    ];
    fact('budget_expenditure_' + key, expense.totals[i], proof);
  });
  if (identity.caliber === 'unit') {
    equal(sumCols(first, 'EF', summary.expense), expense.totals[0], '基本支出与人员、公用经费');
    equal(first.fen('G' + summary.expense), expense.totals[1], '项目支出与支出预算总表');
  }
  const tables = [get(4), get(5), get(6)];
  const funded = tables.map((t, i) => readHierarchy(t, sources[i]));
  checkClasses(first, summary.expense, 'D', expense);
  const end = fiscal.row('C', /^支出[总合]计$/);
  funded.forEach((h, i) => checkClasses(fiscal, end, 'EFG'[i], h));
  const economic = get(7);
  const basic = readHierarchy(economic, funded[0].totals[0], { economic: true });
  // The two expenditure facts below describe the general public budget's
  // economic split only. Never infer the split of a separately funded basic cost.
  if (basic.coded.size && funded[1].totals[0] === 0 && funded[2].totals[0] === 0) {
    fact('fiscal_grant_expenditure_personnel', basic.totals[0], economic.proof(['E' + basic.bottom]));
    fact('fiscal_grant_expenditure_public', basic.totals[1], economic.proof(['F' + basic.bottom]));
  }
  const projectProof = funded.flatMap((v, i) => v.coded.size ? tables[i].proof(['G' + v.bottom]) : []);
  if (projectProof.length) fact('fiscal_grant_expenditure_project', sum(funded.map(t => t.totals[1])), projectProof);
  const names = new Map();
  const items = new Map();
  funded.forEach(({ coded }, i) => {
    for (const { code, name, value, r } of coded.values()) {
      if (names.has(code) && names.get(code) !== name) fail('BUDGET_CODE_MISMATCH', '同一科目代码 ' + code + ' 对应多个名称。');
      names.set(code, name);
      if (code.length !== 7) continue;
      if (!items.has(code)) items.set(code, { amount: 0, proof: [] });
      const item = items.get(code);
      item.amount += value;
      item.proof.push(...tables[i].proof(['E' + r, 'F' + r, 'G' + r]));
    }
  });
  for (const [code, name] of names) {
    const key = code.length === 3 ? 'class_' : code.length === 5 ? 'type_' : 'line_item_';
    texts.push({ key: 'name_' + key + code, value_text: name });
    if (code.length === 7) {
      const { amount, proof } = items.get(code);
      fact('amount_line_item_' + code, amount, proof);
      texts.push({ key: 'code_line_item_' + code, value_text: code });
    }
  }
  for (const code of items.keys()) {
    if (!revenue.coded.has(code)) fail('BUDGET_CODE_MISMATCH', '财政拨款科目 ' + code + ' 在收入总表中不存在。');
  }
  for (const { code, parts } of revenue.leaves) {
    equal(parts[0], items.get(code)?.amount ?? 0, '科目 ' + code + ' 的财政拨款与三类支出');
  }
  readThreePublic(get(8), identity.year, fact);
  identity.units = identity.sheets.map(t => t.unit);
  ['main_functions', 'organizational_structure', 'glossary'].forEach((key, i) => {
    const prefix = (identity.caliber === 'unit' ? '2.' : '3.') + (11 + i);
    const source = workbook.Sheets[workbook.SheetNames.find(n => n.startsWith(prefix))];
    if (!source) return;
    const lines = XLSX.utils.sheet_to_json(source, { header: 1, blankrows: true }).slice(1)
      .map(row => row.map(c => String(c ?? '').trim()).filter(Boolean).join(' ')).filter(Boolean);
    if (lines.length) texts.push({ key, value_text: lines.join('\n') });
  });
  return { parsedCells: [...registry.values()], facts, texts };
};

module.exports = { readBudgetTables };
