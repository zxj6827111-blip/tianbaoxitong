const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const db = require('../db');
const { AppError } = require('../errors');
const logger = require('./logger');
const { layoutRevision } = require('./budgetPublicLayout');
const { loadBudgetDraft, verifyBudgetSource } = require('./budgetWorkflow');
const { renderExcel, resolveTemplatePath } = require('./reportExcelService');
const { renderPdfFromExcel } = require('./excelPdfService');
const { validatePdfOutput } = require('./pdfPreflightService');
const { getReportFilePath } = require('./reportStorage');

const parsePositiveInt = (value, fallback) => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

const REPORT_GEN_MAX_CONCURRENCY = parsePositiveInt(process.env.REPORT_GENERATION_CONCURRENCY, 2);
const REPORT_GEN_WAIT_TIMEOUT_MS = parsePositiveInt(process.env.REPORT_GENERATION_QUEUE_TIMEOUT_MS, 180000);
const REPORT_GEN_WAIT_POLL_MS = parsePositiveInt(process.env.REPORT_GENERATION_QUEUE_POLL_MS, 200);
const REPORT_GEN_LOCK_NAMESPACE = 62001;
const REPORT_GEN_METRICS_SAMPLE_LIMIT = parsePositiveInt(process.env.REPORT_GENERATION_METRICS_SAMPLE_LIMIT, 500);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const generationMetrics = {
  totals: {
    jobs: 0,
    success: 0,
    failed: 0,
    timeout: 0
  },
  queue: {
    waiting_now: 0,
    waiting_peak: 0,
    running_now: 0,
    running_peak: 0,
    wait_ms_samples: []
  },
  duration_ms_samples: [],
  by_operation: {},
  last_error: null
};

const ensureOperationMetric = (operation) => {
  const op = String(operation || 'unknown');
  if (!generationMetrics.by_operation[op]) {
    generationMetrics.by_operation[op] = {
      enqueued: 0,
      jobs: 0,
      success: 0,
      failed: 0,
      timeout: 0,
      wait_ms_samples: [],
      duration_ms_samples: []
    };
  }
  return generationMetrics.by_operation[op];
};

const pushMetricSample = (arr, value) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return;
  arr.push(parsed);
  if (arr.length > REPORT_GEN_METRICS_SAMPLE_LIMIT) {
    arr.shift();
  }
};

const averageMetric = (arr) => {
  if (!Array.isArray(arr) || arr.length === 0) return 0;
  const sum = arr.reduce((acc, item) => acc + Number(item || 0), 0);
  return Number((sum / arr.length).toFixed(2));
};

const markLastError = (operation, error) => {
  generationMetrics.last_error = {
    at: new Date().toISOString(),
    operation: String(operation || 'unknown'),
    code: error?.code || error?.name || 'UNKNOWN_ERROR',
    message: String(error?.message || 'Unknown error')
  };
};

const recordQueueEnqueue = (operation) => {
  const opMetric = ensureOperationMetric(operation);
  opMetric.enqueued += 1;

  generationMetrics.queue.waiting_now += 1;
  if (generationMetrics.queue.waiting_now > generationMetrics.queue.waiting_peak) {
    generationMetrics.queue.waiting_peak = generationMetrics.queue.waiting_now;
  }
};

const recordQueueDequeueToRun = (operation, waitMs) => {
  const opMetric = ensureOperationMetric(operation);

  generationMetrics.queue.waiting_now = Math.max(0, generationMetrics.queue.waiting_now - 1);
  generationMetrics.queue.running_now += 1;
  if (generationMetrics.queue.running_now > generationMetrics.queue.running_peak) {
    generationMetrics.queue.running_peak = generationMetrics.queue.running_now;
  }

  generationMetrics.totals.jobs += 1;
  opMetric.jobs += 1;

  pushMetricSample(generationMetrics.queue.wait_ms_samples, waitMs);
  pushMetricSample(opMetric.wait_ms_samples, waitMs);
};

