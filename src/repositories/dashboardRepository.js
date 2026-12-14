const db = require('../db');

const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

const SUMMARY_SORT_FIELDS = Object.freeze({
  budget_revenue_total: 'budget_revenue_total',
  budget_expenditure_total: 'budget_expenditure_total',
  fiscal_grant_expenditure_total: 'fiscal_grant_expenditure_total',
  three_public_total: 'three_public_total',
  unit_count: 'unit_count',
  report_count: 'report_count',
  name: 'display_name'
});

const normalizeUuidArray = (values) => {
  if (!Array.isArray(values)) {
    return [];
  }

  const seen = new Set();
  const result = [];
  values.forEach((value) => {
    const normalized = String(value || '').trim();
    if (!normalized || seen.has(normalized)) {
      return;
    }
    seen.add(normalized);
    result.push(normalized);
  });
  return result;
};

const toNumber = (value) => {
  if (value === null || value === undefined) {
    return null;
  }
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
};

const toInteger = (value, fallback = 0) => {
  const numeric = Number(value);
  return Number.isInteger(numeric) ? numeric : fallback;
};

const normalizePage = (value) => {
  const numeric = Number(value);
  return Number.isInteger(numeric) && numeric > 0 ? numeric : DEFAULT_PAGE;
};

const normalizePageSize = (value) => {
  const numeric = Number(value);
  if (!Number.isInteger(numeric) || numeric <= 0) {
    return DEFAULT_PAGE_SIZE;
  }
  return Math.min(numeric, MAX_PAGE_SIZE);
};

const resolveSortField = (sortBy) => SUMMARY_SORT_FIELDS[String(sortBy || '').trim()] || SUMMARY_SORT_FIELDS.budget_expenditure_total;
const resolveSortDirection = (sortDirection) => String(sortDirection || '').trim().toLowerCase() === 'asc' ? 'ASC' : 'DESC';

const buildWhereClause = (conditions) => (conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '');

const appendEqualityCondition = (params, conditions, column, value, cast = '') => {
  if (value === null || value === undefined || value === '') {
    return;
  }
  params.push(value);
  conditions.push(`${column} = $${params.length}${cast}`);
};

const appendSearchCondition = (params, conditions, term, columns) => {
  if (!term) {
    return;
  }
  params.push(`%${String(term).trim()}%`);
  conditions.push(`(${columns.map((column) => `${column} ILIKE $${params.length}`).join(' OR ')})`);
};

const appendScopeConditions = ({ params, conditions, scopeFilter, departmentColumn, unitColumn }) => {
  if (!scopeFilter) {
    return;
  }

  const unitIds = normalizeUuidArray(scopeFilter.unit_ids);
  if (unitIds.length > 0) {
    params.push(unitIds);
    conditions.push(`${unitColumn} = ANY($${params.length}::uuid[])`);
    return;
  }

  if (scopeFilter.unit_id) {
    params.push(String(scopeFilter.unit_id));
    conditions.push(`${unitColumn} = $${params.length}::uuid`);
    return;
  }

  if (scopeFilter.department_id) {
    params.push(String(scopeFilter.department_id));
    conditions.push(`${departmentColumn} = $${params.length}::uuid`);
  }
};

const mapAggregateSummary = (row) => ({
  department_count: toInteger(row.department_count),
  unit_count: toInteger(row.unit_count),
  report_count: toInteger(row.report_count),
  budget_revenue_total: toNumber(row.budget_revenue_total),
  budget_expenditure_total: toNumber(row.budget_expenditure_total),
  fiscal_grant_expenditure_total: toNumber(row.fiscal_grant_expenditure_total),
  three_public_total: toNumber(row.three_public_total),
  latest_updated_at: row.latest_updated_at || null
});

const mapDepartmentRow = (row) => ({
  department_id: row.department_id,
  department_code: row.department_code,
  department_name: row.department_name,
  unit_count: toInteger(row.unit_count),
  report_count: toInteger(row.report_count),
  budget_revenue_total: toNumber(row.budget_revenue_total),
  budget_expenditure_total: toNumber(row.budget_expenditure_total),
  fiscal_grant_expenditure_total: toNumber(row.fiscal_grant_expenditure_total),
  three_public_total: toNumber(row.three_public_total)
});

