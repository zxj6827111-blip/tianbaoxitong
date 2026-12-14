const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const db = require('../db');
const { AppError } = require('../errors');
const { isAdminLike } = require('../middleware/auth');
const { parseFinalWorkbook } = require('./finalMapping');

const fail = (statusCode, code, message, details) => {
  throw new AppError({ statusCode, code, message, details });
};
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const sortObject = (_, v) => v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map(key => [key, v[key]])) : v;
const hashJson = value => sha(JSON.stringify(value, sortObject));
const one = async (client, sql, values) => (await client.query(sql, values)).rows[0];
const denied = () => fail(403, 'FINAL_FORBIDDEN', '无此决算主体的填报权限，请联系管理员核对授权。');
const stale = () => fail(409, 'FINAL_STALE', '草稿、证据或预览已变化，请重新打开草稿并复核。');
const invalid = message => fail(400, 'FINAL_INVALID', message);
const id = value => {
  if (typeof value !== 'string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)) invalid('请指定有效记录。');
  return value;
};
const only = (obj, keys) => {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || Object.keys(obj).some(k => !keys.includes(k))) {
    invalid('仅支持指定字段，不可修改工作簿事实或提交外部证据。');
  }
};
const transaction = async fn => {
  const client = await db.getClient();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally { client.release(); }
};
const audit = (client, user, action, key, meta) => client.query(
  "INSERT INTO audit_log(actor_user_id,action,entity_type,entity_id,meta_json) VALUES ($1,$2,'FINAL',$3,$4)",
  [user.id, action, key, meta]
);

// Neither department_id nor a BUDGET grant by itself grants FINAL roll-up rights.
// Managed unit rights never imply department rights and cannot expand to siblings.
async function scopes(client, user) {
  const admin = isAdminLike(user);
  if (!user.can_create_final || user.roles.includes('viewer') || !(admin || user.roles.includes('reporter'))) denied();
  const units = [...new Set([user.unit_id, ...(user.managed_unit_ids || [])].filter(Boolean))];
  const result = await client.query(`
    SELECT d.id AS department_id, d.name AS department_name, u.id AS unit_id, u.name AS unit_name
    FROM org_unit u JOIN org_department d ON d.id=u.department_id
    WHERE $1::boolean OR (u.id=ANY($2::uuid[]) AND ($3::uuid IS NULL OR d.id=$3))
    UNION ALL
    SELECT d.id,d.name,NULL,NULL FROM org_department d
    WHERE $1::boolean OR (d.id=$3 AND EXISTS
      (SELECT 1 FROM final_department_grant g WHERE g.user_id=$4 AND g.department_id=d.id))
    ORDER BY department_name,unit_name NULLS FIRST,department_id,unit_id
  `, [admin, units, user.department_id, user.id]);
  return result.rows;
}
const lookup = (options, department, unit) => options.find(o => o.department_id === department && o.unit_id === unit);
const subject = row => ({
  departmentName: row.department_name, unitName: row.unit_name || row.department_name,
  caliber: row.unit_id ? 'unit' : 'department'
});

async function list(user) {
  const options = await scopes(db, user);
  const rows = (await db.query(`
    SELECT d.id,d.department_id,d.unit_id,d.subject,d.file_name,d.source_sha,d.revision,d.edited_at,
           v.id AS version_id
    FROM final_draft d LEFT JOIN final_version v ON v.draft_id=d.id AND v.revision=d.revision
    WHERE d.owner_id=$1 ORDER BY d.edited_at DESC,d.id
  `, [user.id])).rows;
  return { options, drafts: rows.filter(d => lookup(options, d.department_id, d.unit_id)),
    can_grant: user.roles.includes('admin') };
}

// Grant requests specify the exact account AND department. Do not mutate users,
// infer permissions from a file, or create new privileges on other routes.
const grantCandidates = async () => (await db.query(`
  SELECT u.id AS user_id,u.email,u.display_name,d.id AS department_id,d.name AS department_name,
         (g.user_id IS NOT NULL) AS granted
  FROM users u JOIN org_department d ON d.id=u.department_id
  LEFT JOIN final_department_grant g ON g.user_id=u.id AND g.department_id=d.id
  WHERE u.can_create_final AND (SELECT array_agg(r.name) FROM user_roles ur JOIN roles r ON r.id=ur.role_id
    WHERE ur.user_id=u.id)=ARRAY['reporter']::text[]
  ORDER BY d.name,u.email`)).rows;