const recordQueueTimeout = (operation, waitMs, error) => {
  const opMetric = ensureOperationMetric(operation);

  generationMetrics.queue.waiting_now = Math.max(0, generationMetrics.queue.waiting_now - 1);
  generationMetrics.totals.jobs += 1;
  generationMetrics.totals.failed += 1;
  generationMetrics.totals.timeout += 1;

  opMetric.jobs += 1;
  opMetric.failed += 1;
  opMetric.timeout += 1;

  pushMetricSample(generationMetrics.queue.wait_ms_samples, waitMs);
  pushMetricSample(opMetric.wait_ms_samples, waitMs);
  markLastError(operation, error);
};

const recordQueueAbort = (operation, waitMs, error) => {
  const opMetric = ensureOperationMetric(operation);

  generationMetrics.queue.waiting_now = Math.max(0, generationMetrics.queue.waiting_now - 1);
  generationMetrics.totals.jobs += 1;
  generationMetrics.totals.failed += 1;
  opMetric.jobs += 1;
  opMetric.failed += 1;

  pushMetricSample(generationMetrics.queue.wait_ms_samples, waitMs);
  pushMetricSample(opMetric.wait_ms_samples, waitMs);
  markLastError(operation, error);
};

const recordRunSuccess = (operation, durationMs) => {
  const opMetric = ensureOperationMetric(operation);

  generationMetrics.queue.running_now = Math.max(0, generationMetrics.queue.running_now - 1);
  generationMetrics.totals.success += 1;
  opMetric.success += 1;

  pushMetricSample(generationMetrics.duration_ms_samples, durationMs);
  pushMetricSample(opMetric.duration_ms_samples, durationMs);
};

const recordRunFailure = (operation, durationMs, error) => {
  const opMetric = ensureOperationMetric(operation);

  generationMetrics.queue.running_now = Math.max(0, generationMetrics.queue.running_now - 1);
  generationMetrics.totals.failed += 1;
  opMetric.failed += 1;

  pushMetricSample(generationMetrics.duration_ms_samples, durationMs);
  pushMetricSample(opMetric.duration_ms_samples, durationMs);
  markLastError(operation, error);
};

const computeSnapshotHash = (values) => {
  const payload = JSON.stringify(values);
  return crypto.createHash('sha256').update(Buffer.from(payload, 'utf8')).digest('hex');
};

const tryAcquireGenerationSlot = async () => {
  const client = await db.getClient();
  try {
    for (let slot = 1; slot <= REPORT_GEN_MAX_CONCURRENCY; slot += 1) {
      const result = await client.query(
        'SELECT pg_try_advisory_lock($1, $2) AS locked',
        [REPORT_GEN_LOCK_NAMESPACE, slot]
      );
      if (result.rows[0]?.locked) {
        return { client, slot };
      }
    }
  } catch (error) {
    client.release();
    throw error;
  }

  client.release();
  return null;
};

const releaseGenerationSlot = async (lock) => {
  if (!lock || !lock.client) return;

  try {
    await lock.client.query(
      'SELECT pg_advisory_unlock($1, $2)',
      [REPORT_GEN_LOCK_NAMESPACE, lock.slot]
    );
  } catch {
    // Ignore advisory unlock failure and still release connection.
  } finally {
    lock.client.release();
  }
};