const mapUnitRow = (row) => ({
  unit_id: row.unit_id,
  unit_code: row.unit_code,
  unit_name: row.unit_name,
  department_id: row.department_id,
  department_code: row.department_code,
  department_name: row.department_name,
  report_count: toInteger(row.report_count),
  budget_revenue_total: toNumber(row.budget_revenue_total),
  budget_expenditure_total: toNumber(row.budget_expenditure_total),
  fiscal_grant_expenditure_total: toNumber(row.fiscal_grant_expenditure_total),
  three_public_total: toNumber(row.three_public_total)
});

const mapTrendPoint = (row) => ({
  year: toInteger(row.year),
  metric_value: toNumber(row.metric_value)
});

const listYears = async ({ reportType = null, departmentId = null, unitId = null, scopeFilter = null } = {}) => {
  const params = [];
  const conditions = [];

  appendEqualityCondition(params, conditions, 'overview.report_type', reportType);
  appendEqualityCondition(params, conditions, 'overview.department_id', departmentId, '::uuid');
  appendEqualityCondition(params, conditions, 'overview.unit_id', unitId, '::uuid');
  appendScopeConditions({
    params,
    conditions,
    scopeFilter,
    departmentColumn: 'overview.department_id',
    unitColumn: 'overview.unit_id'
  });

  const result = await db.query(
    `SELECT DISTINCT overview.year
     FROM dashboard_report_overview_v overview
     ${buildWhereClause(conditions)}
     ORDER BY overview.year DESC`,
    params
  );

  return result.rows.map((row) => toInteger(row.year)).filter((value) => value > 0);
};

const getDepartmentById = async (departmentId) => {
  const result = await db.query(
    `SELECT id, code, name
     FROM org_department
     WHERE id = $1`,
    [departmentId]
  );

  return result.rows[0] || null;
};

const getUnitById = async (unitId) => {
  const result = await db.query(
    `SELECT u.id,
            u.code,
            u.name,
            u.department_id,
            d.code AS department_code,
            d.name AS department_name
     FROM org_unit u
     LEFT JOIN org_department d ON d.id = u.department_id
     WHERE u.id = $1`,
    [unitId]
  );

  return result.rows[0] || null;
};

const getAggregateSummary = async ({
  year,
  reportType,
  departmentId = null,
  unitId = null,
  scopeFilter = null
}) => {
  const params = [];
  const summaryConditions = [];
  const overviewConditions = [];

  appendEqualityCondition(params, summaryConditions, 'summary.year', year);
  appendEqualityCondition(params, summaryConditions, 'summary.report_type', reportType);
  appendEqualityCondition(params, summaryConditions, 'summary.department_id', departmentId, '::uuid');
  appendEqualityCondition(params, summaryConditions, 'summary.unit_id', unitId, '::uuid');
  appendScopeConditions({
    params,
    conditions: summaryConditions,
    scopeFilter,
    departmentColumn: 'summary.department_id',
    unitColumn: 'summary.unit_id'
  });

  appendEqualityCondition(params, overviewConditions, 'overview.year', year);
  appendEqualityCondition(params, overviewConditions, 'overview.report_type', reportType);
  appendEqualityCondition(params, overviewConditions, 'overview.department_id', departmentId, '::uuid');
  appendEqualityCondition(params, overviewConditions, 'overview.unit_id', unitId, '::uuid');
  appendScopeConditions({
    params,
    conditions: overviewConditions,
    scopeFilter,
    departmentColumn: 'overview.department_id',
    unitColumn: 'overview.unit_id'
  });

  const result = await db.query(
    `SELECT
       COUNT(DISTINCT summary.department_id)::int AS department_count,
       COUNT(DISTINCT summary.unit_id)::int AS unit_count,
       COUNT(DISTINCT summary.report_id)::int AS report_count,
       SUM(COALESCE(summary.budget_revenue_total, 0)) AS budget_revenue_total,
       SUM(COALESCE(summary.budget_expenditure_total, 0)) AS budget_expenditure_total,
       SUM(COALESCE(summary.fiscal_grant_expenditure_total, 0)) AS fiscal_grant_expenditure_total,
       SUM(COALESCE(summary.three_public_total, 0)) AS three_public_total,
       (
         SELECT MAX(overview.updated_at)
         FROM dashboard_report_overview_v overview
         ${buildWhereClause(overviewConditions)}
       ) AS latest_updated_at
     FROM dashboard_budget_summary_v summary
     ${buildWhereClause(summaryConditions)}`,
    params
  );

  return mapAggregateSummary(result.rows[0] || {});
};