async function grant(admin, data) {
  only(data, ['user_id', 'department_id', 'enabled']);
  const account = id(data.user_id);
  const department = id(data.department_id);
  if (typeof data.enabled !== 'boolean') invalid('请明确授权或撤销。');
  return transaction(async client => {
    const eligible = await one(client, `
      SELECT u.id FROM users u WHERE u.id=$1 AND u.department_id=$2 AND u.can_create_final
        AND (SELECT array_agg(r.name) FROM user_roles ur JOIN roles r ON r.id=ur.role_id
             WHERE ur.user_id=u.id)=ARRAY['reporter']::text[] FOR UPDATE`, [account, department]);
    if (!eligible) denied();
    if (data.enabled) {
      await client.query(`INSERT INTO final_department_grant(user_id,department_id,granted_by)
        VALUES ($1,$2,$3) ON CONFLICT(user_id) DO NOTHING`, [account, department, admin.id]);
    } else {
      await client.query('DELETE FROM final_department_grant WHERE user_id=$1 AND department_id=$2', [account, department]);
    }
    await audit(client, admin, data.enabled ? 'FINAL_GRANT' : 'FINAL_REVOKE', account, { department });
    return { enabled: data.enabled };
  });
}

// Only an operator-controlled manifest can resolve missing years/units. It is
// indexed by the SHA of the *original bytes*, never by a user-supplied filename.
async function evidenceFor(hash) {
  const file = process.env.FINAL_EVIDENCE_PATH;
  if (!file) return [];
  try {
    if (!path.isAbsolute(file)) throw Error();
    const manifest = JSON.parse(await fs.readFile(file, 'utf8'));
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw Error();
    if (!Object.hasOwn(manifest, hash)) return [];
    const values = manifest[hash];
    if (!Array.isArray(values) || !values.length) throw Error();
    return values;
  } catch {
    fail(503, 'FINAL_EVIDENCE_UNAVAILABLE', '受信佐证清单不可用，请管理员核实配置后重试。');
  }
}
async function resolve(source, hash, binding) {
  if (sha(source) !== hash) stale();
  const evidence = await evidenceFor(hash);
  const parsed = await parseFinalWorkbook(source, { ...binding, ...(evidence.length ? { evidence } : {}) });
  if (parsed.sha256 !== hash || parsed.caliber !== binding.caliber) stale();
  if (parsed.scope === 'headquarters' && !/[（(]本[部级][）)]$/.test(binding.unitName.trim())) {
    fail(422, 'FINAL_HEADQUARTERS', '本级决算须选择明确标识为本级或本部的独立单位，不能按部门绑定。');
  }
  const pending = Boolean(parsed.confirmations?.length || !parsed.year || !parsed.amountUnit);
  return { evidence, parsed, pending };
}

async function upload(user, data, file) {
  only(data, ['caliber', 'department_id', 'unit_id', 'year']);
  const department = id(data.department_id);
  const unit = data.caliber === 'unit' ? id(data.unit_id) : null;
  if (!unit && (data.caliber !== 'department' || data.unit_id != null)) invalid('部门汇总和单户必须分开导入。');
  if (data.year != null && (typeof data.year !== 'string' || !/^20\d{2}$/.test(data.year))) invalid('年度应为四位数字。');
  if (!file || !/\.xlsx$/i.test(file.originalname)) invalid('请上传决算系统原始 Excel 工作簿（.xlsx）。');
  const selected = lookup(await scopes(db, user), department, unit);
  if (!selected) denied();
  const binding = subject(selected);
  const digest = sha(file.buffer);
  const { parsed } = await resolve(file.buffer, digest, binding);
  if (data.year && Number(data.year) !== parsed.year) {
    fail(422, 'FINAL_YEAR_UNVERIFIED', '所选年度与已核实年度不一致，不能靠文件名或手填年度覆盖。');
  }
  const fileName = Buffer.from(file.originalname, 'latin1').toString('utf8')
    .replace(/[\x00-\x1f/\\]/g, '').slice(0, 255);
  return transaction(async client => {
    const row = await one(client, `INSERT INTO final_draft
      (owner_id,department_id,unit_id,subject,file_name,source_sha,source_file)
      VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(owner_id,source_sha) DO NOTHING RETURNING id`,
    [user.id, department, unit, binding, fileName, digest, file.buffer]);
    if (row) {
      await audit(client, user, 'FINAL_IMPORT', row.id, { source_sha: digest, department, unit });
      return { ...row, existing: false };
    }
    const existing = await one(client, 'SELECT id,department_id,unit_id FROM final_draft WHERE owner_id=$1 AND source_sha=$2',
      [user.id, digest]);
    if (!existing || existing.unit_id !== unit || existing.department_id !== department) {
      fail(409, 'FINAL_ALREADY_BOUND', '这份原件已绑定到其他主体，不能重复绑定。');
    }
    return { id: existing.id, existing: true };
  });
}

