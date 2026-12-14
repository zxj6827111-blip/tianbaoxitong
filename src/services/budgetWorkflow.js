// Single financial contract for verified Excel drafts. Archive/PDF snapshots,
// draft suggestions and prior FINALs are intentionally not input data here.
const fs = require('node:fs/promises');
const db = require('../db');
const { AppError } = require('../errors');
const { getUploadFilePath } = require('./uploadStorage');
const { parseBudgetWorkbook } = require('./excelParser');
const { BUDGET_MAPPING, BUDGET_MAPPING_DEPARTMENT } = require('./budgetMapping');

const { getFields, checkFields, buildNotes, priorCitation, equal, fen } = require('./budgetDisclosure');

const fail = (message, code = 'BUDGET_SOURCE_INVALID') => {
  throw new AppError({ statusCode: 409, code, message });
};
const PRIOR = {
  budget_revenue_fiscal: '财政拨款收入', fiscal_grant_expenditure_total: '财政拨款支出',
  fiscal_grant_expenditure_general: '一般公共预算拨款支出',
  fiscal_grant_expenditure_gov_fund: '政府性基金预算拨款支出',
  fiscal_grant_expenditure_capital: '国有资本经营预算拨款支出',
  three_public_total: '“三公”经费合计', three_public_outbound: '因公出国（境）费',
  three_public_vehicle_total: '公务用车购置及运行费', three_public_vehicle_purchase: '公务用车购置费',
  three_public_vehicle_operation: '公务用车运行费', three_public_reception: '公务接待费', operation_fund: '机关运行经费'
};
const CURRENT = {
  budget_revenue_total: '收入预算', budget_expenditure_total: '支出预算',
  budget_revenue_business: '事业收入', budget_revenue_operation: '事业单位经营收入', budget_revenue_other: '其他收入',
  fiscal_grant_revenue_total: '财政拨款收入合计', budget_expenditure_basic: '基本支出',
  budget_expenditure_project: '项目支出', ...PRIOR
};
function checkInputs(draft, inputs) {
  const fields = new Map(getFields(draft, {}, PRIOR).map(f => [f.key, f]));
  const seen = new Set();
  for (const input of inputs) {
    const field = fields.get(input?.key);
    if (!field) fail('只允许修改本口径的补录字段，原件名称和金额不可改写。', 'INVALID_INPUT_KEY');
    if (seen.has(field.key)) fail('补录字段重复：' + field.label, 'DUPLICATE_INPUT');
    seen.add(field.key);
    if (field.type !== 'text') {
      const v = input.value_numeric;
      const integer = field.type === 'count';
      const format = integer ? /^\d{1,9}(\.0{1,2})?$/ : /^\d{1,13}(\.\d{1,2})?$/;
      if ((input.value_text != null && input.value_text !== '') ||
          (v != null && v !== '' && (!['number','string'].includes(typeof v) || !format.test(String(v))))) {
        fail(field.label + (integer ? '须为非负整数。' : '须为非负元金额，最多两位小数。'), integer ? 'INVALID_COUNT' : 'INVALID_AMOUNT');
      }
    } else if ((input.value_text != null && typeof input.value_text !== 'string') || input.value_numeric != null) {
      fail(field.label + '须填文字。', 'INVALID_TEXT');
    }
  }
}

const getPriorSources = async (draft, client = db) => {
  const { rows } = await client.query(`SELECT j.id, j.file_name, j.file_hash, j.year, jsonb_object_agg(f.key, f.value_numeric) AS amounts
    FROM upload_job j JOIN facts_budget f ON f.upload_id=j.id
    WHERE j.source_identity IS NOT NULL AND j.stage='BUDGET' AND j.status='PARSED'
      AND j.year=$1 AND j.caliber=$2 AND j.unit_id IS NOT DISTINCT FROM $3 AND j.budget_department_id IS NOT DISTINCT FROM $4
      AND jsonb_array_length(COALESCE(j.source_identity->'warnings','[]'::jsonb))=0
      AND j.source_identity->>'name'=$5 AND f.key=ANY($6)
    GROUP BY j.id ORDER BY j.id`,
  [draft.year - 1, draft.caliber, draft.unit_id, draft.budget_department_id, draft.source_identity.name, Object.keys(PRIOR)]);
  return rows.filter(r => Object.keys(PRIOR).every(key => Number.isFinite(r.amounts[key])));
};

