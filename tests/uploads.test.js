process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const request = require('supertest');
const fs = require('node:fs/promises');
const { namedBudget } = require('./helpers/namedBudget');
const { getUploadFilePath } = require('../src/services/uploadStorage');
const ExcelJS = require('exceljs');
const app = require('../src/app');
const db = require('../src/db');
const { migrateUp } = require('./helpers/migrations');
const { hashPassword } = require('../src/auth/password');
const { generateSampleUnitBuffer } = require('../scripts/gen_sample_unit_xlsx');

const seedReporter = async () => {
  const department = await db.query(
    `INSERT INTO org_department (code, name)
     VALUES ($1, $2)
     RETURNING id`,
    ['D100', 'Test Department']
  );
  const deptId = department.rows[0].id;

  const unit = await db.query(
    `INSERT INTO org_unit (department_id, code, name)
     VALUES ($1, $2, $3)
     RETURNING id`,
    [deptId, 'U100', 'Test Unit']
  );

  const passwordHash = await hashPassword('secret');
  const user = await db.query(
    `INSERT INTO users (email, password_hash, display_name, unit_id, department_id)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    ['reporter@example.com', passwordHash, 'Reporter', unit.rows[0].id, deptId]
  );

  const role = await db.query('SELECT id FROM roles WHERE name = $1', ['reporter']);
  await db.query(
    `INSERT INTO user_roles (user_id, role_id)
     VALUES ($1, $2)`,
    [user.rows[0].id, role.rows[0].id]
  );

  return { userId: user.rows[0].id };
};

const seedAdmin = async () => {
  const department = await db.query(
    `INSERT INTO org_department (code, name)
     VALUES ($1, $2)
     RETURNING id`,
    ['D200', 'Admin Department']
  );
  const deptId = department.rows[0].id;

  const unit = await db.query(
    `INSERT INTO org_unit (department_id, code, name)
     VALUES ($1, $2, $3)
     RETURNING id`,
    [deptId, 'U200', 'Admin Default Unit']
  );

  const passwordHash = await hashPassword('secret');
  const user = await db.query(
    `INSERT INTO users (email, password_hash, display_name, unit_id, department_id)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    ['admin@example.com', passwordHash, 'Admin', null, null]
  );

  const role = await db.query('SELECT id FROM roles WHERE name = $1', ['admin']);
  await db.query(
    `INSERT INTO user_roles (user_id, role_id)
     VALUES ($1, $2)`,
    [user.rows[0].id, role.rows[0].id]
  );

  return { userId: user.rows[0].id, departmentId: deptId, unitId: unit.rows[0].id };
};

const loginReporter = async () => {
  await seedReporter();
  const response = await request(app)
    .post('/api/auth/login')
    .send({ email: 'reporter@example.com', password: 'secret' });

  return response.body.token;
};

const loginAdmin = async () => {
  const seeded = await seedAdmin();
  const response = await request(app)
    .post('/api/auth/login')
    .send({ email: 'admin@example.com', password: 'secret' });

  return { token: response.body.token, seeded };
};

