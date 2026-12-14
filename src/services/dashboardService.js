const { AppError } = require('../errors');
const { scopeAllowsUnit } = require('../middleware/auth');
const dashboardRepository = require('../repositories/dashboardRepository');

const CURRENT_YEAR = new Date().getFullYear();
const VALID_REPORT_TYPES = new Set(['BUDGET', 'FINAL']);
const VALID_METRIC_CODES = new Map([
  ['budget_revenue_total', '收入总计'],
  ['budget_revenue_fiscal', '财政拨款收入'],
  ['budget_revenue_business', '事业收入'],
  ['budget_revenue_operation', '事业单位经营收入'],
  ['budget_revenue_other', '其他收入'],
  ['budget_expenditure_total', '支出总计'],
  ['budget_expenditure_basic', '基本支出'],
  ['budget_expenditure_project', '项目支出'],
  ['fiscal_grant_revenue_total', '财政拨款收入合计'],
  ['fiscal_grant_expenditure_total', '财政拨款支出合计'],
  ['fiscal_grant_expenditure_general', '一般公共预算财政拨款支出'],
  ['fiscal_grant_expenditure_gov_fund', '政府性基金预算财政拨款支出'],
  ['fiscal_grant_expenditure_capital', '国有资本经营预算财政拨款支出'],
  ['three_public_total', '三公经费合计'],
  ['three_public_outbound', '因公出国（境）费'],
  ['three_public_reception', '公务接待费'],
  ['three_public_vehicle_total', '公务用车购置及运行费'],
  ['three_public_vehicle_purchase', '公务用车购置费'],
  ['three_public_vehicle_operation', '公务用车运行费'],
  ['operation_fund', '机关运行经费']
]);
const VALID_LEVELS = new Set(['class', 'type', 'item']);
const DASHBOARD_TREND_METRICS = [
  'budget_revenue_total',
  'budget_expenditure_total',
  'fiscal_grant_expenditure_total',
  'three_public_total'
];

const cacheStore = new Map();

const normalizeScopeKey = (scopeFilter) => {
  if (!scopeFilter) {
    return null;
  }

  return {
    department_id: scopeFilter.department_id ? String(scopeFilter.department_id) : null,
    unit_id: scopeFilter.unit_id ? String(scopeFilter.unit_id) : null,
    unit_ids: Array.isArray(scopeFilter.unit_ids)
      ? scopeFilter.unit_ids.map((value) => String(value)).sort()
      : []
  };
};

const getCacheTtlMs = () => {
  if (process.env.NODE_ENV === 'test') {
    return 0;
  }

  const configured = Number(process.env.DASHBOARD_CACHE_TTL_MS);
  if (Number.isFinite(configured) && configured >= 0) {
    return configured;
  }
  return 30000;
};

const getMaxTrendWindowYears = () => {
  const configured = Number(process.env.DASHBOARD_MAX_TREND_WINDOW_YEARS);
  if (Number.isInteger(configured) && configured > 0) {
    return configured;
  }
  return 10;
};

const readCached = async (namespace, payload, loader) => {
  const ttlMs = getCacheTtlMs();
  if (ttlMs <= 0) {
    return loader();
  }

  const key = `${namespace}:${JSON.stringify(payload)}`;
  const now = Date.now();
  const cached = cacheStore.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.promise;
  }

  const promise = Promise.resolve().then(loader);
  cacheStore.set(key, {
    expiresAt: now + ttlMs,
    promise
  });

  try {
    return await promise;
  } catch (error) {
    cacheStore.delete(key);
    throw error;
  }
};

const normalizeReportType = (reportType) => {
  const normalized = String(reportType || 'BUDGET').trim().toUpperCase();
  if (!VALID_REPORT_TYPES.has(normalized)) {
    throw new AppError({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'report_type must be BUDGET or FINAL'
    });
  }
  return normalized;
};

const normalizeYear = (year) => {
  if (year === null || year === undefined || year === '') {
    return null;
  }

  const parsed = Number(year);
  if (!Number.isInteger(parsed) || parsed < 1900 || parsed > 3000) {
    throw new AppError({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'year must be a valid integer'
    });
  }
  return parsed;
};

const normalizeTrendRange = (yearFrom, yearTo) => {
  const parsedYearFrom = normalizeYear(yearFrom);
  const parsedYearTo = normalizeYear(yearTo);

  if (parsedYearFrom !== null && parsedYearTo !== null && parsedYearFrom > parsedYearTo) {
    throw new AppError({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'year_from must be less than or equal to year_to'
    });
  }

  if (parsedYearFrom !== null && parsedYearTo !== null) {
    const maxTrendWindowYears = getMaxTrendWindowYears();
    if ((parsedYearTo - parsedYearFrom + 1) > maxTrendWindowYears) {
      throw new AppError({
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: `trend year range must not exceed ${maxTrendWindowYears} years`
      });
    }
  }

  return {
    yearFrom: parsedYearFrom,
    yearTo: parsedYearTo
  };
};

