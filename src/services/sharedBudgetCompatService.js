const db = require('../db');
const { extractHistoryFactsFromTableData } = require('./historyFactAutoExtractor');

const TABLE_KEY_ALIASES = Object.freeze({
  budget_summary: 'budget_summary',
  income_summary: 'income_summary',
  expenditure_summary: 'expenditure_summary',
  fiscal_grant_summary: 'fiscal_grant_summary',
  general_budget: 'general_budget',
  gov_fund_budget: 'gov_fund_budget',
  capital_budget: 'capital_budget',
  basic_expenditure: 'basic_expenditure',
  three_public: 'three_public',
  FIN_01_income_expenditure_total: 'budget_summary',
  FIN_02_income: 'income_summary',
  FIN_03_expenditure: 'expenditure_summary',
  FIN_04_fiscal_grant_total: 'fiscal_grant_summary',
  FIN_05_general_public_budget: 'general_budget',
  FIN_06_basic_expenditure: 'basic_expenditure',
  FIN_07_three_public: 'three_public',
  FIN_08_gov_fund: 'gov_fund_budget',
  FIN_09_state_capital: 'capital_budget'
});

const TABLE_DEFAULT_UNIT_MULTIPLIER_TO_YUAN = Object.freeze({
  budget_summary: 1,
  income_summary: 1,
  expenditure_summary: 1,
  fiscal_grant_summary: 1,
  general_budget: 1,
  gov_fund_budget: 1,
  capital_budget: 1,
  basic_expenditure: 1,
  three_public: 10000
});

const MEASURE_ALIAS_GROUPS = Object.freeze({
  total: ['total', 'total_actual', 'budget', 'actual', 'amount'],
  basic: ['basic', 'basic_actual'],
  project: ['project', 'project_actual'],
  personnel: ['personnel', 'personnel_actual'],
  public: ['public', 'public_actual']
});

const compactText = (value) => String(value || '').replace(/[\s\u3000]+/g, '').trim();

const parseNumber = (value) => {
  if (value === null || value === undefined) return null;
  const raw = String(value).replace(/,/g, '').replace(/\s+/g, '').trim();
  if (!raw || raw === '-') return null;

  const negativeByParen = /^\((.+)\)$/.exec(raw);
  const normalized = negativeByParen ? `-${negativeByParen[1]}` : raw;

  if (!/^[-+]?\d+(\.\d+)?$/.test(normalized)) return null;
  const numeric = Number(normalized);
  return Number.isFinite(numeric) ? numeric : null;
};

const parseMaybeJson = (value) => {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch (error) {
    return value;
  }
};

const canonicalizeSharedTableKey = (value) => {
  const key = String(value || '').trim();
  if (!key) return '';
  return TABLE_KEY_ALIASES[key] || key;
};

const normalizeTableRows = (payload) => {
  const resolved = parseMaybeJson(payload);
  if (Array.isArray(resolved)) {
    return resolved.map((row) => (Array.isArray(row) ? row.map((cell) => String(cell ?? '')) : []));
  }

  if (!resolved || typeof resolved !== 'object') {
    return [];
  }

  const rows = Array.isArray(resolved.rows) ? resolved.rows : [];
  return rows.map((row) => {
    if (Array.isArray(row)) {
      return row.map((cell) => String(cell ?? ''));
    }

    const cells = Array.isArray(row?.cells) ? [...row.cells] : [];
    cells.sort((left, right) => Number(left?.col_index || 0) - Number(right?.col_index || 0));

    return cells.map((cell) => {
      const rawText = String(cell?.raw_text || '').trim();
      if (rawText) return rawText;

      const normalizedText = String(cell?.normalized_text || '').trim();
      if (normalizedText) return normalizedText;

      if (cell?.numeric_value !== null && cell?.numeric_value !== undefined) {
        return String(cell.numeric_value);
      }
      return '';
    });
  });
};