describe('uploads and parsing', () => {
  beforeAll(async () => {
    await migrateUp();
  });

  beforeEach(async () => {
    await db.query(`
      TRUNCATE manual_inputs, report_version, report_draft, facts_budget, parsed_cells, upload_job,
        user_roles, users, org_unit, org_department
      RESTART IDENTITY CASCADE
    `);
  });

  afterAll(async () => {
    await db.pool.end();
  });

  it('uploads, parses, and creates draft with facts', async () => {
    const token = await loginReporter();
    const buffer = namedBudget('Test Unit');

    const uploadResponse = await request(app)
      .post('/api/uploads')
      .set('Authorization', `Bearer ${token}`)
      .field('year', '2024')
      .attach('file', buffer, 'sample_unit.xlsx');

    expect(uploadResponse.status).toBe(201);
    expect(uploadResponse.body.upload_id).toBeTruthy();
    expect(uploadResponse.body.file_hash).toBeTruthy();

    const parseResponse = await request(app)
      .post(`/api/uploads/${uploadResponse.body.upload_id}/parse`)
      .set('Authorization', `Bearer ${token}`)
      .send();

    expect(parseResponse.status).toBe(200);
    expect(parseResponse.body.draft_id).toBeTruthy();
    expect(parseResponse.body.extracted_keys_count).toBeGreaterThanOrEqual(10);

    const parsedCellsResult = await db.query(
      'SELECT COUNT(*) AS count, COUNT(anchor) AS anchor_count FROM parsed_cells WHERE upload_id = $1',
      [uploadResponse.body.upload_id]
    );
    expect(Number(parsedCellsResult.rows[0].count)).toBeGreaterThanOrEqual(12);
    expect(Number(parsedCellsResult.rows[0].anchor_count)).toBeGreaterThan(0);

    const factsResult = await db.query(
      'SELECT key, value_numeric, evidence FROM facts_budget WHERE upload_id = $1 ORDER BY key',
      [uploadResponse.body.upload_id]
    );
    expect(factsResult.rows.length).toBeGreaterThanOrEqual(10);

    const revenueTotal = factsResult.rows.find((row) => row.key === 'budget_revenue_total');
    expect(Number(revenueTotal.value_numeric)).toBeCloseTo(11000000, 2);
    expect(revenueTotal.evidence).toBeTruthy();

    const draftResult = await db.query(
      'SELECT unit_id, year, template_version, status, upload_id FROM report_draft WHERE id = $1',
      [parseResponse.body.draft_id]
    );
    expect(draftResult.rowCount).toBe(1);
    expect(draftResult.rows[0].template_version).toBe('shanghai_budget_r1');
    expect(draftResult.rows[0].upload_id).toBe(uploadResponse.body.upload_id);

    const draftApiResponse = await request(app)
      .get(`/api/drafts/${parseResponse.body.draft_id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(draftApiResponse.status).toBe(200);
    expect(draftApiResponse.body.facts_budget.items.length).toBeGreaterThanOrEqual(10);
  });

  it('returns scoped upload options for reporter with managed units', async () => {
    const department = await db.query(
      `INSERT INTO org_department (code, name)
       VALUES ($1, $2)
       RETURNING id`,
      ['D_SCOPE_OPT', 'Scope Options Department']
    );
    const deptId = department.rows[0].id;

    const firstUnit = await db.query(
      `INSERT INTO org_unit (department_id, code, name)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [deptId, 'U_SCOPE_OPT_A', 'Scope Unit A']
    );
    const secondUnit = await db.query(
      `INSERT INTO org_unit (department_id, code, name)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [deptId, 'U_SCOPE_OPT_B', 'Scope Unit B']
    );

    const passwordHash = await hashPassword('secret');
    const userResult = await db.query(
      `INSERT INTO users (email, password_hash, display_name, unit_id, department_id, managed_unit_ids)
       VALUES ($1, $2, $3, $4, $5, $6::uuid[])
       RETURNING id`,
      ['scope-options@example.com', passwordHash, 'scope-options', null, deptId, [firstUnit.rows[0].id, secondUnit.rows[0].id]]
    );
    const role = await db.query('SELECT id FROM roles WHERE name = $1', ['reporter']);
    await db.query(
      `INSERT INTO user_roles (user_id, role_id)
       VALUES ($1, $2)`,
      [userResult.rows[0].id, role.rows[0].id]
    );

    const loginResponse = await request(app)
      .post('/api/auth/login')
      .send({ email: 'scope-options@example.com', password: 'secret' });
    expect(loginResponse.status).toBe(200);

    const response = await request(app)
      .get('/api/uploads/scope-options')
      .set('Authorization', `Bearer ${loginResponse.body.token}`);

    expect(response.status).toBe(200);
    expect(response.body.default_department_id).toBe(String(deptId));
    expect(Array.isArray(response.body.departments)).toBe(true);
    expect(Array.isArray(response.body.units)).toBe(true);
    expect(response.body.units.length).toBe(2);
    expect(response.body.units.every((unit) => String(unit.department_id) === String(deptId))).toBe(true);
  });

  it('preserves original and independent draft on rejected re-upload or deletion of a verified source', async () => {
    const token = await loginReporter();
    const upload = bytes => request(app).post('/api/uploads').set('Authorization', `Bearer ${token}`)
      .field('year', '2024').attach('file', bytes, 'sample_unit.xlsx');
    const good = namedBudget('Test Unit');
    const accepted = await upload(good);
    expect(accepted.status).toBe(201);
    const { upload_id, draft_id } = accepted.body;
    const oldSample = await generateSampleUnitBuffer({ year: 2024 });
    const rejected = await upload(oldSample);
    expect(rejected.status).toBe(422);
    expect(rejected.body.code).toBe('MISSING_SHEET');
    expect(rejected.body.upload_id).toBeUndefined();
    const deletion = await request(app).delete('/api/drafts/' + draft_id).set('Authorization', `Bearer ${token}`);
    expect(deletion.status).toBe(409);
    expect(deletion.body.code).toBe('DRAFT_DELETE_FORBIDDEN');
    expect((await db.query('SELECT upload_id FROM report_draft')).rows).toEqual([{ upload_id }]);
    expect((await db.query('SELECT id FROM upload_job')).rows).toEqual([{ id: upload_id }]);
    expect((await fs.readFile(getUploadFilePath(upload_id, 'sample_unit.xlsx'))).equals(good)).toBe(true);
  });

  it('deletes a legacy unfrozen draft and removes related upload data', async () => {
    const token = await loginReporter();
    // Only old unverified mutable drafts are explicitly deletable.
    const { rows: [job] } = await db.query(`INSERT INTO upload_job
      (unit_id,year,caliber,file_name,file_hash,status)
      SELECT id,2024,'unit','legacy.xlsx','legacy-only','PARSED' FROM org_unit WHERE code='U100'
      RETURNING id,unit_id`);
    const uploadId = job.id;
    const { rows: [draft] } = await db.query(`INSERT INTO report_draft
      (unit_id,year,template_version,upload_id) VALUES ($1,2024,'shanghai_v1',$2) RETURNING id`, [job.unit_id, uploadId]);
    const draftId = draft.id;
    await db.query("INSERT INTO parsed_cells(upload_id,sheet_name,cell_address) VALUES ($1,'预算汇总','B6')", [uploadId]);
    await db.query(`INSERT INTO facts_budget(upload_id,unit_id,year,key,value_numeric,provenance)
      VALUES ($1,$2,2024,'budget_revenue_total',11000000,'upload_excel')`, [uploadId, job.unit_id]);
    await db.query("INSERT INTO manual_inputs(draft_id,key,value_text) VALUES ($1,'main_functions','机构职责')", [draftId]);

    const deleteResponse = await request(app)
      .delete(`/api/drafts/${draftId}`)
      .set('Authorization', `Bearer ${token}`);

    expect(deleteResponse.status).toBe(200);
    expect(deleteResponse.body.deleted).toBe(true);
    expect(deleteResponse.body.removed_upload).toBe(true);

    const draftResult = await db.query('SELECT id FROM report_draft WHERE id = $1', [draftId]);
    expect(draftResult.rowCount).toBe(0);

    const uploadResult = await db.query('SELECT id FROM upload_job WHERE id = $1', [uploadId]);
    expect(uploadResult.rowCount).toBe(0);

    const parsedCellsResult = await db.query('SELECT COUNT(*)::int AS count FROM parsed_cells WHERE upload_id = $1', [uploadId]);
    expect(parsedCellsResult.rows[0].count).toBe(0);

    const factsResult = await db.query('SELECT COUNT(*)::int AS count FROM facts_budget WHERE upload_id = $1', [uploadId]);
    expect(factsResult.rows[0].count).toBe(0);

    const manualInputsResult = await db.query('SELECT COUNT(*)::int AS count FROM manual_inputs WHERE draft_id = $1', [draftId]);
    expect(manualInputsResult.rows[0].count).toBe(0);
  }, 20000);

  it('rejects deleting submitted/generate-stage drafts', async () => {
    const token = await loginReporter();
    const buffer = namedBudget('Test Unit');

    const uploadResponse = await request(app)
      .post('/api/uploads')
      .set('Authorization', `Bearer ${token}`)
      .field('year', '2024')
      .attach('file', buffer, 'sample_unit_forbidden_delete.xlsx');

    expect(uploadResponse.status).toBe(201);

    const parseResponse = await request(app)
      .post(`/api/uploads/${uploadResponse.body.upload_id}/parse`)
      .set('Authorization', `Bearer ${token}`)
      .send();

    expect(parseResponse.status).toBe(200);
    const draftId = parseResponse.body.draft_id;

    await db.query('UPDATE report_draft SET status = $1 WHERE id = $2', ['SUBMITTED', draftId]);

    const deleteResponse = await request(app)
      .delete(`/api/drafts/${draftId}`)
      .set('Authorization', `Bearer ${token}`);

    expect(deleteResponse.status).toBe(409);
    expect(deleteResponse.body.code).toBe('DRAFT_DELETE_FORBIDDEN');

    const draftResult = await db.query('SELECT status FROM report_draft WHERE id = $1', [draftId]);
    expect(draftResult.rowCount).toBe(1);
    expect(draftResult.rows[0].status).toBe('SUBMITTED');
  });

  it('returns 422 when required sheet is missing', async () => {
    const token = await loginReporter();

    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('其他表');
    const buffer = await workbook.xlsx.writeBuffer();

    const uploadResponse = await request(app)
      .post('/api/uploads')
      .set('Authorization', `Bearer ${token}`)
      .field('year', '2024')
      .attach('file', buffer, 'missing_sheet.xlsx');

    // Upload is atomic: a failed parse has no id and creates no draft.
    expect(uploadResponse.status).toBe(422);
    expect(uploadResponse.body.code).toBe('MISSING_SHEET');
    expect(uploadResponse.body.details.evidence.sheet_name).toBe('预算汇总');
    expect(uploadResponse.body.upload_id).toBeUndefined();
    const noId = await request(app).post('/api/uploads/undefined/parse').set('Authorization', `Bearer ${token}`);
    expect(noId.status).toBe(422);
    expect(noId.body.code).toBe('INVALID_UPLOAD_ID');
    expect((await db.query('SELECT id FROM upload_job')).rowCount).toBe(0);
  });

  it('requires explicit department scope and never assigns a rollup to the first unit', async () => {
    const { token, seeded } = await loginAdmin();
    const buffer = namedBudget('Admin Department', 'department');
    const ambiguous = await request(app).post('/api/uploads')
      .set('Authorization', `Bearer ${token}`).field('year', '2024')
      .field('department_id', seeded.departmentId).attach('file', buffer, 'ambiguous.xlsx');
    expect(ambiguous.status).toBe(422);
    const wrong = await request(app).post('/api/uploads')
      .set('Authorization', `Bearer ${token}`).field('year', '2024').field('caliber', 'department')
      .field('department_id', seeded.departmentId).attach('file', namedBudget('Admin Default Unit'), 'unit.xlsx');
    expect(wrong.status).toBe(422);
    expect(wrong.body.code).toBe('CALIBER_MISMATCH');

    const uploadResponse = await request(app)
      .post('/api/uploads')
      .set('Authorization', `Bearer ${token}`)
      .field('year', '2024')
      .field('department_id', seeded.departmentId)
      .field('caliber', 'department')
      .attach('file', buffer, 'admin_department_scope.xlsx');

    expect(uploadResponse.status).toBe(201);
    expect(uploadResponse.body.upload_id).toBeTruthy();

    const uploadJobResult = await db.query(
      'SELECT unit_id, budget_department_id, caliber FROM upload_job WHERE id = $1',
      [uploadResponse.body.upload_id]
    );
    expect(uploadJobResult.rowCount).toBe(1);
    expect(uploadJobResult.rows[0].budget_department_id).toBe(seeded.departmentId);
    expect(uploadJobResult.rows[0].unit_id).toBeNull();
    expect((await db.query('SELECT id FROM upload_job')).rowCount).toBe(1);
    expect(uploadJobResult.rows[0].caliber).toBe('department');
  });
});