const getCoverageSummary = async ({
  year,
  reportType,
  departmentId = null,
  unitId = null,
  scopeFilter = null
}) => {
  const params = [];
  const unitConditions = [];
  const overviewConditions = [];

  appendEqualityCondition(params, unitConditions, 'u.department_id', departmentId, '::uuid');
  appendEqualityCondition(params, unitConditions, 'u.id', unitId, '::uuid');
  appendScopeConditions({
    params,
    conditions: unitConditions,
    scopeFilter,
    departmentColumn: 'u.department_id',
    unitColumn: 'u.id'
  });

  appendEqualityCondition(params, overviewConditions, 'overview.year', year);
  appendEqualityCondition(params, overviewConditions, 'overview.report_type', reportType);
  appendEqualityCondition(params, overviewConditions, 'overview.department_id', departmentId, '::uuid');
  appendEqualityCondition(params, overviewConditions, 'overview.unit_id', unitId, '::uuid');
  appendScopeConditions({
    params,
    conditions: overviewConditions,
    scopeFilter,
    departmentColumn: 'overview.department_id',
    unitColumn: 'overview.unit_id'
  });
  overviewConditions.push('overview.unit_id IS NOT NULL');

  const result = await db.query(
    `WITH scoped_units AS (
       SELECT u.id
       FROM org_unit u
       ${buildWhereClause(unitConditions)}
     ),
     visible_reports AS (
       SELECT DISTINCT overview.unit_id
       FROM dashboard_report_overview_v overview
       ${buildWhereClause(overviewConditions)}
     )
     SELECT
       COUNT(*)::int AS expected_unit_count,
       COUNT(visible_reports.unit_id)::int AS submitted_unit_count,
       GREATEST(COUNT(*) - COUNT(visible_reports.unit_id), 0)::int AS missing_unit_count
     FROM scoped_units
     LEFT JOIN visible_reports ON visible_reports.unit_id = scoped_units.id`,
    params
  );

  const row = result.rows[0] || {};
  return {
    expected_unit_count: toInteger(row.expected_unit_count),
    submitted_unit_count: toInteger(row.submitted_unit_count),
    missing_unit_count: toInteger(row.missing_unit_count)
  };
};

const listMissingUnits = async ({
  year,
  reportType,
  departmentId = null,
  unitId = null,
  scopeFilter = null,
  limit = 10
}) => {
  const params = [];
  const unitConditions = [];
  const overviewConditions = [];

  appendEqualityCondition(params, unitConditions, 'u.department_id', departmentId, '::uuid');
  appendEqualityCondition(params, unitConditions, 'u.id', unitId, '::uuid');
  appendScopeConditions({
    params,
    conditions: unitConditions,
    scopeFilter,
    departmentColumn: 'u.department_id',
    unitColumn: 'u.id'
  });
  unitConditions.push('visible_reports.unit_id IS NULL');

  appendEqualityCondition(params, overviewConditions, 'overview.year', year);
  appendEqualityCondition(params, overviewConditions, 'overview.report_type', reportType);
  appendEqualityCondition(params, overviewConditions, 'overview.department_id', departmentId, '::uuid');
  appendEqualityCondition(params, overviewConditions, 'overview.unit_id', unitId, '::uuid');
  appendScopeConditions({
    params,
    conditions: overviewConditions,
    scopeFilter,
    departmentColumn: 'overview.department_id',
    unitColumn: 'overview.unit_id'
  });
  overviewConditions.push('overview.unit_id IS NOT NULL');

  params.push(Math.max(1, Math.min(Number(limit) || 10, MAX_PAGE_SIZE)));
  const limitPlaceholder = `$${params.length}`;

  const result = await db.query(
    `WITH visible_reports AS (
       SELECT DISTINCT overview.unit_id
       FROM dashboard_report_overview_v overview
       ${buildWhereClause(overviewConditions)}
     )
     SELECT
       u.id AS unit_id,
       u.code AS unit_code,
       u.name AS unit_name,
       d.id AS department_id,
       d.code AS department_code,
       d.name AS department_name
     FROM org_unit u
     JOIN org_department d ON d.id = u.department_id
     LEFT JOIN visible_reports ON visible_reports.unit_id = u.id
     ${buildWhereClause(unitConditions)}
     ORDER BY d.name ASC, u.name ASC
     LIMIT ${limitPlaceholder}`,
    params
  );

  return result.rows.map((row) => ({
    unit_id: row.unit_id,
    unit_code: row.unit_code,
    unit_name: row.unit_name,
    department_id: row.department_id,
    department_code: row.department_code,
    department_name: row.department_name
  }));
};

