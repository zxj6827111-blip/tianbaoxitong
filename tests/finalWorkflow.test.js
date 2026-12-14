// PG16 integration: only the two external boundaries are doubled. Real XLSX,
// PDF and browser coverage lives in finalWorkflow.smoke.js (explicit opt-in).
process.env.JWT_SECRET = 'isolated-final-test-only';
process.env.REQUEST_LOG = 'off';
process.env.FINAL_ENABLED = 'true';
delete process.env.FINAL_EVIDENCE_PATH;
jest.mock('../src/services/finalMapping', () => ({
  parseFinalWorkbook: jest.fn(async (file, binding) => {
    const raw = JSON.parse(file);
    if (binding.unitName !== raw.name || binding.caliber !== raw.caliber) {
      throw new (require('../src/errors').AppError)({ statusCode: 422, code: 'FINAL_IDENTITY', message: '口径不符' });
    }
    return { ...binding, scope: raw.caliber, sha256: require('node:crypto').createHash('sha256').update(file).digest('hex'),
      facts: { expense: '10.00' }, year: raw.year, amountUnit: '元', confirmations: raw.year ? [] : ['year'],
      issues: raw.error ? [{ code: 'SOURCE', message: '不平', level: 'error' }] : [] };
  })
}));
jest.mock('../src/services/finalPdf', () => ({
  describeFinal: jest.fn((p, values) => ({
    fields: [{ key: 'reason', label: '原因', type: 'text', required: true }, { key: 'money', label: '金额', type: 'amount', required: true }],
    issues: Number(values.money) > 10 ? [{ level: 'error', message: '金额大于合计' }] : [],
    digest: 'template-sha'
  })),
  renderFinalPdf: jest.fn(async (p, values, opts) => Buffer.from('%PDF-' + JSON.stringify([p.unitName,values,opts])))
}));
const request = require('supertest');
const db = require('../src/db');
// This suite owns its loopback listener. Import Express, not Jest's already-listening server.
const app = require('../src/app.js');
const { migrateUp } = require('./helpers/migrations');
const { signToken } = require('../src/auth/jwt');
const { renderFinalPdf } = require('../src/services/finalPdf');
const one = async (sql, args) => (await db.query(sql, args)).rows[0];
let server;
const api = (who, url, method = 'get') => request(server)[method]('/api/final' + url)
  .set('Authorization', 'Bearer ' + signToken({ userId: who }));
const ok = res => {
  if (res.status >= 300) throw Error(res.status + ' ' + JSON.stringify(res.body).slice(0, 600));
  return res.body;
};
jest.setTimeout(45000);

