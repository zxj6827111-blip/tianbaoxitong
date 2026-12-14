// Putuo budget disclosure contract (unit / department). Monetary inputs are yuan,
// not the rounded ten-thousands printed in the report. Missing never means zero.
const VEHICLES = {
  minister: '部级领导干部', leader: '主要领导干部', secret: '机要通信', emergency: '应急保障',
  enforcement: '执法执勤', technical: '特种专业技术', retired: '离退休干部', other: '其他'
};
const PROJECT = {
  project_title: '项目名称', project_overview: '项目概述', project_basis: '立项依据',
  project_subject: '实施主体', project_plan: '实施方案', project_cycle: '实施周期',
  project_budget_arrangement: '年度资金用途（财政资金金额由系统列出）', project_performance_goal: '项目绩效目标'
};
const OPTIONAL = { required: false };
const vehicleGroups = ['asset', 'planned'];
const pieces = ['goods', 'construction', 'services'].map(k => 'procurement_' + k);
const parts = prefix => Object.keys(VEHICLES).map(k => prefix + '_vehicle_' + k);
const role = draft => draft.caliber === 'department' ? '部门' : '单位';
const prefixFor = draft => (draft.year - 1) + '年' + role(draft) + '预算｜' + draft.unit_name + '｜';
const fen = value => Math.round(value * 100);
const equal = (a, b) => Number.isFinite(a) && Number.isFinite(b) && fen(a) === fen(b);
const priorCitation = row => row.year + '年预算 ' + row.file_name + ' SHA256=' + row.file_hash;

function getFields(draft, facts, prior) {
  const dept = draft.caliber === 'department';
  const fields = [];
  const field = (group, key, label, type = 'text', options = {}) =>
    fields.push({ group, key, label, type, required: true, ...options });
  const money = (group, key, label, options) => field(group, key, label + '（元）', 'money', options);
  const source = (group, key = group, label = '补录依据（仅留档）') => field(group, key + '_source', label, 'text',
    { placeholder: '请写明材料名和表号、页码或台账明细位置；不得以此代替补录数值。' });
  const when = key => ({ required: false, required_when_positive: key });
  field('prior', 'prior_source', '上年同主体同口径预算出处（人工申报，或带入已核验原件）', 'text', {
    source_prefix: prefixFor(draft), placeholder: prefixFor(draft) + '文件名及表号或页码'
  });
  for (const [key, label] of Object.entries(prior)) money('prior', 'prev_' + key, (draft.year - 1) + '年' + label);

  field('basic', 'main_functions', '主要职能');
  field('basic', 'organizational_structure', '机构设置');
  field('basic', 'glossary', '名词解释');
  field('basic', 'budget_change_reason', '财政拨款收支增减或持平原因');
  for (const key of Object.keys(prior).filter(k => k.startsWith('three_public_') && k !== 'three_public_total')) {
    field('basic', key + '_reason', prior[key] + '原因（增减时必填）', 'text', { required: false, required_when_changed: key });
  }
  field('basic', 'three_public_explanation', '“三公”经费使用安排补充说明', 'text', OPTIONAL);
  field('basic', 'operation_explanation', '机关运行经费安排或变化原因', 'text', OPTIONAL);
  if (dept && facts.operation_fund !== 0) {
    field('basic', 'operation_agency_count', '安排机关运行经费的机关（家）', 'count');
    field('basic', 'operation_public_count', '安排机关运行经费的参公事业单位（家）', 'count');
    source('basic', 'operation', '机关及参公单位数量依据（仅留档）');
  }

  money('procurement', 'procurement_total', '政府采购预算总额');
  ['货物', '工程', '服务'].forEach((name, i) =>
    money('procurement', pieces[i], name + '采购', when('procurement_total')));
  if (dept) {
    money('procurement', 'procurement_sme', '面向中小企业预留', when('procurement_total'));
    money('procurement', 'procurement_micro', '其中：小型和微型企业预留', when('procurement_total'));
  }
  source('procurement');
  field('procurement', 'procurement_notes', '采购补充说明（不重复金额）', 'text', OPTIONAL);

  if (dept) field('performance', 'performance_unit_count', '开展绩效目标编报的预算单位（个）', 'count');
  field('performance', 'performance_project_count', '编报绩效目标的项目（个）', 'count');
  money('performance', 'performance_amount', '编报项目涉及预算资金');
  source('performance');
  field('performance', 'performance_notes', '绩效管理补充说明（有项目支出但未编报时必填）', 'text', OPTIONAL);

  for (const prefix of vehicleGroups) {
    const label = prefix === 'asset' ? '截至' + (draft.year - 1) + '年8月31日存量' : draft.year + '年安排购置';
    const total = prefix + '_vehicle_total';
    field('assets', total, label + '车辆合计（辆）', 'count');
    for (const [suffix, name] of Object.entries(VEHICLES)) {
      field('assets', prefix + '_vehicle_' + suffix, label + name + '用车（辆）', 'count', when(total));
    }
    field('assets', prefix + '_equipment_count', label + '单价100万元及以上非车辆设备（台/套）', 'count');
  }
  source('assets');
  field('assets', 'state_owned_assets', '国有资产补充说明（不重复数量）', 'text', OPTIONAL);
  if (dept && facts.budget_expenditure_project !== 0) {
    for (const [key, label] of Object.entries(PROJECT)) field('project', key, label);
    money('project', 'project_amount', '所公开项目年度财政资金预算');
    source('project');
  }
  return fields;
}