function budgetIssues(draft, fields, facts, manual, items) {
  const issues = [];
  const add = (rule_id, message, evidence = {}) => issues.push({ rule_id, level: 'FATAL', message, evidence, tolerance: 0 });
  for (const w of draft.source_identity.warnings || []) add(w.code || 'SOURCE_CONFLICT', w.message, w);
  if (draft.source_identity.sheets.length !== 9 || draft.source_identity.sheets.some(s => !['verified', 'empty'].includes(s.status))) {
    add('BUDGET_TABLES', '九张预算主表尚未完成金额核验，请核对源表后重新导入。');
  }
  checkFields(draft, fields, facts, manual, items, add);
  for (const [key, label] of Object.entries(CURRENT)) {
    if (!Number.isFinite(facts[key])) add('BUDGET_MISSING_AMOUNT', '缺少原表数值：' + label, { key });
  }
  const check = (values, prefix, total, parts) => {
    if (![total, ...parts].every(k => Number.isFinite(values[k]))) return;
    const sum = parts.reduce((v, k) => v + fen(values[k]), 0) / 100;
    if (!equal(values[total], sum)) add('BUDGET_UNBALANCED',
      prefix + CURRENT[total] + '与' + parts.map(k => CURRENT[k]).join('、') + '不符，差额' +
      (values[total] - sum).toFixed(2) + '元。', { keys: [total, ...parts],
        ...(prefix === '上年' ? { manual_keys: [total, ...parts].map(k => 'prev_' + k) } : {}) });
  };
  check(facts, '本年', 'budget_revenue_total', ['budget_expenditure_total']);
  check(facts, '本年', 'budget_revenue_total', ['budget_revenue_fiscal','budget_revenue_business','budget_revenue_operation','budget_revenue_other']);
  check(facts, '本年', 'fiscal_grant_revenue_total', ['fiscal_grant_expenditure_total']);
  check(facts, '本年', 'budget_expenditure_total', ['budget_expenditure_basic','budget_expenditure_project']);
  const previous = Object.fromEntries(Object.keys(PRIOR).map(k => [k, manual['prev_' + k]?.value_numeric]));
  for (const [values, prefix] of [[facts, '本年'], [previous, '上年']]) {
    check(values, prefix, 'budget_revenue_fiscal', ['fiscal_grant_expenditure_total']);
    check(values, prefix, 'fiscal_grant_expenditure_total', ['fiscal_grant_expenditure_general','fiscal_grant_expenditure_gov_fund','fiscal_grant_expenditure_capital']);
    check(values, prefix, 'three_public_total', ['three_public_outbound','three_public_vehicle_total','three_public_reception']);
    check(values, prefix, 'three_public_vehicle_total', ['three_public_vehicle_purchase','three_public_vehicle_operation']);
  }
  return issues;
}