const detectDeclaredUnit = (rows, maxRows = 20) => {
  const sourceRows = (Array.isArray(rows) ? rows : []).slice(0, maxRows);
  const candidates = [];

  for (const row of sourceRows) {
    if (!Array.isArray(row)) continue;
    for (const cell of row) {
      const text = String(cell || '').replace(/\s+/g, '');
      if (!text || !text.includes('单位')) continue;
      candidates.push(text);
    }
  }

  if (candidates.length === 0) return null;
  const merged = candidates.join('|');

  if (merged.includes('万元')) return 'wanyuan';
  if (merged.includes('千元')) return 'qianyuan';
  if (merged.includes('元') && !merged.includes('万元') && !merged.includes('千元')) {
    return 'yuan';
  }
  return null;
};

const inferMultiplierToYuan = (rows, fallback = 1) => {
  const values = [];
  const sourceRows = Array.isArray(rows) ? rows.slice(0, 80) : [];

  for (const row of sourceRows) {
    if (!Array.isArray(row)) continue;
    for (const cell of row) {
      const parsed = parseNumber(cell);
      if (parsed !== null) {
        values.push(Math.abs(parsed));
      }
    }
  }

  if (values.length === 0) return fallback;
  const maxAbs = Math.max(...values);
  if (maxAbs >= 100000) return 1;
  return fallback;
};

const detectMultiplierToYuan = (rows, canonicalTableKey) => {
  const declaredUnit = detectDeclaredUnit(rows);
  if (declaredUnit === 'wanyuan') return 10000;
  if (declaredUnit === 'qianyuan') return 1000;
  if (declaredUnit === 'yuan') return 1;

  const fallback = TABLE_DEFAULT_UNIT_MULTIPLIER_TO_YUAN[canonicalTableKey] || 1;
  return inferMultiplierToYuan(rows, fallback);
};

const normalizeDigits = (value) => String(value || '').replace(/\D/g, '').trim();

const normalizeClassificationCodes = ({ classCode, typeCode, itemCode }) => {
  const resolvedClassDigits = normalizeDigits(classCode);
  const resolvedTypeDigits = normalizeDigits(typeCode);
  const resolvedItemDigits = normalizeDigits(itemCode);

  const normalizedClass = resolvedClassDigits.length >= 3 ? resolvedClassDigits.slice(0, 3) : null;

  let normalizedType = null;
  if (resolvedTypeDigits.length >= 5) {
    normalizedType = resolvedTypeDigits.slice(0, 5);
  } else if (resolvedTypeDigits.length >= 2 && normalizedClass) {
    normalizedType = `${normalizedClass}${resolvedTypeDigits.slice(-2)}`;
  }

  let normalizedItem = null;
  if (resolvedItemDigits.length >= 7) {
    normalizedItem = resolvedItemDigits.slice(0, 7);
  } else if (resolvedItemDigits.length >= 2 && normalizedType) {
    normalizedItem = `${normalizedType}${resolvedItemDigits.slice(-2)}`;
  } else if (resolvedItemDigits.length >= 4 && normalizedClass) {
    normalizedItem = `${normalizedClass}${resolvedItemDigits.slice(-4)}`;
  }

  return {
    classCode: normalizedClass,
    typeCode: normalizedType,
    itemCode: normalizedItem
  };
};

const normalizeValuesJsonToYuan = (valuesJson, multiplierToYuan) => {
  const resolved = parseMaybeJson(valuesJson);
  const source = resolved && typeof resolved === 'object' ? resolved : {};
  const normalized = {};

  Object.entries(source).forEach(([key, value]) => {
    if (key === '_meta') {
      normalized[key] = value;
      return;
    }
    const numeric = Number(value);
    if (Number.isFinite(numeric)) {
      normalized[key] = numeric * multiplierToYuan;
    }
  });

  Object.entries(MEASURE_ALIAS_GROUPS).forEach(([canonicalKey, aliases]) => {
    if (Number.isFinite(Number(normalized[canonicalKey]))) {
      return;
    }
    for (const alias of aliases) {
      const numeric = Number(normalized[alias]);
      if (Number.isFinite(numeric)) {
        normalized[canonicalKey] = numeric;
        break;
      }
    }
  });

  return normalized;
};