async function load(client, user, key, lock = false) {
  const draft = await one(client, 'SELECT * FROM final_draft WHERE id=$1 AND owner_id=$2' + (lock ? ' FOR UPDATE' : ''),
    [id(key), user.id]);
  if (!draft) fail(404, 'FINAL_NOT_FOUND', '未找到本人决算草稿。');
  const selected = lookup(await scopes(client, user), draft.department_id, draft.unit_id);
  if (!selected) denied();
  if (hashJson(subject(selected)) !== hashJson(draft.subject)) stale();
  return draft;
}

async function inspect(draft) {
  const { parsed, evidence, pending } = await resolve(draft.source_file, draft.source_sha, draft.subject);
  const report = pending ? { fields: [], issues: [] }
    : await require('./finalPdf').describeFinal(parsed, draft.supplements);
  const issues = [...(parsed.issues || []), ...report.issues];
  if (report.marked && process.env.NODE_ENV !== 'test') issues.push({
    level: 'error', code: 'FINAL_SIMULATED', message: '测试文字不可用于正式报告，请核实补录信息。'
  });
  if (pending) issues.unshift({ level: 'error', code: 'FINAL_PROOF_REQUIRED',
    message: '年度或金额单位缺少可信依据。已保存原件，请联系管理员核对佐证，完成后重新打开。' });
  const missing = p => !(String(p ?? '').trim());
  for (const f of report.fields) {
    if (f.required && missing(draft.supplements[f.key]) && !issues.some(i => i.field === f.key && i.level !== 'warning')) {
      issues.push({ code: 'REQUIRED', field: f.key, level: 'error', message: '请补录：' + f.label });
    }
  }
  const snapshot = {
    owner_id: draft.owner_id, department_id: draft.department_id, unit_id: draft.unit_id,
    subject: draft.subject, revision: draft.revision, source_sha: draft.source_sha,
    year: parsed.year, scope: parsed.scope, amountUnit: parsed.amountUnit,
    proof: evidence, supplements: draft.supplements, parsed_sha: hashJson(parsed),
    schema_sha: hashJson(report.fields), render_digest: report.digest, test: process.env.NODE_ENV === 'test'
  };
  return { parsed, evidence, pending, fields: report.fields, issues, snapshot,
    ready: issues.every(i => i.level === 'warning'), digest: hashJson(snapshot) };
}

async function detail(user, key) {
  const draft = await load(db, user, key);
  const info = await inspect(draft);
  const versions = (await db.query(`SELECT id,revision,pdf_sha,confirmed_at,
      snapshot->>'year' AS year FROM final_version WHERE draft_id=$1 ORDER BY revision DESC`, [key])).rows;
  const { id, subject, file_name, source_sha, revision, edited_at, supplements } = draft;
  const { year, scope, amountUnit, tables, facts } = info.parsed;
  return { id, subject, file_name, source_sha, revision, edited_at, supplements, year, scope, amountUnit,
    evidence: info.evidence.map(({ source, sha256 }) => ({ source, sha256 })),
    tables: (tables || []).map(t => ({ ...t, refs: info.parsed.provenance?.tables?.[t.code] })),
    facts: facts || {}, fields: info.fields, issues: info.issues,
    pending: info.pending, ready: info.ready, snapshot: info.digest, versions };
}

