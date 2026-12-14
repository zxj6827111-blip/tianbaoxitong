const express = require('express');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const multer = require('multer');
const db = require('../db');
const { AppError } = require('../errors');
const {
  requireAuth,
  requireRole,
  requireBudgetScope,
  isAdminLike,
  scopeAllowsUnit
} = require('../middleware/auth');
const { parseBudgetWorkbook } = require('../services/excelParser');
const { BUDGET_MAPPING, BUDGET_MAPPING_DEPARTMENT } = require('../services/budgetMapping');
const { ensureUploadDir, getUploadFilePath } = require('../services/uploadStorage');
const { sanitizeManualTextByKey } = require('../services/manualTextSanitizer');

const router = express.Router();
const DEFAULT_MAX_UPLOAD_MB = 20;
const configuredUploadLimitMb = Number(process.env.UPLOAD_MAX_MB || DEFAULT_MAX_UPLOAD_MB);
const maxUploadLimitMb = Number.isFinite(configuredUploadLimitMb) && configuredUploadLimitMb > 0
  ? configuredUploadLimitMb
  : DEFAULT_MAX_UPLOAD_MB;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: Math.floor(maxUploadLimitMb * 1024 * 1024)
  }
});

router.get('/scope-options', requireAuth, requireRole(['admin', 'maintainer', 'reporter']), requireBudgetScope, async (req, res, next) => {
  try {
    const adminLike = Boolean(req.scopeMeta?.isAdminLike);
    const budgetDepartmentId = req.scopeFilter?.budget_department_id;
    if (budgetDepartmentId) {
      const { rows } = await db.query('SELECT id,name FROM org_department WHERE id=$1', [budgetDepartmentId]);
      if (!rows.length) throw forbidden();
      return res.json({
        departments: rows, units: [], default_department_id: budgetDepartmentId,
        default_unit_id: null, budget_department_id: budgetDepartmentId
      });
    }
    let whereClause = '';
    let params = [];

    if (!adminLike) {
      if (Array.isArray(req.scopeFilter?.unit_ids) && req.scopeFilter.unit_ids.length > 0) {
        params = [req.scopeFilter.unit_ids];
        whereClause = 'WHERE u.id = ANY($1::uuid[])';
      } else if (req.scopeFilter?.unit_id) {
        params = [req.scopeFilter.unit_id];
        whereClause = 'WHERE u.id = $1';
      } else if (req.scopeFilter?.department_id) {
        params = [req.scopeFilter.department_id];
        whereClause = 'WHERE u.department_id = $1';
      } else {
        return res.json({
          departments: [],
          units: [],
          default_department_id: null,
          default_unit_id: null
        });
      }
    }

    const rowsResult = await db.query(
      `SELECT u.id,
              u.name,
              u.department_id,
              dep.name AS department_name
       FROM org_unit u
       LEFT JOIN org_department dep ON dep.id = u.department_id
       ${whereClause}
       ORDER BY dep.sort_order ASC NULLS LAST,
                dep.name ASC NULLS LAST,
                u.sort_order ASC NULLS LAST,
                u.name ASC,
                u.id ASC`,
      params
    );

    const units = rowsResult.rows.map((row) => ({
      id: String(row.id),
      name: row.name || '',
      department_id: row.department_id ? String(row.department_id) : null,
      department_name: row.department_name || null
    }));

    const departmentMap = new Map();
    if (adminLike) {
      const all = await db.query('SELECT id, name FROM org_department ORDER BY name');
      for (const d of all.rows) departmentMap.set(d.id, d.name);
    }
    units.forEach((unit) => {
      const departmentId = String(unit.department_id || '').trim();
      if (!departmentId || departmentMap.has(departmentId)) return;
      departmentMap.set(departmentId, String(unit.department_name || '').trim() || `部门 ${departmentId.slice(0, 8)}`);
    });

    const departments = Array.from(departmentMap.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));

    const defaultDepartmentId = req.scopeFilter?.department_id
      ? String(req.scopeFilter.department_id)
      : (departments.length === 1 ? departments[0].id : null);
    const defaultUnitId = req.scopeFilter?.unit_id
      ? String(req.scopeFilter.unit_id)
      : (units.length === 1 ? units[0].id : null);

    return res.json({
      departments,
      units,
      default_department_id: defaultDepartmentId,
      default_unit_id: defaultUnitId
    });
  } catch (error) {
    return next(error);
  }
});