const normalizePositiveInteger = (value, fieldName, { minimum = 1, maximum = dashboardRepository.MAX_PAGE_SIZE } = {}) => {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum) {
    throw new AppError({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: `${fieldName} must be a valid integer`
    });
  }
  return Math.min(parsed, maximum);
};

const normalizeMetricCode = (metricCode) => {
  const normalized = String(metricCode || '').trim();
  if (!VALID_METRIC_CODES.has(normalized)) {
    throw new AppError({
      statusCode: 400,
      code: 'INVALID_METRIC_CODE',
      message: 'metric_code is not supported'
    });
  }
  return normalized;
};

const normalizeLevel = (level) => {
  const normalized = String(level || 'class').trim().toLowerCase();
  if (!VALID_LEVELS.has(normalized)) {
    throw new AppError({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'level must be class, type, or item'
    });
  }
  return normalized;
};

const normalizePagination = ({ page, pageSize }) => ({
  page: normalizePositiveInteger(page, 'page', { minimum: 1, maximum: 100000 }) || 1,
  page_size: normalizePositiveInteger(pageSize, 'page_size') || 20
});

const toRoundedRate = (numerator, denominator) => {
  const resolvedNumerator = Number(numerator || 0);
  const resolvedDenominator = Number(denominator || 0);
  if (!Number.isFinite(resolvedDenominator) || resolvedDenominator <= 0) {
    return null;
  }
  return Number((resolvedNumerator / resolvedDenominator).toFixed(4));
};

const enrichBreakdownItems = (items, totalAmount) => {
  const denominator = Number(totalAmount || 0);
  return items.map((item) => ({
    ...item,
    share_ratio: denominator > 0 && Number.isFinite(Number(item.amount_total_yuan))
      ? Number((Number(item.amount_total_yuan) / denominator).toFixed(4))
      : null
  }));
};

const assertDepartmentReadable = async ({ departmentId, scopeFilter, scopeMeta }) => {
  if (!departmentId) {
    return;
  }

  if (scopeMeta?.isAdminLike) {
    return;
  }

  if (scopeFilter?.department_id && String(scopeFilter.department_id) !== String(departmentId)) {
    throw new AppError({
      statusCode: 403,
      code: 'FORBIDDEN',
      message: 'No permission to access this department dashboard'
    });
  }
};

const assertUnitReadable = async ({ unitId, scopeFilter, scopeMeta }) => {
  if (!unitId) {
    return;
  }

  if (scopeMeta?.isAdminLike) {
    return;
  }

  if (scopeAllowsUnit(scopeFilter, unitId)) {
    return;
  }

  const hasExplicitUnitScope = Boolean(scopeFilter?.unit_id)
    || (Array.isArray(scopeFilter?.unit_ids) && scopeFilter.unit_ids.length > 0);

  if (!hasExplicitUnitScope && scopeFilter?.department_id) {
    const unit = await dashboardRepository.getUnitById(unitId);
    if (unit && String(unit.department_id) === String(scopeFilter.department_id)) {
      return;
    }
  }

  throw new AppError({
    statusCode: 403,
    code: 'FORBIDDEN',
    message: 'No permission to access this unit dashboard'
  });
};

const resolveYear = async ({ year, reportType, departmentId = null, unitId = null, scopeFilter = null }) => {
  const parsedYear = normalizeYear(year);
  if (parsedYear !== null) {
    return parsedYear;
  }

  const years = await dashboardRepository.listYears({
    reportType,
    departmentId,
    unitId,
    scopeFilter
  });
  return years[0] || CURRENT_YEAR;
};

const buildTrendSeries = async ({ year, reportType, departmentId = null, unitId = null, scopeFilter = null, metricCodes = DASHBOARD_TREND_METRICS }) => {
  const yearTo = year;
  const yearFrom = Math.max(1900, year - 4);

  const series = await Promise.all(
    metricCodes.map(async (metricCode) => ({
      metric_code: metricCode,
      metric_name: VALID_METRIC_CODES.get(metricCode) || metricCode,
      points: await dashboardRepository.getTrends({
        metricCode,
        reportType,
        yearFrom,
        yearTo,
        departmentId,
        unitId,
        scopeFilter
      })
    }))
  );

  return series;
};

