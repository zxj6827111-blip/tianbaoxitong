const express = require('express');
const { AppError } = require('../errors');
const { requireAuth, requireScope } = require('../middleware/auth');
const dashboardService = require('../services/dashboardService');

const router = express.Router();

const parseOptionalId = (value) => {
  const normalized = String(value || '').trim();
  return normalized || null;
};

const parseOptionalYear = (value, fieldName) => {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1900 || parsed > 3000) {
    throw new AppError({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: `${fieldName} must be a valid integer`
    });
  }
  return parsed;
};

const parseOptionalPositiveInt = (value, fieldName) => {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new AppError({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: `${fieldName} must be a positive integer`
    });
  }
  return parsed;
};

router.get('/years', requireAuth, requireScope(), async (req, res, next) => {
  try {
    const payload = await dashboardService.getYears({
      reportType: req.query.report_type,
      departmentId: parseOptionalId(req.query.department_id),
      unitId: parseOptionalId(req.query.unit_id),
      scopeFilter: req.scopeFilter
    });
    return res.json(payload);
  } catch (error) {
    return next(error);
  }
});

router.get('/overview', requireAuth, requireScope(), async (req, res, next) => {
  try {
    const payload = await dashboardService.getOverview({
      year: parseOptionalYear(req.query.year, 'year'),
      reportType: req.query.report_type,
      departmentId: parseOptionalId(req.query.department_id),
      unitId: parseOptionalId(req.query.unit_id),
      scopeFilter: req.scopeFilter,
      scopeMeta: req.scopeMeta
    });
    return res.json(payload);
  } catch (error) {
    return next(error);
  }
});

router.get('/departments', requireAuth, requireScope(), async (req, res, next) => {
  try {
    const payload = await dashboardService.getDepartments({
      year: parseOptionalYear(req.query.year, 'year'),
      reportType: req.query.report_type,
      q: req.query.q ? String(req.query.q) : null,
      sortBy: req.query.sort_by ? String(req.query.sort_by) : undefined,
      sortDirection: req.query.sort_direction ? String(req.query.sort_direction) : undefined,
      page: parseOptionalPositiveInt(req.query.page, 'page'),
      pageSize: parseOptionalPositiveInt(req.query.page_size, 'page_size'),
      scopeFilter: req.scopeFilter
    });
    return res.json(payload);
  } catch (error) {
    return next(error);
  }
});

router.get('/departments/:departmentId', requireAuth, requireScope(), async (req, res, next) => {
  try {
    const departmentId = parseOptionalId(req.params.departmentId);
    if (!departmentId) {
      throw new AppError({
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'departmentId is required'
      });
    }

    const payload = await dashboardService.getDepartmentDetail({
      departmentId,
      year: parseOptionalYear(req.query.year, 'year'),
      reportType: req.query.report_type,
      scopeFilter: req.scopeFilter,
      scopeMeta: req.scopeMeta
    });
    return res.json(payload);
  } catch (error) {
    return next(error);
  }
});

router.get('/units', requireAuth, requireScope(), async (req, res, next) => {
  try {
    const payload = await dashboardService.getUnits({
      year: parseOptionalYear(req.query.year, 'year'),
      reportType: req.query.report_type,
      departmentId: parseOptionalId(req.query.department_id),
      q: req.query.q ? String(req.query.q) : null,
      sortBy: req.query.sort_by ? String(req.query.sort_by) : undefined,
      sortDirection: req.query.sort_direction ? String(req.query.sort_direction) : undefined,
      page: parseOptionalPositiveInt(req.query.page, 'page'),
      pageSize: parseOptionalPositiveInt(req.query.page_size, 'page_size'),
      scopeFilter: req.scopeFilter,
      scopeMeta: req.scopeMeta
    });
    return res.json(payload);
  } catch (error) {
    return next(error);
  }
});

router.get('/units/:unitId', requireAuth, requireScope(), async (req, res, next) => {
  try {
    const unitId = parseOptionalId(req.params.unitId);
    if (!unitId) {
      throw new AppError({
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'unitId is required'
      });
    }

    const payload = await dashboardService.getUnitDetail({
      unitId,
      year: parseOptionalYear(req.query.year, 'year'),
      reportType: req.query.report_type,
      scopeFilter: req.scopeFilter,
      scopeMeta: req.scopeMeta
    });
    return res.json(payload);
  } catch (error) {
    return next(error);
  }
});

router.get('/trends', requireAuth, requireScope(), async (req, res, next) => {
  try {
    const payload = await dashboardService.getTrends({
      metricCode: req.query.metric_code,
      reportType: req.query.report_type,
      yearFrom: parseOptionalYear(req.query.year_from, 'year_from'),
      yearTo: parseOptionalYear(req.query.year_to, 'year_to'),
      departmentId: parseOptionalId(req.query.department_id),
      unitId: parseOptionalId(req.query.unit_id),
      scopeFilter: req.scopeFilter,
      scopeMeta: req.scopeMeta
    });
    return res.json(payload);
  } catch (error) {
    return next(error);
  }
});

router.get('/subject-breakdown', requireAuth, requireScope(), async (req, res, next) => {
  try {
    const payload = await dashboardService.getSubjectBreakdown({
      year: parseOptionalYear(req.query.year, 'year'),
      reportType: req.query.report_type,
      departmentId: parseOptionalId(req.query.department_id),
      unitId: parseOptionalId(req.query.unit_id),
      tableKey: req.query.table_key ? String(req.query.table_key) : null,
      level: req.query.level ? String(req.query.level) : undefined,
      page: parseOptionalPositiveInt(req.query.page, 'page'),
      pageSize: parseOptionalPositiveInt(req.query.page_size, 'page_size'),
      scopeFilter: req.scopeFilter,
      scopeMeta: req.scopeMeta
    });
    return res.json(payload);
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