const listDepartments = async ({
  year,
  reportType,
  scopeFilter = null,
  q = null,
  sortBy = 'budget_expenditure_total',
  sortDirection = 'desc',
  page = DEFAULT_PAGE,
  pageSize = DEFAULT_PAGE_SIZE
}) => {
  const params = [];
  const conditions = [];

  appendEqualityCondition(params, conditions, 'summary.year', year);
  appendEqualityCondition(params, conditions, 'summary.report_type', reportType);
  appendSearchCondition(params, conditions, q, ['summary.department_name', 'summary.department_code']);
  appendScopeConditions({
    params,
    conditions,
    scopeFilter,
    departmentColumn: 'summary.department_id',
    unitColumn: 'summary.unit_id'
  });

  const normalizedPage = normalizePage(page);
  const normalizedPageSize = normalizePageSize(pageSize);
  const offset = (normalizedPage - 1) * normalizedPageSize;
  const orderBy = resolveSortField(sortBy);
  const direction = resolveSortDirection(sortDirection);

  params.push(normalizedPageSize, offset);
  const limitPlaceholder = `$${params.length - 1}`;
  const offsetPlaceholder = `$${params.length}`;

  const result = await db.query(
    `WITH aggregated AS (
       SELECT
         summary.department_id,
         MAX(summary.department_code) AS department_code,
         MAX(summary.department_name) AS department_name,
         MAX(summary.department_name) AS display_name,
         COUNT(DISTINCT summary.unit_id)::int AS unit_count,
         COUNT(DISTINCT summary.report_id)::int AS report_count,
         SUM(COALESCE(summary.budget_revenue_total, 0)) AS budget_revenue_total,
         SUM(COALESCE(summary.budget_expenditure_total, 0)) AS budget_expenditure_total,
         SUM(COALESCE(summary.fiscal_grant_expenditure_total, 0)) AS fiscal_grant_expenditure_total,
         SUM(COALESCE(summary.three_public_total, 0)) AS three_public_total
       FROM dashboard_budget_summary_v summary
       ${buildWhereClause(conditions)}
       GROUP BY summary.department_id
     )
     SELECT aggregated.*,
            COUNT(*) OVER()::int AS total_count
     FROM aggregated
     ORDER BY ${orderBy} ${direction}, department_name ASC
     LIMIT ${limitPlaceholder}
     OFFSET ${offsetPlaceholder}`,
    params
  );

  const items = result.rows.map(mapDepartmentRow);
  return {
    page: normalizedPage,
    page_size: normalizedPageSize,
    total: items.length > 0 ? toInteger(result.rows[0].total_count) : 0,
    items
  };
};