const getYears = async ({ reportType, departmentId = null, unitId = null, scopeFilter = null }) => {
  const resolvedReportType = reportType ? normalizeReportType(reportType) : null;

  return readCached(
    'dashboard:years',
    {
      report_type: resolvedReportType,
      department_id: departmentId || null,
      unit_id: unitId || null,
      scope: normalizeScopeKey(scopeFilter)
    },
    async () => ({
      report_type: resolvedReportType,
      years: await dashboardRepository.listYears({
        reportType: resolvedReportType,
        departmentId,
        unitId,
        scopeFilter
      })
    })
  );
};

const getOverview = async ({
  year,
  reportType,
  departmentId = null,
  unitId = null,
  scopeFilter = null,
  scopeMeta = null
}) => {
  const resolvedReportType = normalizeReportType(reportType);
  await assertDepartmentReadable({ departmentId, scopeFilter, scopeMeta });
  await assertUnitReadable({ unitId, scopeFilter, scopeMeta });
  const resolvedYear = await resolveYear({ year, reportType: resolvedReportType, departmentId, unitId, scopeFilter });

  return readCached(
    'dashboard:overview',
    {
      year: resolvedYear,
      report_type: resolvedReportType,
      department_id: departmentId || null,
      unit_id: unitId || null,
      scope: normalizeScopeKey(scopeFilter)
    },
    async () => {
      const [summary, coverage, departments, units, missingUnits] = await Promise.all([
        dashboardRepository.getAggregateSummary({
          year: resolvedYear,
          reportType: resolvedReportType,
          departmentId,
          unitId,
          scopeFilter
        }),
        dashboardRepository.getCoverageSummary({
          year: resolvedYear,
          reportType: resolvedReportType,
          departmentId,
          unitId,
          scopeFilter
        }),
        dashboardRepository.listDepartments({
          year: resolvedYear,
          reportType: resolvedReportType,
          scopeFilter,
          sortBy: 'budget_expenditure_total',
          page: 1,
          pageSize: 8
        }),
        dashboardRepository.listUnits({
          year: resolvedYear,
          reportType: resolvedReportType,
          departmentId,
          scopeFilter,
          sortBy: 'budget_expenditure_total',
          page: 1,
          pageSize: 8
        }),
        dashboardRepository.listMissingUnits({
          year: resolvedYear,
          reportType: resolvedReportType,
          departmentId,
          unitId,
          scopeFilter,
          limit: 10
        })
      ]);

      return {
        filters: {
          year: resolvedYear,
          report_type: resolvedReportType,
          department_id: departmentId || null,
          unit_id: unitId || null
        },
        summary: {
          ...summary,
          ...coverage,
          completion_rate: toRoundedRate(coverage.submitted_unit_count, coverage.expected_unit_count)
        },
        rankings: {
          departments: departments.items,
          units: units.items
        },
        missing_units: missingUnits
      };
    }
  );
};

const getDepartments = async ({
  year,
  reportType,
  q = null,
  sortBy = 'budget_expenditure_total',
  sortDirection = 'desc',
  page,
  pageSize,
  scopeFilter = null
}) => {
  const resolvedReportType = normalizeReportType(reportType);
  const resolvedYear = await resolveYear({ year, reportType: resolvedReportType, scopeFilter });
  const pagination = normalizePagination({ page, pageSize });

  return readCached(
    'dashboard:departments',
    {
      year: resolvedYear,
      report_type: resolvedReportType,
      q: q || null,
      sort_by: sortBy,
      sort_direction: sortDirection,
      ...pagination,
      scope: normalizeScopeKey(scopeFilter)
    },
    async () => ({
      filters: {
        year: resolvedYear,
        report_type: resolvedReportType,
        q: q || null,
        sort_by: sortBy,
        sort_direction: sortDirection
      },
      pagination,
      ...(await dashboardRepository.listDepartments({
        year: resolvedYear,
        reportType: resolvedReportType,
        scopeFilter,
        q,
        sortBy,
        sortDirection,
        page: pagination.page,
        pageSize: pagination.page_size
      }))
    })
  );
};