const withGenerationSlot = async (taskFn, options = {}) => {
  const operation = String(options.operation || 'unknown');
  const queuedAt = Date.now();
  const deadline = queuedAt + REPORT_GEN_WAIT_TIMEOUT_MS;
  let movedToRunning = false;

  recordQueueEnqueue(operation);

  try {
    while (Date.now() < deadline) {
      const lock = await tryAcquireGenerationSlot();
      if (lock) {
        const waitMs = Date.now() - queuedAt;
        recordQueueDequeueToRun(operation, waitMs);
        movedToRunning = true;

        const runStartedAt = Date.now();
        try {
          const result = await taskFn();
          recordRunSuccess(operation, Date.now() - runStartedAt);
          return result;
        } catch (error) {
          recordRunFailure(operation, Date.now() - runStartedAt, error);
          throw error;
        } finally {
          await releaseGenerationSlot(lock);
        }
      }

      await sleep(REPORT_GEN_WAIT_POLL_MS);
    }

    const timeoutError = new AppError({
      statusCode: 429,
      code: 'REPORT_GENERATION_BUSY',
      message: 'Report generation queue is busy. Please retry shortly.'
    });
    recordQueueTimeout(operation, Date.now() - queuedAt, timeoutError);
    throw timeoutError;
  } catch (error) {
    if (!movedToRunning && error?.code !== 'REPORT_GENERATION_BUSY') {
      recordQueueAbort(operation, Date.now() - queuedAt, error);
    }
    throw error;
  }
};

const invalid = (message, code = 'PREVIEW_STALE') => {
  throw new AppError({ statusCode: 409, code, message });
};
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const batchPaths = id => ({
  excelPath: getReportFilePath({ reportVersionId: 'budget_' + id, suffix: 'report.xlsx' }),
  pdfPath: getReportFilePath({ reportVersionId: 'budget_' + id, suffix: 'report.pdf' })
});
const snapshotFor = async (draft, client) => {
  if (!draft.source_identity || draft.stage !== 'BUDGET' || draft.source_identity.category !== 'BUDGET') {
    invalid('旧草稿没有完整原件核验信息，请重新上传本年度预算查询表。历史正式文件仍可下载。', 'SOURCE_VERIFICATION_REQUIRED');
  }
  const { values, issues } = await loadBudgetDraft(draft, client);
  if (issues.length) invalid(issues[0].message, 'FATAL_VALIDATION');
  const sourcePath = await verifyBudgetSource(draft, values, client);
  const templateSha = digest(await fs.readFile(resolveTemplatePath(draft.caliber)));
  const snapshotHash = computeSnapshotHash({
    draftId: draft.id, uploadId: draft.upload_id, unitId: draft.unit_id, departmentId: draft.department_id,
    year: draft.year, caliber: draft.caliber, template: draft.template_version, templateSha,
    sourceSha: draft.file_hash, layoutRevision, issuerName: draft.unit_name, values
  });
  return { sourcePath, templateSha, snapshotHash, values };
};

async function readBatch(row) {
  const { pdfPath, excelPath } = batchPaths(row.id);
  const [pdf, excel] = await Promise.all([fs.readFile(pdfPath), fs.readFile(excelPath)])
    .catch(() => invalid('批次文件缺失，请重新生成预览。', 'PREVIEW_INCOMPLETE'));
  if (digest(pdf) !== row.pdf_sha || digest(excel) !== row.excel_sha) {
    invalid('预览批次文件校验不一致，请重新生成预览。', 'PREVIEW_CHANGED');
  }
  return { pdf, excel, pdfPath, excelPath };
}

async function getPreviewBatch({ draft, userId, previewId }, client = db) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(previewId || '')) {
    invalid('请先生成并核对当前版本的预览。', 'PREVIEW_REQUIRED');
  }
  const { rows } = await client.query(`SELECT p.* FROM budget_preview p JOIN report_draft d ON d.id=p.draft_id
    WHERE p.id=$1 AND p.draft_id=$2 AND p.user_id=$3 AND p.revision=d.updated_at AND p.confirmed_version IS NULL`,
  [previewId, draft.id, userId]);
  if (!rows[0]) invalid('该预览不属于当前账号和草稿版本，或已确认。请刷新并重新预览。');
  return rows[0];
}