// Reject missing explanations, not legitimate explicit no-activity statements.
const textValid = v => typeof v === 'string' && /\p{L}/u.test(v)
  && !/^(?:主要原因|原因|说明|主要用于|用途|安排|依据)?(?:为|是|:)?(?:[零〇\d.]+|无|不详|暂无|待定|未填|待填|无数据|未提供|未知|N\/?A|null|none|x)?[。！.]*$/i.test(normalize(v).replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, ''))
  && !/(?:[xXＸｘ]{2}|…{2}|\.{3}|待填写|待补充|待核实|待补录|暂无可比数据|TBD|TODO|#REF!|#VALUE!)/i.test(v);
const hasAmount = v => /(?:\d|[零〇一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟])(?:余|多)?(?:万|亿|千|百)?元|[¥￥]\d|(?:预算|支出|金额|总额|经费|收入)(?:总计|合计|数为|安排|共计|为|是|数|共|约|[:：])*\d/.test(v);
// A count of neighbourhoods, reforms, service users etc. is not a count
// of reported projects, budget entities, vehicles or equipment.
const hasDisclosureCount = v =>
  /[0-9零〇一二两三四五六七八九十百千万亿](?:余|多)?(?:辆|(?:台|套)(?=[(,。;]|设备|器械|仪器|$))/.test(v)
  || /(?:设备|仪器)[^,。;]{0,12}[0-9零〇一二两三四五六七八九十百千万亿](?:台|套)/.test(v)
  || /[0-9零〇一二两三四五六七八九十百千万亿](?:余|多)?(?:个|家|项)(?:预算单位|机关|参公|绩效项目|项目|绩效目标)/.test(v)
  || /(?:绩效项目|项目|编报|纳入|预算单位|参公事业单位|机关|车辆|用车|设备)(?:一共|总计|合计|共计|数量|总数|数|为|达|共|有|计|:)*[0-9零〇一二两三四五六七八九十百千万亿]+(?:个|项|家)/.test(v)
  || /(?:车辆|设备|项目数|单位数|车辆数|编报项目|纳入绩效)(?:数量|合计|总计|为|达|共|有|计|:)*\d/.test(v);
const normalize = v => v.normalize('NFKC').replace(/\s/g, '');
const sourceValid = s => textValid(s) && s.trim().length >= 4 && !/文件名及表号或页码|请写明材料名/.test(s)
  && /表|账|册|单|页|清册|底稿|明细|记录|凭证|批复|通知|档案|附件|登记|清查|文件|[.](?:xls[x]?|pdf|docx?)\b/i.test(s);
const vehicleReason = new Set(['three_public_vehicle_total_reason', 'three_public_vehicle_purchase_reason']);

// Inspect, but never rewrite, the original reason. Only one explicitly
// anchored reference is exempt, not all quantities in the sentence.
function countText(key, text, draft, facts, planned) {
  if (!vehicleReason.has(key) || !(facts.three_public_vehicle_purchase > 0) || !(planned > 0)) return text;
  const phrase = /^(?:主要原因是|因)?(?:(\d{4})年度?|本年度?|今年)?(?:新增|安排购置|计划购置|新购|购置)([1-9]\d{0,8})辆公务用车(?:购置)?(?=$|[,。;:])/;
  return text.replace(phrase, (whole, year, count) =>
    (!year || Number(year) === draft.year) && Number(count) === planned ? '' : whole);
}

function quantitativeText(key, v, draft, facts, planned) {
  const compact = normalize(v);
  if (['main_functions', 'organizational_structure', 'glossary', 'project_basis'].includes(key)) {
    // Definitions may legitimately cite, for example, an asset price threshold.
    // They cannot be used as a second place to declare this year's figures.
    return compact.split(/[。;!?]/).some(sentence => hasAmount(sentence)
      && /预算|收入|支出|拨款|经费|采购|资金/.test(sentence)
      && (/本部门|本单位|我单位|我部门|本年度?|今年/.test(sentence) || sentence.includes(draft.year + '年')
        || sentence.includes(normalize(draft.unit_name))
        || /(?:收入|支出|预算|经费|拨款|资金)(?:合计|总计|为|达|金额|数为|:)+\d/.test(sentence)));
  }
  if (hasAmount(compact)) return true;
  return hasDisclosureCount(countText(key, compact, draft, facts, planned));
}

// Only an unqualified declaration about the reporting entity contradicts
// its aggregate. A subsidiary or a different year can legitimately have zero.
function deniesOperation(v, draft) {
  const prefixes = ['本' + role(draft), '我' + role(draft), normalize(draft.unit_name)];
  const when = /^(?:本年度?|今年)/;
  return normalize(v).split(/[。;!?]/).some(sentence => {
    let clause = sentence;
    for (let i = 0; i < 2; i++) {
      const prefix = prefixes.find(s => clause.startsWith(s));
      if (prefix) clause = clause.slice(prefix.length);
      else if (clause.startsWith(draft.year + '年')) clause = clause.slice(5).replace(/^度/, '');
      else clause = clause.replace(when, '');
      clause = clause.replace(/^[:,]/, '');
    }
    return /^(?:(?:未安排|未编列|没有安排|没有|无)(?:财政拨款的?)?机关运行经费(?:预算)?|机关运行经费(?:预算)?(?:未安排|未编列|为零))(?=$|,)/.test(clause);
  });
}

function manualPriorValid(draft, citation) {
  const [dateScope, name, location, ...extra] = normalize(citation).split('|');
  const expected = (draft.year - 1) + '年' + role(draft) + '预算';
  const otherScope = draft.caliber === 'unit' ? /部门(?:汇总|预算)|主管部门预算/ : /单位预算|本部|本级/;
  // Match names directly attached to a budget title (including short forms),
  // not authorities issuing approval letters or references to their notices.
  const owners = /(?:^|[《(,;:])(?:详见|取自|依据|见)?([\p{Script=Han}]{1,60}?(?:局|中心|办事处|学校|委员会|服务站|福利院|执法队|办公室)(?:\(本[部级]\))?)(?=(?:20\d{2}年度?)?(?:部门|单位|汇总)?(?:财政拨款|收入|支出|收支|年度)?预算(?:表|总表|报告|公开|[.》]|$))/gu;
  const subjects = [normalize(draft.unit_name), normalize(draft.source_identity.name)];
  for (const [, owner] of (location || '').matchAll(owners)) {
    if (!subjects.some(subject => subject === owner || (owner.length >= 3 && subject.endsWith(owner)))) return false;
  }
  return dateScope === expected && name === normalize(draft.unit_name) && !extra.length && !!location
    && sourceValid(location) && !/决算|执行数|执行情况|调整预算/.test(location) && !otherScope.test(location)
    && ![...location.matchAll(/(20\d{2})年/g)].some(m => Number(m[1]) !== draft.year - 1);
}

function checkFields(draft, fields, facts, manual, items, add) {
  const n = k => manual[k]?.value_numeric;
  const problem = (rule, message, ...keys) => add(rule, message, { manual_keys: keys });
  const active = new Set(fields.map(f => f.key));
  // checkInputs validates the static whitelist; re-check applicability against
  // the original figures here rather than silently dropping stale disclosures.
  for (const key of Object.keys(manual)) {
    if (/^(?:project_|operation_(?:agency_count|public_count|source)|procurement_(?:sme|micro)$|performance_unit_count$)/.test(key)
      && !active.has(key) && (n(key) != null || manual[key]?.value_text?.trim())) {
      problem('NOT_APPLICABLE', '当前预算口径不适用该补录，请核对：' + key, key);
    }
  }
  for (const f of fields) {
    const v = f.type === 'text' ? manual[f.key]?.value_text?.trim() : n(f.key);
    const changed = f.required_when_changed;
    const required = f.required || (f.required_when_positive && n(f.required_when_positive) > 0)
      || (changed && Number.isFinite(n('prev_' + changed)) && !equal(facts[changed], n('prev_' + changed)))
      || (f.key === 'performance_notes' && n('performance_project_count') === 0 && facts.budget_expenditure_project > 0);
    if (!required && (v == null || v === '')) continue;
    const valid = f.type === 'text' ? textValid(v) :
      Number.isFinite(v) && v >= 0 && (f.type === 'count' ? Number.isSafeInteger(v) : Number.isSafeInteger(fen(v)));
    if (!valid) {
      add('BUDGET.RZ004', '请补录或核实：' + f.label,
        { missing_keys: [{ key: f.key }], manual_keys: [f.key] });
      continue;
    }
    if (f.type !== 'text') continue;
    if (f.key === 'prior_source') {
      if (!/SHA256=/i.test(v) && !manualPriorValid(draft, v)) {
        problem('PRIOR_SOURCE', '请按“' + f.placeholder + '”填上年同主体同口径的预算出处，不能以决算或执行数替代。', f.key);
      }
    } else if (f.key.endsWith('_source')) {
      if (!sourceValid(v)) problem('DISCLOSURE_SOURCE', f.label + '：请注明实际材料名及表号、页码或台账位置。', f.key);
    } else if (f.key === 'operation_explanation' && facts.operation_fund > 0 && deniesOperation(v, draft)) {
      problem('OPERATION_CONFLICT', '原表中本年机关运行经费大于零，不能说明本主体未安排该项经费。', f.key);
    } else if (quantitativeText(f.key, v, draft, facts, n('planned_vehicle_total'))) {
      problem('STRUCTURED_VALUES_ONLY', f.label + '：金额及披露数量请在对应数值栏填写，说明只写原因或用途。', f.key);
    }
  }
  for (const item of items) {
    const text = item.reason_text.trim().replace(/^主要用于[:：]?\s*/, '');
    if (!textValid(text) || hasAmount(normalize(text))) {
      add('REASON_REQUIRED_MISSING', '请填写“' + item.item_label + '”的实际用途，不重复预算金额。', { item_key: item.item_key });
    }
  }

  const checkSplit = (key, keys, label, isMoney) => {
    // With an explicit zero total, empty detail fields stay absent, not stored as zeros.
    if (!Number.isFinite(n(key))) return;
    const present = keys.filter(k => Number.isFinite(n(k)));
    const units = k => isMoney ? fen(n(k)) : n(k);
    const sum = present.reduce((s, k) => s + units(k), 0);
    if (sum > units(key) || (present.length === keys.length && sum !== units(key))) {
      problem('DISCLOSURE_UNBALANCED', label + '合计与分项之和不符，请核对。', key, ...keys);
    }
  };
  checkSplit('procurement_total', pieces, '政府采购预算', true);
  checkSplit('asset_vehicle_total', parts('asset'), '现有车辆', false);
  checkSplit('planned_vehicle_total', parts('planned'), '计划购置车辆', false);
  const cap = (key, max, label, otherKey) => {
    if (Number.isFinite(n(key)) && Number.isFinite(max) && fen(n(key)) > fen(max)) {
      problem('DISCLOSURE_LIMIT', label + '。', key, ...(otherKey ? [otherKey] : []));
    }
  };
  cap('procurement_total', facts.budget_expenditure_total, '政府采购预算不能超过本年支出预算');
  if (draft.caliber === 'department') {
    cap('procurement_sme', n('procurement_total'), '预留中小企业金额不能超过采购总额', 'procurement_total');
    cap('procurement_micro', n('procurement_sme'), '预留小微企业金额不能超过中小企业金额', 'procurement_sme');
    if (n('procurement_sme') == null) cap('procurement_micro', n('procurement_total'), '预留小微企业金额不能超过采购总额', 'procurement_total');
    if (facts.operation_fund > 0 && n('operation_agency_count') + n('operation_public_count') === 0) {
      problem('OPERATION_SCOPE', '有机关运行经费时，机关和参公事业单位数量不能同时为零。', 'operation_agency_count', 'operation_public_count');
    }
    if (facts.budget_expenditure_project > 0) {
      const fiscal = facts.fiscal_grant_expenditure_project;
      cap('project_amount', Math.min(facts.budget_expenditure_project, fiscal ?? facts.budget_expenditure_project),
        '公开项目财政资金不能超过本年项目支出及其中财政拨款项目支出');
    }
  }
  if (facts.three_public_vehicle_purchase > 0 && n('planned_vehicle_total') === 0) {
    problem('VEHICLE_PURCHASE', '原表有公务用车购置费，但安排购置车辆为零，请核对。', 'planned_vehicle_total');
  }
  cap('performance_amount', facts.budget_expenditure_project, '绩效目标涉及金额不能超过项目支出');
  const count = n('performance_project_count');
  const money = n('performance_amount');
  if (Number.isFinite(count) && Number.isFinite(money) && (count > 0) !== (money > 0)) {
    problem('PERFORMANCE_SCOPE', '编报项目数和涉及资金需同时为零或同时为正。', 'performance_project_count', 'performance_amount');
  }
  if (draft.caliber === 'department' && Number.isFinite(count) && Number.isFinite(n('performance_unit_count'))
      && (count > 0) !== (n('performance_unit_count') > 0)) {
    problem('PERFORMANCE_UNITS', '请核对编报单位数与编报项目数，不能仅有一项为零。', 'performance_unit_count', 'performance_project_count');
  }
}

// The official examples display ten-thousands to two decimals. Round once
// after the comparison on source cents, never subtract two rounded displays.
// Keep a small nonzero value in yuan rather than calling it 0.00 万元.
function amount(yuan) {
  const cents = fen(yuan);
  if (cents && Math.abs(cents) < 5000) return (cents / 100).toFixed(2) + '元';
  const hundredYuan = Math.round(Math.abs(cents) / 10000);
  return (cents < 0 ? '-' : '') + Math.floor(hundredYuan / 100).toLocaleString('zh-CN')
    + '.' + String(hundredYuan % 100).padStart(2, '0') + '万元';
}

function buildNotes(draft, facts, manual, prior) {
  const year = draft.year;
  const dept = draft.caliber === 'department';
  const subject = '本' + role(draft);
  const value = key => manual[key]?.value_text?.trim() || '';
  const n = key => manual[key].value_numeric;
  const money = key => amount(n(key));
  const prose = key => value(key) ? value(key).replace(/[。；;]+$/g, '') + '。' : '';
  const compare = (key, label = prior[key] + '预算') => {
    const diff = fen(facts[key]) - fen(n('prev_' + key));
    const change = !diff ? '持平' : (diff > 0 ? '增加' : '减少') + amount(Math.abs(diff) / 100);
    return label + amount(facts[key]) + '，比' + (year - 1) + '年预算' + change;
  };
  const summary = [
    year + '年，' + draft.unit_name + '收入预算' + amount(facts.budget_revenue_total) + '，其中：' +
      compare('budget_revenue_fiscal', '财政拨款收入') + '；事业收入' + amount(facts.budget_revenue_business) +
      '；事业单位经营收入' + amount(facts.budget_revenue_operation) + '；其他收入' + amount(facts.budget_revenue_other) + '。',
    '支出预算' + amount(facts.budget_expenditure_total) + '，其中：' + compare('fiscal_grant_expenditure_total') + '。',
    '财政拨款支出预算中，' + ['fiscal_grant_expenditure_general','fiscal_grant_expenditure_gov_fund','fiscal_grant_expenditure_capital']
      .map(k => compare(k)).join('；') + '。'
  ];
  const expense = suffix => {
    const key = 'three_public_' + suffix;
    const reason = prose(key + '_reason');
    return compare(key, prior[key]) + (reason ? '，主要原因是' + reason : '。');
  };
  const stock = prefix => {
    const total = n(prefix + '_vehicle_total');
    // Render only after validation: eight nonnegative categories summing
    // to an explicitly confirmed zero are all zero. Never persist the inference.
    const split = '，其中：' + Object.entries(VEHICLES)
      .map(([key, label]) => label + '用车' + (total === 0 ? 0 : n(prefix + '_vehicle_' + key)) + '辆').join('、');
    const existing = prefix === 'asset';
    const at = existing ? '截至' + (year - 1) + '年8月31日，' + draft.unit_name + (dept ? '（部门）' : '') + '共有' : year + '年' + role(draft) + '预算安排购置';
    return at + '车辆' + total + '辆' + split + '；' + (existing ? '' : role(draft) + '预算安排购置')
      + '单价100万元（含）以上设备（不含车辆）' + n(prefix + '_equipment_count') + '台（套）。';
  };
  const other = [
    '一、' + year + '年“三公”经费预算情况说明',
    compare('three_public_total', year + '年“三公”经费预算数为') + '。其中：',
    '（一）' + expense('outbound'),
    '（二）' + expense('vehicle_total') + '其中：' + expense('vehicle_purchase') + expense('vehicle_operation'),
    '（三）' + expense('reception'),
    prose('three_public_explanation'),
    '二、机关运行经费预算',
    facts.operation_fund === 0 ? subject + '无机关运行经费。' :
      year + '年' + draft.unit_name + (dept ? '（部门）下属' + n('operation_agency_count') + '家机关和'
        + n('operation_public_count') + '家参公事业单位' : '') + '财政拨款的机关运行经费预算为' + amount(facts.operation_fund) + '。',
    prose('operation_explanation'),
    '三、政府采购预算情况',
    n('procurement_total') === 0 ? draft.unit_name + year + '年未安排政府采购预算。' :
      year + '年' + subject + '政府采购预算' + money('procurement_total') + '，其中：政府采购货物预算' + money('procurement_goods')
        + '、政府采购工程预算' + money('procurement_construction') + '、政府采购服务预算' + money('procurement_services') + '。',
    dept && n('procurement_total') > 0 ? year + '年本部门面向中小企业预留政府采购项目预算金额' + money('procurement_sme')
      + '，其中，预留给小型和微型企业的政府采购项目预算为' + money('procurement_micro') + '。' : '',
    prose('procurement_notes'),
    '四、绩效目标设置情况',
    (dept ? (n('performance_unit_count') > 0 ? '本部门' + n('performance_unit_count') + '个预算单位开展了' + year + '年项目预算绩效目标编报工作，'
      : year + '年度，本部门开展项目预算绩效目标编报工作的预算单位为0个，') : year + '年度，本单位')
      + '编报绩效目标的项目共' + n('performance_project_count') + '个，涉及项目预算资金' + money('performance_amount') + '。',
    prose('performance_notes'),
    '五、国有资产占有使用情况',
    stock('asset'), stock('planned'), prose('state_owned_assets')
  ];
  manual.budget_explanation = { value_text: summary.join('\n') };
  manual.other_notes = { value_text: other.filter(Boolean).join('\n') };
  if (dept) {
    if (facts.budget_expenditure_project === 0) {
      manual.project_title = { value_text: '本年度未安排项目支出' };
      manual.project_not_applicable = { value_text: '本年度未安排项目支出。' };
    } else {
      manual.project_budget_arrangement = { value_text: year + '年该项目财政资金预算安排' +
        money('project_amount') + '。' + prose('project_budget_arrangement') };
    }
  }
}

module.exports = { getFields, checkFields, priorCitation, buildNotes, equal, fen };
