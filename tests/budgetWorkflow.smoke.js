// Opt-in integration check. Disposable db and an isolated working copy only.
// All missing narratives and unpaired prior amounts below are marked TEST DATA.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const dbUrl = new URL(process.env.TEST_DATABASE_URL);
assert.equal(process.env.NODE_ENV, 'test');
assert.ok(['127.0.0.1', 'localhost'].includes(dbUrl.hostname) && dbUrl.pathname.endsWith('_test'));
assert.equal(process.env.ISOLATED_BUDGET_SMOKE, 'yes');
process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
process.env.REQUEST_LOG = 'off';
const db = require('../src/db');
const { signToken } = require('../src/auth/jwt');
const app = require('../src/app');
const request = require('supertest');
const { identifyBudgetSource } = require('../src/services/budgetSource');
const orig = path.resolve(process.env.X_BUDGET_DIR);
const one = async (sql, args) => (await db.query(sql, args)).rows[0];
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const blob = req => req.buffer(true).parse((res, end) => {
  const parts = []; res.on('data', chunk => parts.push(chunk)); res.on('end', () => end(null, Buffer.concat(parts)));
});
const ok = res => {
  if (res.status < 200 || res.status > 299) throw new Error(res.status + ' ' + JSON.stringify(res.body).slice(0, 900));
  return res.body;
};
const run = async () => {
  assert.ok((await one('select current_database() as name')).name.endsWith('_test'));
  const tag = crypto.randomUUID().slice(0, 8);
  const id = (await one("INSERT INTO users (email,display_name,password_hash) VALUES ($1,'脱敏测试','unused') RETURNING id", [tag + '@example.invalid'])).id;
  await db.query("INSERT INTO user_roles(user_id,role_id) SELECT $1,id FROM roles WHERE name='admin'", [id]);
  const token = signToken({ userId: id });
  const call = (url, method = 'get') => request(app)[method](url).set('Authorization', 'Bearer ' + token);
  const subjects = new Map();
  // The private directory-to-issuer mapping must be supplied locally.
  const config = JSON.parse(fs.readFileSync(process.env.BUDGET_EXPECTATIONS_PATH, 'utf8'));
  const names = config.departments;
  for (const [short, name] of Object.entries(names)) {
    subjects.set(short, (await one('INSERT INTO org_department(code,name) VALUES ($1,$2) RETURNING id', [tag + short, name])).id);
  }
  const paths = fs.readdirSync(orig, { recursive: true }).filter(n => n.endsWith('.xlsx')).sort();
  const verified = [], errors = [];
  let failed = 0;
  for (const relative of paths) {
    const bytes = fs.readFileSync(path.join(orig, relative));
    const short = relative.slice(0,2);
    const yr = Number(relative.match(/(20\d\d)年/)[1]);
    const isDepartment = relative.includes('部门');
    const role = isDepartment ? 'department' : 'unit';
    const info = { source: sha(bytes).slice(0, 12), year: yr, role };
    const deptId = subjects.get(short);
    const who = isDepartment ? null : identifyBudgetSource(bytes).name;
    if (who && !subjects.get(who)) {
      const userName = who === names[short] ? who + '（本部）' : who;
      subjects.set(who, (await one('INSERT INTO org_unit(code,name,department_id) VALUES ($1,$2,$3) RETURNING id',
        [tag + subjects.size, userName, deptId])).id);
    }
    const req = call('/api/uploads', 'post').field('year', yr).field('department_id', deptId).field('caliber', role);
    if (who) req.field('unit_id', subjects.get(who));
    const response = await req.attach('file', bytes, path.basename(relative));
    if (response.status !== 201) { errors.push({ ...info, code: response.body.code, message: response.body.message }); continue; }
    const url = '/api/drafts/' + response.body.draft_id;
    const detail = ok(await call(url));
    const b = detail.budget;
    const tables = ok(await call(url + '/budget-tables')).tables;
    assert.equal(tables.filter(t => t.status === 'READY').length, 9);
    const prev = b.previous_sources.length === 1 ? b.previous_sources[0] : null;
    const inputs = require('./helpers/budgetSupplement').getBudgetTestInputs(detail, prev);
    const items = b.line_items.map(i => ({ item_key: i.item_key, reason_text: '模拟用途，仅供流程验证。' }));
    let rev = detail.draft.updated_at;
    const invoke = async (route, body = {}, method = 'post') => {
      const result = ok(await call(url + '/' + route, method).send({ ...body, if_match_updated_at: rev }));
      rev = result?.draft?.updated_at || rev;
      return result;
    };
    await invoke('manual-inputs', { inputs }, 'patch');
    await invoke('line-items', { items }, 'patch');
    const validation = await invoke('validate');
    if (validation.fatal_count) { errors.push({ ...info, code: validation.issues[0].rule_id, message: validation.issues.map(i => i.message).slice(0,3) }); continue; }
    await invoke('submit');
    const row = { ...info, lines: items.length, prior: !!prev, id: response.body.draft_id };
    verified.push(row);
    if (process.env.SMOKE_ALL_PDF !== 'yes' && !config.previewSources.includes(info.source)) continue;
    try {
      const batch = await invoke('preview');
      const preview = ok(await blob(call(url + '/preview/pdf?preview_id=' + batch.preview_id)));
      assert.equal(sha(preview), batch.pdf_sha256);
      const result = await invoke('generate', { preview_id: batch.preview_id, confirm: true });
      for (const k of ['pdf','excel']) {
        const bytes = ok(await blob(call('/api/report_versions/' + result.report_version_id + '/download/' + k)));
        assert.equal(sha(bytes), batch[k + '_sha256']);
      }
      row.pages = batch.preflight.page_count;
      row.pdf = batch.pdf_sha256;
      row.excel = batch.excel_sha256;
      row.version = result.report_version_id;
    } catch (err) { row.failure = err.message; failed++; }
  }
  const counts = {};
  for (const e of errors) counts[e.code] = (counts[e.code] || 0) + 1;
  console.log(JSON.stringify({ checks: paths.length, verified, errors, counts, exported: verified.filter(r => r.pdf).length, failed }, null, 2));
  assert.equal(paths.length, 32);
  assert.equal(verified.length, 19);
  assert.equal(failed, 0);
};
run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => db.pool.end());