const listUnits = async ({
  year,
  reportType,
  departmentId = null,
  scopeFilter = null,
  q = null,
  sortBy = 'budget_expenditure_total',
  sortDirection = 'desc',
  page = DEFAULT_PAGE,
  pageSize = DEFAULT_PAGE_SIZE
}) => {
  const params = [];
  const conditions = [];

  appendEqualityCondition(params, conditions, 'summary.year', year);
  appendEqualityCondition(params, conditions, 'summary.report_type', reportType);
  appendEqualityCondition(params, conditions, 'summary.department_id', departmentId, '::uuid');
  appendSearchCondition(params, conditions, q, ['summary.unit_name', 'summary.unit_code', 'summary.department_name']);
  appendScopeConditions({
    params,
    conditions,
    scopeFilter,
    departmentColumn: 'summary.department_id',
    unitColumn: 'summary.unit_id'
  });

  const normalizedPage = normalizePage(page);
  const normalizedPageSize = normalizePageSize(pageSize);
  const offset = (normalizedPage - 1) * normalizedPageSize;
  const orderBy = resolveSortField(sortBy);
  const direction = resolveSortDirection(sortDirection);

  params.push(normalizedPageSize, offset);
  const limitPlaceholder = `$${params.length - 1}`;
  const offsetPlaceholder = `$${params.length}`;

  const result = await db.query(
    `WITH aggregated AS (
       SELECT
         summary.unit_id,
         MAX(summary.unit_code) AS unit_code,
         MAX(summary.unit_name) AS unit_name,
         MIN(summary.department_id::text)::uuid AS department_id,
         MAX(summary.department_code) AS department_code,
         MAX(summary.department_name) AS department_name,
         MAX(summary.unit_name) AS display_name,
         COUNT(DISTINCT summary.report_id)::int AS report_count,
         SUM(COALESCE(summary.budget_revenue_total, 0)) AS budget_revenue_total,
         SUM(COALESCE(summary.budget_expenditure_total, 0)) AS budget_expenditure_total,
         SUM(COALESCE(summary.fiscal_grant_expenditure_total, 0)) AS fiscal_grant_expenditure_total,
         SUM(COALESCE(summary.three_public_total, 0)) AS three_public_total
       FROM dashboard_budget_summary_v summary
       ${buildWhereClause(conditions)}
       GROUP BY summary.unit_id
     )
     SELECT aggregated.*,
            COUNT(*) OVER()::int AS total_count
     FROM aggregated
     ORDER BY ${orderBy} ${direction}, unit_name ASC
     LIMIT ${limitPlaceholder}
     OFFSET ${offsetPlaceholder}`,
    params
  );

  const items = result.rows.map(mapUnitRow);
  return {
    page: normalizedPage,
    page_size: normalizedPageSize,
    total: items.length > 0 ? toInteger(result.rows[0].total_count) : 0,
    items
  };
};

const getTrends = async ({
  metricCode,
  reportType,
  yearFrom = null,
  yearTo = null,
  departmentId = null,
  unitId = null,
  scopeFilter = null
}) => {
  const params = [];
  const conditions = [];

  appendEqualityCondition(params, conditions, 'trend.metric_code', metricCode);
  appendEqualityCondition(params, conditions, 'trend.report_type', reportType);
  if (yearFrom !== null && yearFrom !== undefined) {
    params.push(yearFrom);
    conditions.push(`trend.year >= $${params.length}`);
  }
  if (yearTo !== null && yearTo !== undefined) {
    params.push(yearTo);
    conditions.push(`trend.year <= $${params.length}`);
  }
  appendEqualityCondition(params, conditions, 'trend.department_id', departmentId, '::uuid');
  appendEqualityCondition(params, conditions, 'trend.unit_id', unitId, '::uuid');
  appendScopeConditions({
    params,
    conditions,
    scopeFilter,
    departmentColumn: 'trend.department_id',
    unitColumn: 'trend.unit_id'
  });

  const result = await db.query(
    `SELECT
       trend.year,
       SUM(COALESCE(trend.metric_value, 0)) AS metric_value
     FROM dashboard_trend_yearly_v trend
     ${buildWhereClause(conditions)}
     GROUP BY trend.year
     ORDER BY trend.year ASC`,
    params
  );

  return result.rows.map(mapTrendPoint);
};