const getDepartmentDetail = async ({
  departmentId,
  year,
  reportType,
  scopeFilter = null,
  scopeMeta = null
}) => {
  if (!departmentId) {
    throw new AppError({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'departmentId is required'
    });
  }

  await assertDepartmentReadable({ departmentId, scopeFilter, scopeMeta });
  const department = await dashboardRepository.getDepartmentById(departmentId);
  if (!department) {
    throw new AppError({
      statusCode: 404,
      code: 'NOT_FOUND',
      message: 'Department not found'
    });
  }

  const resolvedReportType = normalizeReportType(reportType);
  const resolvedYear = await resolveYear({ year, reportType: resolvedReportType, departmentId, scopeFilter });

  return readCached(
    'dashboard:department-detail',
    {
      department_id: departmentId,
      year: resolvedYear,
      report_type: resolvedReportType,
      scope: normalizeScopeKey(scopeFilter)
    },
    async () => {
      const [summary, coverage, units, subjects, missingUnits, trends] = await Promise.all([
        dashboardRepository.getAggregateSummary({
          year: resolvedYear,
          reportType: resolvedReportType,
          departmentId,
          scopeFilter
        }),
        dashboardRepository.getCoverageSummary({
          year: resolvedYear,
          reportType: resolvedReportType,
          departmentId,
          scopeFilter
        }),
        dashboardRepository.listUnits({
          year: resolvedYear,
          reportType: resolvedReportType,
          departmentId,
          scopeFilter,
          sortBy: 'budget_expenditure_total',
          page: 1,
          pageSize: 12
        }),
        dashboardRepository.getSubjectBreakdown({
          year: resolvedYear,
          reportType: resolvedReportType,
          departmentId,
          scopeFilter,
          level: 'class',
          page: 1,
          pageSize: 10
        }),
        dashboardRepository.listMissingUnits({
          year: resolvedYear,
          reportType: resolvedReportType,
          departmentId,
          scopeFilter,
          limit: 10
        }),
        buildTrendSeries({
          year: resolvedYear,
          reportType: resolvedReportType,
          departmentId,
          scopeFilter
        })
      ]);

      return {
        filters: {
          year: resolvedYear,
          report_type: resolvedReportType
        },
        department: {
          id: department.id,
          code: department.code,
          name: department.name
        },
        summary: {
          ...summary,
          ...coverage,
          completion_rate: toRoundedRate(coverage.submitted_unit_count, coverage.expected_unit_count)
        },
        units: units.items,
        subjects: enrichBreakdownItems(subjects.items, subjects.total_amount_yuan),
        missing_units: missingUnits,
        trends
      };
    }
  );
};

const getUnits = async ({
  year,
  reportType,
  departmentId = null,
  q = null,
  sortBy = 'budget_expenditure_total',
  sortDirection = 'desc',
  page,
  pageSize,
  scopeFilter = null,
  scopeMeta = null
}) => {
  await assertDepartmentReadable({ departmentId, scopeFilter, scopeMeta });
  const resolvedReportType = normalizeReportType(reportType);
  const resolvedYear = await resolveYear({ year, reportType: resolvedReportType, departmentId, scopeFilter });
  const pagination = normalizePagination({ page, pageSize });

  return readCached(
    'dashboard:units',
    {
      year: resolvedYear,
      report_type: resolvedReportType,
      department_id: departmentId || null,
      q: q || null,
      sort_by: sortBy,
      sort_direction: sortDirection,
      ...pagination,
      scope: normalizeScopeKey(scopeFilter)
    },
    async () => ({
      filters: {
        year: resolvedYear,
        report_type: resolvedReportType,
        department_id: departmentId || null,
        q: q || null,
        sort_by: sortBy,
        sort_direction: sortDirection
      },
      pagination,
      ...(await dashboardRepository.listUnits({
        year: resolvedYear,
        reportType: resolvedReportType,
        departmentId,
        scopeFilter,
        q,
        sortBy,
        sortDirection,
        page: pagination.page,
        pageSize: pagination.page_size
      }))
    })
  );
};