const invalid = (message, code = 'VALIDATION_ERROR') => new AppError({ statusCode: 422, code, message });
const forbidden = () => new AppError({ statusCode: 403, code: 'FORBIDDEN', message: '当前账号无此填报主体权限。' });
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const writeGuards = [requireAuth, requireRole(['admin', 'maintainer', 'reporter']), requireBudgetScope];

async function resolveOwner(req) {
  const { unit_id, department_id, caliber, year } = req.body;
  if (!/^\d{4}$/.test(String(year)) || Number(year) < 2000 || Number(year) > 2099) throw invalid('请选择预算年度。');
  if ([req.body.report_type, req.body.category, req.body.stage, req.query.report_type]
    .some(t => t != null && String(t).toUpperCase() !== 'BUDGET')) throw invalid('这里只能导入预算工作簿。', 'CATEGORY_MISMATCH');
  const rollup = caliber === 'department';
  if (caliber != null && !['unit', 'department'].includes(caliber)) throw invalid('请选择部门或单位口径。');
  if (rollup) {
    if (!isAdminLike(req.user) && (!req.scopeFilter?.budget_department_id
      || req.scopeFilter.budget_department_id !== department_id)) throw forbidden();
    if (!uuid.test(department_id) || unit_id) throw invalid('部门汇总必须单独选择部门，不可指定本级或下属单位。');
    const { rows } = await db.query('SELECT id, name FROM org_department WHERE id = $1', [department_id]);
    if (!rows[0]) throw invalid('找不到指定的部门。');
    return { year: Number(year), caliber, departmentId: rows[0].id, departmentName: rows[0].name, unitId: null };
  }
  if (req.scopeFilter?.budget_department_id) throw forbidden();
  const id = unit_id || (!isAdminLike(req.user) && (req.user.unit_id || (req.scopeFilter?.unit_ids?.length === 1 && req.scopeFilter.unit_ids[0])));
  if (!uuid.test(id)) throw invalid('请明确选择预算单位；导入部门汇总请切换口径。');
  if (!isAdminLike(req.user) && !scopeAllowsUnit(req.scopeFilter, id)) throw forbidden();
  const { rows } = await db.query(`SELECT u.id, u.name, u.department_id, dep.name AS department_name
    FROM org_unit u JOIN org_department dep ON dep.id = u.department_id WHERE u.id = $1`, [id]);
  if (!rows[0] || (department_id && department_id !== rows[0].department_id)) throw invalid('所选单位与主管部门不匹配。');
  return { year: Number(year), caliber: 'unit', unitId: id, unitName: rows[0].name, departmentName: rows[0].department_name, departmentId: null };
}