const normalizeLineItemRow = (row, multiplierToYuan) => {
  const canonicalTableKey = canonicalizeSharedTableKey(row.table_key);
  const { classCode, typeCode, itemCode } = normalizeClassificationCodes({
    classCode: row.class_code,
    typeCode: row.type_code,
    itemCode: row.item_code
  });

  return {
    ...row,
    table_key: canonicalTableKey,
    raw_table_key: row.table_key,
    class_code: classCode,
    type_code: typeCode,
    item_code: itemCode,
    item_name: String(row.item_name || '').trim(),
    values_json: normalizeValuesJsonToYuan(row.values_json, multiplierToYuan)
  };
};

const loadSharedBudgetSnapshot = async ({ unitId, year, reportType = 'BUDGET' }) => {
  const parsedYear = Number(year);
  if (!unitId || !Number.isInteger(parsedYear) || parsedYear <= 0) {
    return {
      departmentId: null,
      report: null,
      factsByKey: new Map(),
      tablesByKey: new Map(),
      lineItems: []
    };
  }

  const unitResult = await db.query(
    `SELECT department_id
     FROM org_unit
     WHERE id = $1`,
    [unitId]
  );

  const departmentId = unitResult.rows[0]?.department_id || null;
  if (!departmentId) {
    return {
      departmentId: null,
      report: null,
      factsByKey: new Map(),
      tablesByKey: new Map(),
      lineItems: []
    };
  }

  const reportResult = await db.query(
    `SELECT id, department_id, unit_id, year, report_type, file_name, file_path, updated_at, created_at
     FROM org_dept_annual_report
     WHERE department_id = $1
       AND year = $2
       AND report_type = $3
       AND (unit_id = $4 OR unit_id IS NULL)
     ORDER BY
       CASE WHEN unit_id = $4 THEN 0 ELSE 1 END,
       updated_at DESC NULLS LAST,
       created_at DESC NULLS LAST
     LIMIT 1`,
    [departmentId, parsedYear, String(reportType || '').toUpperCase(), unitId]
  );

  const report = reportResult.rows[0] || null;
  if (!report) {
    return {
      departmentId,
      report: null,
      factsByKey: new Map(),
      tablesByKey: new Map(),
      lineItems: []
    };
  }

  const tableResult = await db.query(
    `SELECT table_key, data_json
     FROM org_dept_table_data
     WHERE report_id = $1
     ORDER BY table_key`,
    [report.id]
  );

  const normalizedTables = tableResult.rows.map((row) => {
    const canonicalTableKey = canonicalizeSharedTableKey(row.table_key);
    const rows = normalizeTableRows(row.data_json);
    return {
      table_key: canonicalTableKey,
      raw_table_key: row.table_key,
      rows,
      multiplier_to_yuan: detectMultiplierToYuan(rows, canonicalTableKey)
    };
  });

  const tablesByKey = new Map();
  normalizedTables.forEach((table) => {
    if (!tablesByKey.has(table.table_key)) {
      tablesByKey.set(table.table_key, table.rows);
    }
  });

  const extractedFacts = extractHistoryFactsFromTableData(
    normalizedTables.map((table) => ({
      table_key: table.table_key,
      data_json: table.rows
    }))
  );

  const factsByKey = new Map(
    Object.entries(extractedFacts || {})
      .map(([key, value]) => [key, Number(value)])
      .filter(([, value]) => Number.isFinite(value))
      .map(([key, value]) => [key, value * 10000])
  );

  const lineItemResult = await db.query(
    `SELECT table_key, row_index, class_code, type_code, item_code, item_name, values_json
     FROM org_dept_line_items
     WHERE report_id = $1
     ORDER BY table_key, row_index`,
    [report.id]
  );

  const multiplierByTableKey = new Map(
    normalizedTables.map((table) => [table.table_key, table.multiplier_to_yuan])
  );

  const lineItems = lineItemResult.rows.map((row) => {
    const canonicalTableKey = canonicalizeSharedTableKey(row.table_key);
    const multiplierToYuan = multiplierByTableKey.get(canonicalTableKey) || 1;
    return normalizeLineItemRow(row, multiplierToYuan);
  });

  return {
    departmentId,
    report,
    factsByKey,
    tablesByKey,
    lineItems
  };
};

module.exports = {
  canonicalizeSharedTableKey,
  loadSharedBudgetSnapshot
};