describe('FINAL dedicated workflow', () => {
  let dept, unit, admin, reporter, viewer, disabled, stranger;
  beforeAll(async () => {
    await migrateUp();
    server = app.listen(0, '127.0.0.1');
    await require('node:events').once(server, 'listening');
    dept = (await one("INSERT INTO org_department(code,name) VALUES ('F','甲部门') RETURNING id")).id;
    unit = (await one("INSERT INTO org_unit(code,name,department_id) VALUES ('U','甲部门（本级）',$1) RETURNING id", [dept])).id;
    const user = async (mail, role, permitted = true) => {
      const row = await one("INSERT INTO users(email,password_hash,unit_id,department_id,can_create_final) VALUES ($1,'-', $2,$3,$4) RETURNING id",
        [mail + '@invalid.test', unit, dept, permitted]);
      await db.query('INSERT INTO user_roles SELECT $1,id,now() FROM roles WHERE name=$2', [row.id, role]);
      return row.id;
    };
    admin = await user('a', 'admin');
    reporter = await user('r', 'reporter');
    stranger = await user('s', 'reporter');
    viewer = await user('v', 'viewer');
    disabled = await user('d', 'reporter', false);
  });
  afterAll(async () => { server?.close(); await db.pool.end(); });
  const upload = (user, caliber, raw = {}, extra = {}) => {
    const req = api(user, '/drafts', 'post').field('department_id', dept).field('caliber', caliber);
    if (caliber === 'unit') req.field('unit_id', unit);
    for (const [k,v] of Object.entries(extra)) req.field(k,v);
    return req.attach('file', Buffer.from(JSON.stringify({
      name: caliber === 'unit' ? '甲部门（本级）' : '甲部门', caliber, year: 2024, ...raw
    })), '决算.xlsx');
  };
  const grant = (enabled, who = admin) => api(who, '/grants', 'put')
    .send({ user_id: reporter, department_id: dept, enabled });
  const stamp = data => ({ revision: data.revision, snapshot: data.snapshot });
  it('requires independent department authorization, never extends budget or unit scope, and revokes immediately', async () => {
    expect((await request(server).get('/api/final/drafts')).status).toBe(401);
    expect((await upload(viewer, 'unit')).status).toBe(403);
    expect((await upload(disabled, 'unit')).status).toBe(403);
    expect((await upload(reporter, 'department')).status).toBe(403);
    expect((await grant(true, reporter)).status).toBe(403);
    expect(ok(await api(admin, '/grants')).map(x => x.user_id)).toContain(reporter);
    ok(await grant(true));
    const saved = ok(await upload(reporter, 'department'));
    ok(await api(reporter, '/drafts/' + saved.id));
    expect((await upload(reporter, 'unit', { caliber: 'department' })).status).toBe(422);
    expect((await upload(reporter, 'unit', {}, { year: '2023' })).status).toBe(422);
    expect((await upload(reporter, 'unit', {}, { evidence: 'fake' })).status).toBe(400);
    ok(await grant(false));
    expect((await api(reporter, '/drafts/' + saved.id)).status).toBe(403);
    expect(ok(await api(reporter, '/drafts')).drafts).toHaveLength(0);
    ok(await grant(true));
    await db.query('UPDATE users SET can_create_final=false WHERE id=$1', [reporter]);
    await db.query('UPDATE users SET can_create_final=true WHERE id=$1', [reporter]);
    expect((await upload(reporter, 'department')).status).toBe(403);
    expect((await one('SELECT count(*)::int n FROM report_draft')).n).toBe(0);
  });
  it('holds unresolved sources and rejects inconsistent source facts even after all blanks are filled', async () => {
    const waiting = '/drafts/' + ok(await upload(reporter, 'unit', { year: null })).id;
    const held = ok(await api(reporter, waiting));
    expect(held.pending).toBe(true);
    expect((await api(reporter, waiting + '/preview','post').send(stamp(held))).status).toBe(422);
    const bad = '/drafts/' + ok(await upload(reporter, 'unit', { error: true })).id;
    ok(await api(reporter, bad, 'patch').send({ ...stamp(ok(await api(reporter,bad))), changes: { money: 0, reason: '明细' } }));
    const saved = ok(await api(reporter,bad));
    expect(saved.ready).toBe(false);
    expect((await api(reporter,bad+'/confirm','post').send({ ...stamp(saved), confirm: true })).status).toBe(422);
  });
  it('preserves zero vs blank, isolates revisions and owner, persists exact preview bytes and protects issued versions', async () => {
    const [a,b] = (await Promise.all([upload(reporter,'unit'),upload(reporter,'unit')])).map(ok);
    expect(a.id).toBe(b.id);
    const p = '/drafts/' + a.id;
    const get = async () => ok(await api(reporter,p));
    const save = (d, changes) => api(reporter,p,'patch').send({ ...stamp(d), changes });
    const preview = d => api(reporter,p+'/preview','post').send(stamp(d));
    const confirm = (d, v) => api(reporter,p+'/confirm','post').send({ ...stamp(d), preview_id:v.id, pdf_sha:v.pdf_sha, confirm:true });
    const empty = await get();
    expect(empty.ready).toBe(false);
    expect((await save(empty, { expense: 123 })).status).toBe(400);
    expect((await save(empty, { reason: { fake:true } })).status).toBe(400);
    const blank = ok(await preview(empty));
    expect(blank.ready).toBe(false);
    expect((await confirm(empty,blank)).status).toBe(422);
    ok(await save(empty, { money: '11', reason:'核对原表' }));
    const mismatch = await get();
    expect(mismatch.ready).toBe(false);
    expect((await save(empty, { reason:'旧值' })).status).toBe(409);
    ok(await save(mismatch, { money: 0 }));
    const current = await get();
    expect(current.ready).toBe(true);
    expect(current.supplements.money).toBe('0');
    const first = ok(await preview(current));
    expect((await confirm(current,first)).status).toBe(409);
    expect((await api(stranger,p+'/preview/'+first.id)).status).toBe(404);
    expect((await api(admin,p)).status).toBe(404);
    ok(await api(reporter,p+'/preview/'+first.id));
    ok(await save(current, { reason:'更正后的补录' }));
    expect((await confirm(current,first)).status).toBe(409);
    expect((await api(reporter,p+'/preview/'+first.id)).status).toBe(409);
    const last = await get();
    renderFinalPdf.mockRejectedValueOnce(new Error('preflight failed'));
    expect((await preview(last)).status).toBe(500);
    expect((await one('SELECT count(*)::int n FROM final_version')).n).toBe(0);
    const v = ok(await preview(last));
    const pdf = ok(await api(reporter,p+'/preview/'+v.id));
    expect((await confirm(last,{...v,pdf_sha:'mixed'})).status).toBe(409);
    const [oneResult, other] = (await Promise.all([confirm(last,v),confirm(last,v)])).sort((x,y) => x.status-y.status);
    const version = ok(oneResult);
    expect(other.status).toBe(409);
    ok(await save(last,{ reason:'下一修订' }));
    const link = p + '/versions/' + version.id;
    expect(ok(await api(reporter,link))).toEqual(pdf);
    expect((await api(stranger,link)).status).toBe(404);
    await expect(db.query("UPDATE final_version SET pdf_sha='X'")).rejects.toThrow('Cannot rewrite');
    await expect(db.query("UPDATE final_draft SET source_sha='X'")).rejects.toThrow('Cannot rewrite');
    expect((await one('SELECT count(*)::int n FROM report_version')).n).toBe(0);
  });
});