async function saveParsedBudget(client, job, parsed, userId) {
  const cells = await client.query(`INSERT INTO parsed_cells
    (upload_id, sheet_name, cell_address, anchor, raw_value, normalized_value, value_type, number_format)
    SELECT $1, sheet_name, cell_address, anchor, raw_value, normalized_value, value_type, number_format
    FROM jsonb_to_recordset($2::jsonb) AS cell(sheet_name text,cell_address text,anchor text,raw_value text,
      normalized_value text,value_type text,number_format text)
    RETURNING id, sheet_name, cell_address`, [job.id, JSON.stringify(parsed.parsedCells)]);
  const cellIndex = new Map(cells.rows.map(r => [r.sheet_name + '::' + r.cell_address, r]));
  const facts = parsed.facts.map(fact => {
    const evidence = (fact.evidence_cells || []).map(c => cellIndex.get(c.sheet_name + '::' + c.cell_address));
    if (evidence.some(c => !c) || !Number.isFinite(fact.value_numeric)) throw invalid('金额或原始单元格无效：' + fact.key);
    return { key: fact.key, value_numeric: fact.value_numeric, evidence: { cells: evidence, unit: '元' } };
  });
  await client.query(`INSERT INTO facts_budget
    (upload_id, unit_id, budget_department_id, year, key, value_numeric, evidence, provenance)
    SELECT $1, $2, $3, $4, key, value_numeric, evidence, 'upload_excel'
      FROM jsonb_to_recordset($5::jsonb) AS fact(key text, value_numeric numeric, evidence jsonb)`,
    [job.id, job.unit_id, job.budget_department_id, job.year, JSON.stringify(facts)]);
  const { rows } = await client.query(`INSERT INTO report_draft
    (unit_id,budget_department_id,year,template_version,status,created_by,upload_id)
    VALUES ($1,$2,$3,'shanghai_budget_r1','DRAFT',$4,$5) RETURNING id, status`,
  [job.unit_id, job.budget_department_id, job.year, userId, job.id]);
  const draft = rows[0];
  const texts = parsed.texts.map(t => ({ key: t.key, value_text: sanitizeManualTextByKey(t.key, t.value_text) || null }));
  await client.query(`INSERT INTO manual_inputs (draft_id,key,value_text,updated_by,evidence)
    SELECT $1,key,value_text,$2,'{"source":"upload_excel"}'::jsonb
      FROM jsonb_to_recordset($3::jsonb) AS item(key text,value_text text)`, [draft.id, userId, JSON.stringify(texts)]);
  return draft.id;
}

// Parse the supplied bytes before committing anything. Each changed file has its
// own immutable source, facts and draft; a repeated request reopens that draft.
router.post('/', ...writeGuards, upload.single('file'), async (req, res, next) => {
  let filePath;
  let client;
  let committing = false;
  try {
    if (!req.file) throw invalid('请选择预算工作簿。', 'FILE_REQUIRED');
    const { buffer, originalname } = req.file;
    if (path.extname(originalname).toLowerCase() !== '.xlsx') throw invalid('只支持 .xlsx 预算查询表，不能用草案附表或旧版 .xls。', 'INVALID_FILE_TYPE');
    const scope = await resolveOwner(req);
    const mapping = scope.caliber === 'department' ? BUDGET_MAPPING_DEPARTMENT : BUDGET_MAPPING;
    const parsed = await parseBudgetWorkbook(buffer, mapping, scope);
    const fileHash = crypto.createHash('sha256').update(buffer).digest('hex');
    if (parsed.identity?.sha256 !== fileHash || parsed.identity.sheets?.length !== 9) throw invalid('预算主表未完成核验。');
    const utfName = Buffer.from(originalname, 'latin1').toString('utf8');
    const name = utfName.includes('�') || /[^\x00-\xff]/.test(originalname) ? originalname : utfName;
    const fileName = Buffer.byteLength(name) > 205 ? 'budget.xlsx' : name;
    const { unitId, departmentId, year, caliber } = scope;
    client = await db.getClient();
    await client.query('BEGIN');
    const saved = await client.query(`INSERT INTO upload_job
      (unit_id,budget_department_id,year,caliber,file_name,file_hash,status,uploaded_by,source_identity)
      VALUES ($1,$2,$3,$4,$5,$6,'PARSED',$7,$8) ON CONFLICT DO NOTHING RETURNING *`,
    [unitId, departmentId, year, caliber, fileName, fileHash, req.user.id, JSON.stringify(parsed.identity)]);
    let draftId, uploadId;
    if (saved.rowCount) {
      const job = saved.rows[0];
      uploadId = job.id;
      draftId = await saveParsedBudget(client, job, parsed, req.user.id);
      await ensureUploadDir();
      const destination = getUploadFilePath(uploadId, fileName);
      await fs.writeFile(destination, buffer, { flag: 'wx', mode: 0o600 });
      filePath = destination;
    } else {
      const { rows } = await client.query(`SELECT j.id,d.id AS draft_id,j.file_name FROM upload_job j
        JOIN report_draft d ON d.upload_id=j.id WHERE j.unit_id IS NOT DISTINCT FROM $1 AND
        j.budget_department_id IS NOT DISTINCT FROM $2 AND j.year=$3 AND j.caliber=$4 AND j.file_hash=$5
        AND j.stage='BUDGET' AND j.source_identity IS NOT NULL
        AND d.stage='BUDGET' AND d.year=j.year AND d.unit_id IS NOT DISTINCT FROM j.unit_id
        AND d.budget_department_id IS NOT DISTINCT FROM j.budget_department_id FOR SHARE OF j,d`,
      [unitId, departmentId, year, caliber, fileHash]);
      if (!rows[0]) throw invalid('同一文件正在更新，请刷新后重试。');
      uploadId = rows[0].id;
      draftId = rows[0].draft_id;
      const existing = await fs.readFile(getUploadFilePath(uploadId, rows[0].file_name)).catch(() => null);
      if (!existing || !existing.equals(buffer)) throw invalid('已存原件缺失或校验失败，请管理员核实后再继续。', 'SOURCE_CHANGED');
    }
    committing = true;
    await client.query('COMMIT');
    return res.status(201).json({ upload_id: uploadId, draft_id: draftId, status: 'PARSED', caliber,
      file_hash: fileHash, reused: !saved.rowCount, warnings: parsed.identity.warnings });
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    // A lost response to COMMIT is ambiguous; never unlink a possibly committed source.
    if (filePath && !committing) await fs.unlink(filePath).catch(() => {});
    return next(error);
  } finally {
    client?.release();
  }
});