const getSubjectBreakdown = async ({
  year,
  reportType,
  departmentId = null,
  unitId = null,
  tableKey = null,
  level = 'class',
  scopeFilter = null,
  page = DEFAULT_PAGE,
  pageSize = DEFAULT_PAGE_SIZE
}) => {
  const params = [];
  const conditions = [];

  appendEqualityCondition(params, conditions, 'breakdown.year', year);
  appendEqualityCondition(params, conditions, 'breakdown.report_type', reportType);
  appendEqualityCondition(params, conditions, 'breakdown.department_id', departmentId, '::uuid');
  appendEqualityCondition(params, conditions, 'breakdown.unit_id', unitId, '::uuid');
  appendEqualityCondition(params, conditions, 'breakdown.table_key', tableKey);
  appendScopeConditions({
    params,
    conditions,
    scopeFilter,
    departmentColumn: 'breakdown.department_id',
    unitColumn: 'breakdown.unit_id'
  });

  let selectSql = '';
  let groupSql = '';

  if (level === 'item') {
    selectSql = `
      COALESCE(NULLIF(breakdown.item_code, ''), CONCAT('item:', breakdown.item_name)) AS code,
      breakdown.class_code,
      breakdown.class_name,
      breakdown.type_code,
      breakdown.type_name,
      breakdown.item_code,
      breakdown.item_name AS name
    `;
    groupSql = `
      breakdown.class_code,
      breakdown.class_name,
      breakdown.type_code,
      breakdown.type_name,
      breakdown.item_code,
      breakdown.item_name
    `;
  } else if (level === 'type') {
    selectSql = `
      COALESCE(NULLIF(breakdown.type_code, ''), CONCAT('type:', COALESCE(breakdown.type_name, breakdown.class_name, '未知款类'))) AS code,
      breakdown.class_code,
      breakdown.class_name,
      breakdown.type_code,
      breakdown.type_name AS name,
      NULL::text AS item_code,
      NULL::text AS item_name
    `;
    groupSql = `
      breakdown.class_code,
      breakdown.class_name,
      breakdown.type_code,
      breakdown.type_name
    `;
  } else {
    selectSql = `
      COALESCE(NULLIF(breakdown.class_code, ''), CONCAT('class:', COALESCE(breakdown.class_name, '未知类'))) AS code,
      breakdown.class_code,
      breakdown.class_name AS name,
      NULL::text AS type_code,
      NULL::text AS type_name,
      NULL::text AS item_code,
      NULL::text AS item_name
    `;
    groupSql = `
      breakdown.class_code,
      breakdown.class_name
    `;
  }

  const normalizedPage = normalizePage(page);
  const normalizedPageSize = normalizePageSize(pageSize);
  const offset = (normalizedPage - 1) * normalizedPageSize;

  params.push(normalizedPageSize, offset);
  const limitPlaceholder = `$${params.length - 1}`;
  const offsetPlaceholder = `$${params.length}`;

  const result = await db.query(
    `WITH aggregated AS (
       SELECT
         ${selectSql},
         SUM(COALESCE(breakdown.amount_total_yuan, 0)) AS amount_total_yuan
       FROM dashboard_subject_breakdown_v breakdown
       ${buildWhereClause(conditions)}
       GROUP BY ${groupSql}
     )
     SELECT aggregated.*,
            COUNT(*) OVER()::int AS total_count,
            SUM(aggregated.amount_total_yuan) OVER() AS overall_amount_total_yuan
     FROM aggregated
     ORDER BY aggregated.amount_total_yuan DESC, aggregated.code ASC
     LIMIT ${limitPlaceholder}
     OFFSET ${offsetPlaceholder}`,
    params
  );

  return {
    page: normalizedPage,
    page_size: normalizedPageSize,
    total: result.rows.length > 0 ? toInteger(result.rows[0].total_count) : 0,
    total_amount_yuan: result.rows.length > 0 ? toNumber(result.rows[0].overall_amount_total_yuan) : 0,
    items: result.rows.map((row) => ({
      code: row.code,
      class_code: row.class_code || null,
      class_name: row.class_name || null,
      type_code: row.type_code || null,
      type_name: row.type_name || null,
      item_code: row.item_code || null,
      item_name: row.item_name || null,
      name: row.name || null,
      amount_total_yuan: toNumber(row.amount_total_yuan)
    }))
  };
};

module.exports = {
  MAX_PAGE_SIZE,
  getAggregateSummary,
  getCoverageSummary,
  getDepartmentById,
  getSubjectBreakdown,
  getTrends,
  getUnitById,
  listDepartments,
  listMissingUnits,
  listUnits,
  listYears
};