async function loadBudgetDraft(draft, client = db) {
  const { rows: factRows } = await client.query('SELECT key,value_numeric FROM facts_budget WHERE upload_id=$1 ORDER BY key', [draft.upload_id]);
  const facts = Object.fromEntries(factRows.map(r => [r.key, Number(r.value_numeric)]));
  const { rows: inputs } = await client.query('SELECT key,value_text,value_numeric FROM manual_inputs WHERE draft_id=$1 ORDER BY key', [draft.id]);
  const manual = Object.fromEntries(inputs.map(r => [r.key, {
    value_text: r.value_text, value_numeric: r.value_numeric == null ? null : Number(r.value_numeric)
  }]));
  const { rows: reasons } = await client.query('SELECT item_key,reason_text FROM line_items_reason WHERE draft_id=$1', [draft.id]);
  const entries = new Map(reasons.map(r => [r.item_key, r.reason_text]));
  const lines = Object.keys(facts).filter(k => /^amount_line_item_\d+$/.test(k) && facts[k] !== 0).map((key, i) => {
    const item_key = key.slice(7);
    const code = item_key.slice(10);
    const label = [[manual['name_class_' + code.slice(0, 3)], '类'], [manual['name_type_' + code.slice(0, 5)], '款'],
      [manual['name_' + item_key], '项']].map(([row, suffix]) => row?.value_text ? row.value_text + '（' + suffix + '）' : '').join('');
    return { item_key, item_label: label || code, amount_current_wanyuan: facts[key] / 10000,
      reason_text: entries.get(item_key) || '', reason_required: true, order_no: i + 1 };
  });
  const fields = getFields(draft, facts, PRIOR);
  const issues = budgetIssues(draft, fields, facts, manual, lines);
  const citation = manual.prior_source?.value_text || '';
  if (/SHA256=/i.test(citation)) {
    const hash = citation.match(/SHA256=([a-f0-9]{64})$/i)?.[1];
    const prior = (await getPriorSources(draft, client)).find(r => r.file_hash === hash);
    if (!prior || priorCitation(prior) !== citation || Object.keys(PRIOR).some(k => !equal(prior.amounts[k], manual['prev_' + k]?.value_numeric))) {
      issues.push({ level: 'FATAL', rule_id: 'PRIOR_VERSION_MISMATCH', tolerance: 0,
        evidence: { manual_keys: ['prior_source'] }, message: '上年数据与引用的预算原件不一致，请重新带入或明确另填出处。' });
    }
  }
  if (!issues.length) buildNotes(draft, facts, manual, PRIOR);
  manual.unit_full_name = { value_text: draft.unit_name };
  const prior_reference = issues.length ? null : {
    year: draft.year - 1, subject: draft.unit_name, caliber: draft.caliber, category: 'BUDGET',
    mode: /SHA256=/.test(citation) ? 'uploaded' : 'manual', citation
  };
  return { fields, issues, values: { facts, manual_inputs: manual, line_items_reason: lines, prior_reference } };
}

// Re-read the exact file before rendering/confirming, not just a matching subject
// or the most recently modified PDF. Reject stale mappings and partial DB edits.
async function verifyBudgetSource(draft, values, client = db) {
  const file = getUploadFilePath(draft.upload_id, draft.file_name);
  const bytes = await fs.readFile(file).catch(() => fail('预算原件缺失，请联系管理员核对。', 'SOURCE_CHANGED'));
  const mapping = draft.caliber === 'department' ? BUDGET_MAPPING_DEPARTMENT : BUDGET_MAPPING;
  const parsed = await parseBudgetWorkbook(bytes, mapping, {
    year: draft.year, caliber: draft.caliber, unitName: draft.unit_name, departmentName: draft.department_name
  });
  if (parsed.identity.sha256 !== draft.file_hash || draft.source_identity.sha256 !== draft.file_hash ||
    parsed.identity.warnings?.length ||
    parsed.texts.some(t => /^(name_|code_)/.test(t.key) && values.manual_inputs[t.key]?.value_text !== t.value_text) ||
    parsed.facts.length !== Object.keys(values.facts).length ||
    parsed.facts.some(f => !equal(f.value_numeric, values.facts[f.key]))) {
    fail('原表或金额与已核验版本不符，请核对后重新导入。', 'SOURCE_CHANGED');
  }
  // Check the historical workbook itself, not just its original parsed DB row.
  if (values.prior_reference?.mode === 'uploaded') {
    const prior = (await getPriorSources(draft, client)).find(row => priorCitation(row) === values.prior_reference.citation);
    if (!prior) fail('上年预算原件已改变，请重新带入。', 'PRIOR_VERSION_MISMATCH');
    const bytes = await fs.readFile(getUploadFilePath(prior.id, prior.file_name))
      .catch(() => fail('上年预算原件缺失，请核对。', 'PRIOR_VERSION_MISMATCH'));
    const source = await parseBudgetWorkbook(bytes, mapping, {
      year: draft.year - 1, caliber: draft.caliber, unitName: draft.unit_name, departmentName: draft.department_name
    }).catch(() => fail('上年预算原件无法复核。', 'PRIOR_VERSION_MISMATCH'));
    const amounts = Object.fromEntries(source.facts.map(f => [f.key, f.value_numeric]));
    if (source.identity.sha256 !== prior.file_hash || source.identity.warnings?.length ||
        Object.keys(PRIOR).some(k => !equal(amounts[k], values.manual_inputs['prev_' + k]?.value_numeric))) {
      fail('上年预算金额或原件与引用不符。', 'PRIOR_VERSION_MISMATCH');
    }
  }
  return file;
}

module.exports = { CURRENT, getPriorSources, checkInputs, loadBudgetDraft, verifyBudgetSource };