async function match(draft, data) {
  if (draft.revision !== data.revision) stale();
  const info = await inspect(draft);
  if (info.digest !== data.snapshot) stale();
  if (info.pending) fail(422, 'FINAL_PROOF_REQUIRED', '需先核实原件年度和金额单位。', info.issues);
  return info;
}
async function save(user, key, data) {
  only(data, ['revision', 'snapshot', 'changes']);
  return transaction(async client => {
    const draft = await load(client, user, key, true);
    const info = await match(draft, data);
    const fields = new Map(info.fields.map(f => [f.key, f]));
    only(data.changes, [...fields.keys()]);
    const values = { ...draft.supplements };
    for (const [k, v] of Object.entries(data.changes)) {
      const field = fields.get(k);
      if (v == null || (typeof v === 'string' && !v.trim())) { delete values[k]; continue; }
      if (typeof v !== 'string' && !(field.type !== 'text' && Number.isFinite(v))) invalid('请检查填报格式：' + field.label);
      const value = String(v).trim();
      if (value.length > 8000 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)) invalid('内容过长或含无效字符：' + field.label);
      if (field.type !== 'text' && !/^-?\d{1,15}(\.\d{1,6})?$/.test(value)) invalid('请填写明确数字：' + field.label);
      if (field.type === 'integer' && !/^\d+$/.test(value)) invalid('请填写非负整数：' + field.label);
      values[k] = value;
    }
    if (hashJson(values) === hashJson(draft.supplements)) return { revision: draft.revision };
    // Ensure invalid input cannot poison the persisted draft. Missing and
    // inconsistent items are still editable, not silently dropped or set to 0.
    await inspect({ ...draft, supplements: values });
    await client.query('UPDATE final_draft SET supplements=$1, revision=revision+1, edited_at=now() WHERE id=$2', [values, key]);
    await client.query('DELETE FROM final_preview WHERE draft_id=$1', [key]);
    await audit(client, user, 'FINAL_SAVE', key, { revision: draft.revision + 1, keys: Object.keys(data.changes) });
    return { revision: draft.revision + 1 };
  });
}
async function preview(user, key, data) {
  only(data, ['revision', 'snapshot']);
  const draft = await load(db, user, key);
  const info = await match(draft, data);
  // No long-lived SQL locks around LibreOffice. Recheck the exact revision,
  // identity, source, proof, template and ownership before retaining bytes.
  const pdf = await require('./finalPdf').renderFinalPdf(info.parsed, draft.supplements, {
    preview: !info.ready, testOnly: info.snapshot.test, digest: info.snapshot.render_digest
  });
  if (!Buffer.isBuffer(pdf) || !pdf.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    fail(422, 'FINAL_PDF_INVALID', '未得到通过核验的 PDF。');
  }
  return transaction(async client => {
    const live = await load(client, user, key, true);
    await match(live, data);
    const row = await one(client, `INSERT INTO final_preview(draft_id,revision,snapshot_sha,ready,pdf,pdf_sha)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(draft_id) DO UPDATE
      SET id=EXCLUDED.id,revision=EXCLUDED.revision,snapshot_sha=EXCLUDED.snapshot_sha,ready=EXCLUDED.ready,
          pdf=EXCLUDED.pdf,pdf_sha=EXCLUDED.pdf_sha,viewed_at=NULL RETURNING id,revision,ready,pdf_sha`,
    [key, draft.revision, info.digest, info.ready, pdf, sha(pdf)]);
    return row;
  });
}
async function findPreview(client, key, previewId, digest) {
  const row = await one(client,
    'SELECT * FROM final_preview WHERE id=$1 AND draft_id=$2 AND snapshot_sha=$3 FOR UPDATE',
    [id(previewId), key, digest]);
  if (!row || sha(row.pdf) !== row.pdf_sha) stale();
  return row;
}
async function view(user, key, previewId, viewed) {
  return transaction(async client => {
    const draft = await load(client, user, key, true);
    const info = await inspect(draft);
    const row = await findPreview(client, key, previewId, info.digest);
    if (viewed) await client.query('UPDATE final_preview SET viewed_at=now() WHERE id=$1', [row.id]);
    return row;
  });
}
async function confirm(user, key, data) {
  only(data, ['revision', 'snapshot', 'preview_id', 'pdf_sha', 'confirm']);
  if (data.confirm !== true) invalid('请明确确认本次预览后再导出。');
  return transaction(async client => {
    const draft = await load(client, user, key, true);
    const info = await match(draft, data);
    if (!info.ready) fail(422, 'FINAL_BLOCKED', '请完成所有必填项及决算核对。', info.issues);
    const row = await findPreview(client, key, data.preview_id, info.digest);
    if (!row.viewed_at || !row.ready || row.pdf_sha !== data.pdf_sha || row.revision !== draft.revision) stale();
    // Never rerender here: the issued PDF is byte-for-byte the verified preview.
    const version = await one(client, `INSERT INTO final_version(draft_id,revision,snapshot,snapshot_sha,pdf,pdf_sha)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(draft_id,revision) DO NOTHING RETURNING id,revision,pdf_sha,confirmed_at`,
    [key, draft.revision, info.snapshot, info.digest, row.pdf, row.pdf_sha]);
    if (!version) fail(409, 'FINAL_ISSUED', '该版本已导出，请在已确认文件中下载。');
    await audit(client, user, 'FINAL_CONFIRM', key, { version: version.id, revision: draft.revision, pdf_sha: row.pdf_sha });
    await client.query('DELETE FROM final_preview WHERE id=$1', [row.id]);
    return version;
  });
}
async function download(user, key, versionId) {
  await load(db, user, key);
  const version = await one(db, `SELECT * FROM final_version WHERE id=$1 AND draft_id=$2`, [id(versionId), key]);
  if (!version) fail(404, 'FINAL_NOT_FOUND', '找不到已确认的决算文件。');
  if (sha(version.pdf) !== version.pdf_sha || hashJson(version.snapshot) !== version.snapshot_sha) stale();
  return version;
}

module.exports = { list, grantCandidates, grant, upload, detail, save, preview, view, confirm, download };
