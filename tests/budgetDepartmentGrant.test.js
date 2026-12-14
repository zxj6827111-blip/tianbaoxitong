process.env.JWT_SECRET = 'test-only-budget-rollup';
process.env.REQUEST_LOG = 'off';
const { randomUUID } = require('node:crypto');
const request = require('supertest');
const app = require('../src/app');
const db = require('../src/db');
const { signToken } = require('../src/auth/jwt');
const { migrateUp } = require('./helpers/migrations');
const { create } = require('./helpers/createBudgetSource');

jest.setTimeout(30000);
describe('explicit, exclusive budget department grant', () => {
  let a, b, unit, admin, department, neighbor, reporter, legacy;
  const query = async (sql, params) => (await db.query(sql, params)).rows[0];
  const api = (who, url, method = 'get') => request(app)[method]('/api/' + url).set('Authorization', 'Bearer ' + who.token);
  const provision = async (name, scope) => {
    const account = { email: name + '@example.invalid', password: 'isolated-test', role: 'reporter', ...scope };
    const saved = await api(admin, 'admin/users', 'post').send(account).expect(201);
    const { body } = await request(app).post('/api/auth/login').send(account).expect(200);
    expect(body.user.budget_department_id).toBe(saved.body.user.budget_department_id);
    return body;
  };
  const seed = async (role, parent = null) => {
    const { id } = await query("INSERT INTO users(email,password_hash,department_id) VALUES ($1,'disabled',$2) RETURNING id", [randomUUID(), parent]);
    await db.query('INSERT INTO user_roles(user_id,role_id) SELECT $1,id FROM roles WHERE name=$2', [id, role]);
    return { token: signToken({ userId: id }) };
  };
  const upload = (who, owner = a, id = null) => {
    const req = api(who, 'uploads', 'post').field('year', '2025').field('department_id', owner).field('caliber', id ? 'unit' : 'department');
    if (id) req.field('unit_id', id);
    return req.attach('file', create(undefined, id ? 'unit' : 'department'), 'budget.xlsx');
  };
  beforeAll(async () => {
    await migrateUp();
    a = (await query("INSERT INTO org_department(code,name) VALUES ('D1','试验机构') RETURNING id")).id;
    b = (await query("INSERT INTO org_department(code,name) VALUES ('D2','邻部门') RETURNING id")).id;
    unit = (await query("INSERT INTO org_unit(code,name,department_id) VALUES ('U1','试验机构（本部）',$1) RETURNING id", [a])).id;
    admin = await seed('admin');
    legacy = await seed('reporter', a);
    department = await provision('userA', { budget_department_id: a });
    neighbor = await provision('userB', { budget_department_id: b });
    reporter = await provision('unit', { department_id: a, unit_id: unit });
  });
  afterAll(async () => { await db.pool.end(); });
  it('does not infer a grant from parent membership or allow mixed scopes', async () => {
    expect(department.user).toMatchObject({ budget_department_id: a, department_id: null, unit_id: null,
      managed_unit_ids: [], can_create_budget: true, can_create_final: false });
    const scope = (await api(department, 'uploads/scope-options').expect(200)).body;
    expect(scope).toMatchObject({ departments: [{ id: a, name: '试验机构' }], units: [], default_department_id: a, default_unit_id: null });
    await api(reporter, 'admin/users/' + reporter.user.id, 'put').send({ budget_department_id: a }).expect(403);
    for (const conflict of [{ department_id: a }, { unit_id: unit }, { managed_unit_ids: [unit] },
      { role: 'viewer' }, { can_create_final: true }, { can_create_budget: false }, { budget_department_id: randomUUID() }]) {
      await api(admin, 'admin/users', 'post').send({ email: randomUUID(), password: 'unused', budget_department_id: a, ...conflict }).expect(400);
    }
    await api(department, 'dashboard/years').expect(403);
    await api(department, 'history/lookup?unit_id=' + unit).expect(403);
    await upload(legacy).expect(403);
    await upload(reporter).expect(403);
    await upload(department, b).expect(403);
    await upload(department, a, unit).expect(403);
  });
  it('keeps unit and verified roll-up drafts separate, with no alias through stale or legacy routes', async () => {
    const { body: owner } = await upload(department).expect(201);
    const { body: other } = await upload(reporter, a, unit).expect(201);
    const url = 'drafts/' + owner.draft_id;
    const parse = 'uploads/' + owner.upload_id + '/parse';
    expect((await upload(department).expect(201)).body).toMatchObject({ draft_id: owner.draft_id, reused: true });
    await api(department, parse, 'post').expect(200);
    const { body } = await api(department, url).expect(200);
    expect(body.draft).toMatchObject({ budget_department_id: a, unit_id: null, caliber: 'department' });
    expect((await api(department, 'drafts').expect(200)).body.drafts.map(d => d.id)).toEqual([owner.draft_id]);
    await api(department, 'drafts?unit_id=' + unit).expect(403);
    await api(department, 'drafts?department_id=' + b).expect(403);
    await api(department, 'drafts/' + other.draft_id).expect(403);
    await api(department, 'uploads/' + other.upload_id + '/parse', 'post').expect(403);
    await api(department, url + '/budget-tables-diagnose').expect(200);
    await api(department, 'drafts/' + randomUUID()).expect(404);
    await api(department, 'drafts/undefined').expect(400);
    await api(department, url + '/copy-previous', 'post').send({ source_draft_id: other.draft_id }).expect(403);
    await api(department, url + '/manual-inputs', 'patch').send({ if_match_updated_at: '2020-01-01T00:00:00Z', inputs: [] }).expect(409);
    await api(reporter, 'drafts/' + other.draft_id).expect(200);
    for (const who of [neighbor, reporter, legacy]) {
      expect((await api(who, 'drafts').expect(200)).body.drafts.map(d => d.id)).not.toContain(owner.draft_id);
      await api(who, url).expect(403);
      await api(who, url + '/budget-tables').expect(403);
      await api(who, parse, 'post').expect(403);
      await api(who, url + '/manual-inputs', 'patch').send({ inputs: [] }).expect(403);
      for (const step of ['validate', 'submit', 'preview', 'generate']) await api(who, url + '/' + step, 'post').send({}).expect(403);
    }
    // A stale/draft-only version may never be used as the formal artifact,
    // even if it still has a report ID and a known location.
    const version = await query("INSERT INTO report_version(draft_id,version_no,template_version,draft_snapshot_hash,is_frozen) VALUES($1,1,'budget','test',false) RETURNING id", [owner.draft_id]);
    const download = 'report_versions/' + version.id + '/download/pdf';
    await api(department, download).expect(409);
    for (const who of [neighbor, reporter, legacy]) await api(who, download).expect(403);
    const userRoute = 'admin/users/' + department.user.id;
    await api(admin, userRoute, 'put').send({ budget_department_id: b }).expect(200);
    await api(department, url).expect(403); // also the original creator, same login token
    await api(admin, userRoute, 'put').send({ budget_department_id: null }).expect(200);
    await api(department, 'drafts').expect(403);
    await api(department, download).expect(403);
    await api(department, parse, 'post').expect(403);
    await api(admin, url).expect(200);
  });
});