async function generateReportPreview({ draft, userId }) {
  const previewId = crypto.randomUUID();
  const { excelPath, pdfPath } = batchPaths(previewId);
  const reportVersionId = 'budget_' + previewId;
  const { values, templateSha, snapshotHash, sourcePath } = await snapshotFor(draft, db);
  let writingManifest = false;
  try {
    const { preflight, pdfSha, excelSha } = await withGenerationSlot(async () => {
      const identity = { year: draft.year, caliber: draft.caliber, unitName: draft.unit_name, departmentName: draft.department_name };
      const excel = await renderExcel({ ...identity, values, reportVersionId, draftSnapshotHash: snapshotHash, sourcePath,
        expectedSourceSha: draft.file_hash, suffix: 'report.xlsx' });
      if (excel.excelPath !== excelPath || excel.templateSha !== templateSha) invalid('模板已更新，请重新生成预览。');
      const pdf = await renderPdfFromExcel({ excelPath, reportVersionId, suffix: 'report.pdf' });
      if (pdf.pdfPath !== pdfPath) invalid('预览批次不一致。');
      const preflight = await validatePdfOutput({ pdfPath, excelPath, ...identity });
      await readBatch({ id: previewId, pdf_sha: pdf.pdfSha, excel_sha: excel.excelSha });
      return { preflight, pdfSha: pdf.pdfSha, excelSha: excel.excelSha };
    }, { operation: 'preview' });
    writingManifest = true;
    const saved = await db.query(`INSERT INTO budget_preview
      (id,draft_id,user_id,revision,snapshot_hash,template_sha,source_sha,pdf_sha,excel_sha)
      SELECT $1,id,$2,updated_at,$3,$4,$5,$6,$7 FROM report_draft
      WHERE id=$8 AND date_trunc('milliseconds',updated_at)=$9::timestamptz`,
    [previewId, userId, snapshotHash, templateSha, draft.file_hash, pdfSha, excelSha, draft.id, draft.updated_at]);
    if (!saved.rowCount) {
      writingManifest = false;
      invalid('生成时草稿已变化，请刷新后重新核对。', 'STALE_DRAFT');
    }
    return { previewId, preflight, snapshotHash, templateSha, pdfSha, excelSha };
  } catch (err) {
    if (!writingManifest) await Promise.all([excelPath, pdfPath].map(file => fs.unlink(file).catch(() => {})));
    throw err;
  }
}

// The caller owns the transaction and holds a lock on the submitted draft.
// Only the already reviewed pair is promoted: there is no second render.
async function generateReportVersion({ draft, userId, previewId }, client) {
  const row = await getPreviewBatch({ draft, userId, previewId }, client);
  const { snapshotHash, templateSha, values } = await snapshotFor(draft, client);
  if (row.template_sha !== templateSha || row.source_sha !== draft.file_hash || row.snapshot_hash !== snapshotHash) {
    invalid('原件、模板或补录已变化，请刷新后重新预览。');
  }
  const { pdfPath, excelPath } = await readBatch(row);
  const provenance = {
    layout_revision: layoutRevision, preview_id: row.id, source_id: draft.upload_id, source_sha256: row.source_sha,
    template_sha256: row.template_sha, year: draft.year, caliber: draft.caliber, name: draft.unit_name
  };
  // Preserve attribution at freeze, never expose internal evidence notes in a
  // downloaded report or receipt. Hashes are commitments, not source verification.
  const { citation, ...reference } = values.prior_reference;
  provenance.prior_budget = reference;
  if (reference.mode === 'uploaded') provenance.prior_budget.source_sha256 = citation.slice(-64);
  provenance.manual_source_hashes = Object.fromEntries(Object.entries(values.manual_inputs)
    .filter(([key, row]) => key.endsWith('_source') && row.value_text && (key !== 'prior_source' || reference.mode === 'manual'))
    .map(([key, row]) => [key, digest(row.value_text)]));
  const { rows } = await client.query(`INSERT INTO report_version
    (draft_id,version_no,generated_at,template_version,draft_snapshot_hash,is_frozen,created_by,
     pdf_path,pdf_sha256,excel_path,excel_sha256,provenance_summary)
    SELECT $1,COALESCE(max(version_no),0)+1,now(),$2,$3,true,$4,$5,$6,$7,$8,$9
    FROM report_version WHERE draft_id=$1 RETURNING id`,
  [draft.id, draft.template_version, snapshotHash, userId, pdfPath, row.pdf_sha, excelPath, row.excel_sha, JSON.stringify(provenance)]);
  const linked = await client.query('UPDATE budget_preview SET confirmed_version=$1 WHERE id=$2 AND confirmed_version IS NULL',
    [rows[0].id, previewId]);
  if (!linked.rowCount) invalid('批次已确认，请刷新后查看正式版本。');
  return { reportVersionId: rows[0].id, draftSnapshotHash: snapshotHash, ...provenance };
}

