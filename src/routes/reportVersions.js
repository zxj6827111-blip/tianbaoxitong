const crypto = require('node:crypto');
const express = require('express');
const fs = require('node:fs/promises');
const path = require('node:path');
const { AppError } = require('../errors');
const { requireAuth } = require('../middleware/auth');
const { getReportVersion } = require('../services/reportService');
const { reportDir } = require('../services/reportStorage');
const { getDraftOrThrow } = require('../services/validationEngine');

const router = express.Router();

const isPathInside = (targetPath, parentDir) => {
  const normalizedTarget = path.resolve(targetPath);
  const normalizedParent = path.resolve(parentDir);
  const rel = path.relative(normalizedParent, normalizedTarget);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
};

const sendFileOr404 = async (res, filePath, checksum, contentType, filename) => {
  if (!filePath) {
    throw new AppError({
      statusCode: 404,
      code: 'FILE_NOT_FOUND',
      message: 'Report file not found'
    });
  }

  const resolved = path.resolve(filePath);
  if (!isPathInside(resolved, reportDir)) {
    throw new AppError({
      statusCode: 404,
      code: 'FILE_NOT_FOUND',
      message: 'Report file not found'
    });
  }

  const bytes = await fs.readFile(resolved).catch(() => null);
  if (!bytes) throw new AppError({ statusCode: 404, code: 'FILE_NOT_FOUND', message: '正式文件缺失。' });
  if (checksum && crypto.createHash('sha256').update(bytes).digest('hex') !== checksum) {
    throw new AppError({ statusCode: 409, code: 'REPORT_CHANGED', message: '文件与正式版本的校验值不一致，已停止下载。' });
  }
  res.set('Cache-Control', 'private, no-store');
  res.setHeader('Content-Type', contentType);
  res.attachment(filename);
  res.send(bytes);
};

const ensureReportAccess = async (reportVersion, user) => {
  const draft = await getDraftOrThrow(reportVersion.draft_id, user);
  if (draft.budget_department_id && (!reportVersion.is_frozen || !reportVersion.pdf_sha256 || !reportVersion.excel_sha256)) {
    throw new AppError({ statusCode: 409, code: 'REPORT_NOT_FROZEN', message: '仅可下载已正式确认且校验值完整的部门预算版本。' });
  }
};

router.get('/:id/download/pdf', requireAuth, async (req, res, next) => {
  try {
    const reportVersion = await getReportVersion(req.params.id);
    if (!reportVersion) {
      throw new AppError({
        statusCode: 404,
        code: 'REPORT_VERSION_NOT_FOUND',
        message: 'Report version not found'
      });
    }
    await ensureReportAccess(reportVersion, req.user);
    return await sendFileOr404(res, reportVersion.pdf_path, reportVersion.pdf_sha256, 'application/pdf', 'report.pdf');
  } catch (error) {
    return next(error);
  }
});

router.get('/:id/download/excel', requireAuth, async (req, res, next) => {
  try {
    const reportVersion = await getReportVersion(req.params.id);
    if (!reportVersion) {
      throw new AppError({
        statusCode: 404,
        code: 'REPORT_VERSION_NOT_FOUND',
        message: 'Report version not found'
      });
    }
    await ensureReportAccess(reportVersion, req.user);
    return await sendFileOr404(res, reportVersion.excel_path, reportVersion.excel_sha256, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'report.xlsx');
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