// Compatibility for two-step clients. Parsing is already complete and never
// overwrites a manually edited draft.
router.post('/:id/parse', ...writeGuards, async (req, res, next) => {
  try {
    if (!uuid.test(req.params.id)) throw invalid('请指定已通过核验的上传编号。', 'INVALID_UPLOAD_ID');
    const { rows } = await db.query(`SELECT j.id AS upload_id,j.unit_id,j.budget_department_id,j.caliber,j.source_identity,d.id AS draft_id,d.status,
      (SELECT count(*)::int FROM manual_inputs WHERE draft_id=d.id AND evidence->>'source'='upload_excel') AS extracted_texts_count,
      (SELECT count(*)::int FROM facts_budget WHERE upload_id=j.id) AS extracted_keys_count
      FROM upload_job j LEFT JOIN report_draft d ON d.upload_id=j.id AND d.stage='BUDGET'
        AND d.year=j.year AND d.unit_id IS NOT DISTINCT FROM j.unit_id
        AND d.budget_department_id IS NOT DISTINCT FROM j.budget_department_id
      WHERE j.id=$1 AND j.stage='BUDGET'`, [req.params.id]);
    const job = rows[0];
    if (!job) throw new AppError({ statusCode: 404, code: 'UPLOAD_NOT_FOUND', message: '未找到已解析的预算原件，请重新上传。' });
    const ownRollup = job.budget_department_id && job.caliber === 'department' && job.source_identity
      && job.budget_department_id === req.scopeFilter?.budget_department_id;
    if (!isAdminLike(req.user) && !ownRollup && !scopeAllowsUnit(req.scopeFilter, job.unit_id)) throw forbidden();
    // Check ownership even on legacy pending uploads without a draft.
    if (!job.draft_id) throw new AppError({ statusCode: 409, code: 'SOURCE_VERIFICATION_REQUIRED',
      message: '该上传尚未完成九表核验，请重新导入预算主表。' });
    return res.json(job);
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