async function readPreview(params) {
  const row = await getPreviewBatch(params);
  return readBatch(row);
}

const getReportVersion = async (reportVersionId) => {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(reportVersionId)) {
    throw new AppError({ statusCode: 400, code: 'INVALID_REPORT_ID', message: '请指定有效的报告版本编号。' });
  }
  const result = await db.query(
    `SELECT id, draft_id, template_version, draft_snapshot_hash, pdf_path, pdf_sha256,
            excel_path, excel_sha256, is_frozen
     FROM report_version
     WHERE id = $1`,
    [reportVersionId]
  );
  return result.rows[0];
};

const getGlobalRunningLockCount = async () => {
  try {
    const result = await db.query(
      `SELECT COUNT(*)::int AS count
       FROM pg_locks
       WHERE locktype = 'advisory'
         AND classid = $1
         AND objid BETWEEN 1 AND $2
         AND granted = true`,
      [REPORT_GEN_LOCK_NAMESPACE, REPORT_GEN_MAX_CONCURRENCY]
    );
    return Number(result.rows[0]?.count || 0);
  } catch (error) {
    logger.warn('report_generation_metrics_pg_locks_query_failed', { error });
    return null;
  }
};

const toFailureRate = (failed, total) => {
  if (!total) return 0;
  return Number((failed / total).toFixed(4));
};

const getReportGenerationMetrics = async () => {
  const globalRunning = await getGlobalRunningLockCount();

  const byOperation = Object.fromEntries(
    Object.entries(generationMetrics.by_operation).map(([operation, metric]) => ([
      operation,
      {
        enqueued: metric.enqueued,
        jobs: metric.jobs,
        success: metric.success,
        failed: metric.failed,
        timeout: metric.timeout,
        failure_rate: toFailureRate(metric.failed, metric.jobs),
        avg_wait_ms: averageMetric(metric.wait_ms_samples),
        avg_duration_ms: averageMetric(metric.duration_ms_samples)
      }
    ]))
  );

  return {
    config: {
      concurrency_limit: REPORT_GEN_MAX_CONCURRENCY,
      queue_timeout_ms: REPORT_GEN_WAIT_TIMEOUT_MS,
      queue_poll_ms: REPORT_GEN_WAIT_POLL_MS
    },
    queue: {
      waiting_now_local: generationMetrics.queue.waiting_now,
      waiting_peak_local: generationMetrics.queue.waiting_peak,
      running_now_local: generationMetrics.queue.running_now,
      running_peak_local: generationMetrics.queue.running_peak,
      running_now_global: globalRunning
    },
    totals: {
      jobs: generationMetrics.totals.jobs,
      success: generationMetrics.totals.success,
      failed: generationMetrics.totals.failed,
      timeout: generationMetrics.totals.timeout,
      failure_rate: toFailureRate(generationMetrics.totals.failed, generationMetrics.totals.jobs),
      avg_wait_ms: averageMetric(generationMetrics.queue.wait_ms_samples),
      avg_duration_ms: averageMetric(generationMetrics.duration_ms_samples)
    },
    by_operation: byOperation,
    last_error: generationMetrics.last_error
  };
};

module.exports = {
  generateReportVersion,
  getReportVersion,
  computeSnapshotHash,
  generateReportPreview,
  readPreview,
  getReportGenerationMetrics
};