const getUnitDetail = async ({
  unitId,
  year,
  reportType,
  scopeFilter = null,
  scopeMeta = null
}) => {
  if (!unitId) {
    throw new AppError({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'unitId is required'
    });
  }

  await assertUnitReadable({ unitId, scopeFilter, scopeMeta });
  const unit = await dashboardRepository.getUnitById(unitId);
  if (!unit) {
    throw new AppError({
      statusCode: 404,
      code: 'NOT_FOUND',
      message: 'Unit not found'
    });
  }

  const resolvedReportType = normalizeReportType(reportType);
  const resolvedYear = await resolveYear({
    year,
    reportType: resolvedReportType,
    departmentId: unit.department_id,
    unitId,
    scopeFilter
  });

  return readCached(
    'dashboard:unit-detail',
    {
      unit_id: unitId,
      year: resolvedYear,
      report_type: resolvedReportType,
      scope: normalizeScopeKey(scopeFilter)
    },
    async () => {
      const [summary, subjects, trends] = await Promise.all([
        dashboardRepository.getAggregateSummary({
          year: resolvedYear,
          reportType: resolvedReportType,
          departmentId: unit.department_id,
          unitId,
          scopeFilter
        }),
        dashboardRepository.getSubjectBreakdown({
          year: resolvedYear,
          reportType: resolvedReportType,
          departmentId: unit.department_id,
          unitId,
          scopeFilter,
          level: 'item',
          page: 1,
          pageSize: 10
        }),
        buildTrendSeries({
          year: resolvedYear,
          reportType: resolvedReportType,
          departmentId: unit.department_id,
          unitId,
          scopeFilter
        })
      ]);

      return {
        filters: {
          year: resolvedYear,
          report_type: resolvedReportType
        },
        unit: {
          id: unit.id,
          code: unit.code,
          name: unit.name,
          department_id: unit.department_id,
          department_code: unit.department_code,
          department_name: unit.department_name
        },
        summary,
        subjects: enrichBreakdownItems(subjects.items, subjects.total_amount_yuan),
        trends
      };
    }
  );
};

const getTrends = async ({
  metricCode,
  reportType,
  yearFrom = null,
  yearTo = null,
  departmentId = null,
  unitId = null,
  scopeFilter = null,
  scopeMeta = null
}) => {
  const resolvedMetricCode = normalizeMetricCode(metricCode);
  const resolvedReportType = normalizeReportType(reportType);
  const normalizedTrendRange = normalizeTrendRange(yearFrom, yearTo);

  await assertDepartmentReadable({ departmentId, scopeFilter, scopeMeta });
  await assertUnitReadable({ unitId, scopeFilter, scopeMeta });

  return readCached(
    'dashboard:trends',
    {
      metric_code: resolvedMetricCode,
      report_type: resolvedReportType,
      year_from: normalizedTrendRange.yearFrom,
      year_to: normalizedTrendRange.yearTo,
      department_id: departmentId || null,
      unit_id: unitId || null,
      scope: normalizeScopeKey(scopeFilter)
    },
    async () => ({
      metric_code: resolvedMetricCode,
      metric_name: VALID_METRIC_CODES.get(resolvedMetricCode),
      report_type: resolvedReportType,
      points: await dashboardRepository.getTrends({
        metricCode: resolvedMetricCode,
        reportType: resolvedReportType,
        yearFrom: normalizedTrendRange.yearFrom,
        yearTo: normalizedTrendRange.yearTo,
        departmentId,
        unitId,
        scopeFilter
      })
    })
  );
};

const getSubjectBreakdown = async ({
  year,
  reportType,
  departmentId = null,
  unitId = null,
  tableKey = null,
  level = 'class',
  page,
  pageSize,
  scopeFilter = null,
  scopeMeta = null
}) => {
  const resolvedReportType = normalizeReportType(reportType);
  const resolvedLevel = normalizeLevel(level);
  const resolvedYear = await resolveYear({ year, reportType: resolvedReportType, departmentId, unitId, scopeFilter });
  const pagination = normalizePagination({ page, pageSize });

  await assertDepartmentReadable({ departmentId, scopeFilter, scopeMeta });
  await assertUnitReadable({ unitId, scopeFilter, scopeMeta });

  return readCached(
    'dashboard:subject-breakdown',
    {
      year: resolvedYear,
      report_type: resolvedReportType,
      department_id: departmentId || null,
      unit_id: unitId || null,
      table_key: tableKey || null,
      level: resolvedLevel,
      ...pagination,
      scope: normalizeScopeKey(scopeFilter)
    },
    async () => {
      const payload = await dashboardRepository.getSubjectBreakdown({
        year: resolvedYear,
        reportType: resolvedReportType,
        departmentId,
        unitId,
        tableKey,
        level: resolvedLevel,
        scopeFilter,
        page: pagination.page,
        pageSize: pagination.page_size
      });

      return {
        filters: {
          year: resolvedYear,
          report_type: resolvedReportType,
          department_id: departmentId || null,
          unit_id: unitId || null,
          table_key: tableKey || null,
          level: resolvedLevel
        },
        pagination,
        total: payload.total,
        total_amount_yuan: payload.total_amount_yuan,
        items: enrichBreakdownItems(payload.items, payload.total_amount_yuan)
      };
    }
  );
};

module.exports = {
  clearDashboardCache: () => cacheStore.clear(),
  getDepartmentDetail,
  getDepartments,
  getOverview,
  getSubjectBreakdown,
  getTrends,
  getUnitDetail,
  getUnits,
  getYears
};
