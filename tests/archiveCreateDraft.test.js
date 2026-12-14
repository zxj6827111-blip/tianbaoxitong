process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const request = require('supertest');
const app = require('../src/app');
const db = require('../src/db');
const { migrateUp } = require('./helpers/migrations');
const { hashPassword } = require('../src/auth/password');
const { buildFinalValues } = require('../src/services/reportValuesService');

const resetTables = async () => {
  await db.query(`
    TRUNCATE correction_suggestion, history_actuals, manual_inputs, report_version, validation_issues,
      line_items_reason, facts_budget, parsed_cells, report_draft, upload_job,
      org_dept_line_items, org_dept_table_data, org_dept_text_content, org_dept_annual_report,
      user_roles, users, org_unit, org_department
    RESTART IDENTITY CASCADE
  `);
};

const buildGovTableRows = (rows) => ({
  source_system: 'GovBudgetChecker',
  rows: rows.map((row, rowIndex) => ({
    row_index: rowIndex,
    cells: row.map((cell, colIndex) => {
      if (cell && typeof cell === 'object' && !Array.isArray(cell)) {
        return {
          col_index: colIndex,
          ...cell
        };
      }
      return {
        col_index: colIndex,
        raw_text: String(cell ?? '')
      };
    })
  }))
});

const createDepartmentWithUnits = async ({ unitCount = 1, codePrefix = 'ARCHIVE_DRAFT' } = {}) => {
  const departmentResult = await db.query(
    `INSERT INTO org_department (code, name)
     VALUES ($1, $2)
     RETURNING id`,
    [`${codePrefix}_DEPT`, `${codePrefix} Department`]
  );
  const deptId = departmentResult.rows[0].id;

  const unitIds = [];
  for (let index = 0; index < unitCount; index += 1) {
    const unitResult = await db.query(
      `INSERT INTO org_unit (department_id, code, name, sort_order)
       VALUES ($1, $2, $3, $4)
       RETURNING id`,
      [deptId, `${codePrefix}_UNIT_${index + 1}`, `${codePrefix} Unit ${index + 1}`, index + 1]
    );
    unitIds.push(unitResult.rows[0].id);
  }

  return { deptId, unitIds };
};

const seedUser = async ({ roleName, email, deptId, unitId = null }) => {
  const passwordHash = await hashPassword('secret');
  const userResult = await db.query(
    `INSERT INTO users (email, password_hash, display_name, unit_id, department_id)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [email, passwordHash, `${roleName}-user`, unitId, deptId]
  );

  const roleResult = await db.query('SELECT id FROM roles WHERE name = $1', [roleName]);
  await db.query(
    `INSERT INTO user_roles (user_id, role_id)
     VALUES ($1, $2)`,
    [userResult.rows[0].id, roleResult.rows[0].id]
  );

  return userResult.rows[0].id;
};

const login = async (email) => {
  const response = await request(app)
    .post('/api/auth/login')
    .send({ email, password: 'secret' });

  expect(response.status).toBe(200);
  return response.body.token;
};

const insertArchiveReport = async ({ deptId, unitId = null, year, reportType = 'BUDGET', userId, fileName = 'shared.pdf' }) => {
  const result = await db.query(
    `INSERT INTO org_dept_annual_report
       (department_id, unit_id, year, report_type, file_name, file_path, file_hash, file_size, uploaded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id`,
    [
      deptId,
      unitId,
      year,
      reportType,
      fileName,
      `/tmp/${fileName}`,
      `hash-${reportType}-${year}-${unitId || 'department'}`,
      1024,
      userId
    ]
  );

  return result.rows[0].id;
};

const insertArchiveTable = async ({ reportId, deptId, year, reportType = 'BUDGET', tableKey, rows }) => {
  const normalizedRows = Array.isArray(rows?.rows) ? rows.rows : [];
  const rowCount = normalizedRows.length;
  const colCount = normalizedRows.length > 0
    ? Math.max(
      ...normalizedRows.map((row) => Array.isArray(row?.cells) ? row.cells.length : 0),
      0
    )
    : 0;

  await db.query(
    `INSERT INTO org_dept_table_data
       (report_id, department_id, year, report_type, table_key, table_title, page_numbers, row_count, col_count, data_json)
     VALUES ($1, $2, $3, $4, $5, $6, '{1}', $7, $8, $9::jsonb)`,
    [
      reportId,
      deptId,
      year,
      reportType,
      tableKey,
      tableKey,
      rowCount,
      colCount,
      JSON.stringify(rows)
    ]
  );
};

const insertArchiveText = async ({ reportId, deptId, unitId = null, year, reportType = 'BUDGET', category, contentText }) => {
  await db.query(
    `INSERT INTO org_dept_text_content
       (department_id, unit_id, year, report_type, category, content_text, source_report_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [deptId, unitId, year, reportType, category, contentText, reportId]
  );
};

const insertSharedBudgetPayload = async ({ reportId, deptId, unitId = null, year, reportType = 'BUDGET' }) => {
  await insertArchiveTable({
    reportId,
    deptId,
    year,
    reportType,
    tableKey: 'FIN_02_income',
    rows: buildGovTableRows([
      ['单位：万元'],
      ['201', '财政拨款收入', '200', '120', '40', '20', '20']
    ])
  });

  await insertArchiveTable({
    reportId,
    deptId,
    year,
    reportType,
    tableKey: 'FIN_03_expenditure',
    rows: buildGovTableRows([
      ['单位：万元'],
      ['201', '教育支出', '200', '130', '70']
    ])
  });

  await insertArchiveTable({
    reportId,
    deptId,
    year,
    reportType,
    tableKey: 'FIN_04_fiscal_grant_total',
    rows: buildGovTableRows([
      ['单位：万元'],
      ['支出总计', '200', '', '150', '140', '10', '0']
    ])
  });

  await insertArchiveTable({
    reportId,
    deptId,
    year,
    reportType,
    tableKey: 'FIN_05_general_public_budget',
    rows: buildGovTableRows([['单位：万元']])
  });

  await insertArchiveTable({
    reportId,
    deptId,
    year,
    reportType,
    tableKey: 'FIN_06_basic_expenditure',
    rows: buildGovTableRows([['单位：万元']])
  });

  await insertArchiveText({
    reportId,
    deptId,
    unitId,
    year,
    reportType,
    category: 'FUNCTION',
    contentText: '负责预算编制、资金统筹与绩效管理。'
  });

  await insertArchiveText({
    reportId,
    deptId,
    unitId,
    year,
    reportType,
    category: 'EXPLANATION',
    contentText: `${year}年预算收支情况说明。`
  });

  await insertArchiveText({
    reportId,
    deptId,
    unitId,
    year,
    reportType,
    category: 'EXPLANATION_CHANGE_REASON',
    contentText: '主要原因是新增重点项目支出。'
  });
};

describe('archive shared report create draft', () => {
  beforeAll(async () => {
    await migrateUp();
  });

  beforeEach(async () => {
    await resetTables();
  });

  afterEach(async () => {
    await resetTables();
  });

  afterAll(async () => {
    await db.pool.end();
  });

  it('creates a unit-scope draft from shared archive report and loads shared facts', async () => {
    const { deptId, unitIds } = await createDepartmentWithUnits({ codePrefix: 'UNIT_SCOPE' });
    const unitId = unitIds[0];
    const adminEmail = 'archive-admin-unit@example.com';
    const adminUserId = await seedUser({ roleName: 'admin', email: adminEmail, deptId, unitId });
    const token = await login(adminEmail);

    const reportId = await insertArchiveReport({
      deptId,
      unitId,
      year: 2025,
      reportType: 'BUDGET',
      userId: adminUserId,
      fileName: 'unit-budget.pdf'
    });
    await insertSharedBudgetPayload({ reportId, deptId, unitId, year: 2025, reportType: 'BUDGET' });

    const response = await request(app)
      .post(`/api/admin/archives/reports/${reportId}/create-draft`)
      .set('Authorization', `Bearer ${token}`)
      .send({});

    expect(response.status).toBe(201);
    expect(response.body.created).toBe(true);
    expect(response.body.reused).toBe(false);
    expect(response.body.unit_id).toBe(String(unitId));
    expect(response.body.stage).toBe('BUDGET');
    expect(response.body.caliber).toBe('unit');

    const uploadResult = await db.query(
      `SELECT unit_id, year, caliber, file_name, status, stage
       FROM upload_job
       WHERE id = $1`,
      [response.body.upload_id]
    );
    expect(uploadResult.rowCount).toBe(1);
    expect(String(uploadResult.rows[0].unit_id)).toBe(String(unitId));
    expect(uploadResult.rows[0].caliber).toBe('unit');
    expect(uploadResult.rows[0].status).toBe('PARSED');
    expect(uploadResult.rows[0].stage).toBe('BUDGET');

    const manualInputsResult = await db.query(
      `SELECT key, value_text
       FROM manual_inputs
       WHERE draft_id = $1
       ORDER BY key`,
      [response.body.draft_id]
    );
    const manualInputMap = new Map(manualInputsResult.rows.map((row) => [row.key, row.value_text]));
    expect(manualInputMap.get('main_functions')).toContain('负责预算编制');
    expect(manualInputMap.get('budget_explanation')).toContain('预算收支情况说明');
    expect(manualInputMap.get('budget_change_reason')).toContain('新增重点项目支出');

    const payload = await buildFinalValues(response.body.draft_id);
    expect(payload).toBeTruthy();
    expect(payload.draft.stage).toBe('BUDGET');
    expect(payload.values.facts.budget_revenue_total).toBe(200 * 10000);
    expect(payload.values.facts.budget_expenditure_total).toBe(200 * 10000);
    expect(payload.values.manual_inputs.main_functions.value_text).toContain('负责预算编制');
    expect(payload.values.manual_inputs.budget_explanation.value_text).toContain('预算收支情况说明');
  });

  it('creates a department-scope draft with target_unit_id and keeps department caliber', async () => {
    const { deptId, unitIds } = await createDepartmentWithUnits({ unitCount: 2, codePrefix: 'DEPT_SCOPE' });
    const adminEmail = 'archive-admin-dept@example.com';
    const adminUserId = await seedUser({ roleName: 'admin', email: adminEmail, deptId, unitId: unitIds[0] });
    const token = await login(adminEmail);

    const reportId = await insertArchiveReport({
      deptId,
      unitId: null,
      year: 2025,
      reportType: 'BUDGET',
      userId: adminUserId,
      fileName: 'department-budget.pdf'
    });
    await insertSharedBudgetPayload({ reportId, deptId, unitId: null, year: 2025, reportType: 'BUDGET' });

    const response = await request(app)
      .post(`/api/admin/archives/reports/${reportId}/create-draft`)
      .set('Authorization', `Bearer ${token}`)
      .send({ target_unit_id: unitIds[1] });

    expect(response.status).toBe(201);
    expect(response.body.created).toBe(true);
    expect(response.body.unit_id).toBe(String(unitIds[1]));
    expect(response.body.caliber).toBe('department');

    const uploadResult = await db.query(
      `SELECT unit_id, caliber, stage
       FROM upload_job
       WHERE id = $1`,
      [response.body.upload_id]
    );
    expect(String(uploadResult.rows[0].unit_id)).toBe(String(unitIds[1]));
    expect(uploadResult.rows[0].caliber).toBe('department');
    expect(uploadResult.rows[0].stage).toBe('BUDGET');

    const payload = await buildFinalValues(response.body.draft_id);
    expect(payload.values.facts.budget_revenue_total).toBe(200 * 10000);
  });

  it('reuses an existing archive-backed draft on repeated calls', async () => {
    const { deptId, unitIds } = await createDepartmentWithUnits({ codePrefix: 'REUSE_SCOPE' });
    const unitId = unitIds[0];
    const adminEmail = 'archive-admin-reuse@example.com';
    const adminUserId = await seedUser({ roleName: 'admin', email: adminEmail, deptId, unitId });
    const token = await login(adminEmail);

    const reportId = await insertArchiveReport({
      deptId,
      unitId,
      year: 2025,
      reportType: 'BUDGET',
      userId: adminUserId,
      fileName: 'reuse-budget.pdf'
    });
    await insertSharedBudgetPayload({ reportId, deptId, unitId, year: 2025, reportType: 'BUDGET' });

    const firstResponse = await request(app)
      .post(`/api/admin/archives/reports/${reportId}/create-draft`)
      .set('Authorization', `Bearer ${token}`)
      .send({});
    const secondResponse = await request(app)
      .post(`/api/admin/archives/reports/${reportId}/create-draft`)
      .set('Authorization', `Bearer ${token}`)
      .send({});

    expect(firstResponse.status).toBe(201);
    expect(secondResponse.status).toBe(200);
    expect(secondResponse.body.reused).toBe(true);
    expect(secondResponse.body.created).toBe(false);
    expect(secondResponse.body.draft_id).toBe(firstResponse.body.draft_id);
    expect(secondResponse.body.upload_id).toBe(firstResponse.body.upload_id);

    const draftCountResult = await db.query('SELECT COUNT(*) AS count FROM report_draft');
    const uploadCountResult = await db.query('SELECT COUNT(*) AS count FROM upload_job');
    expect(Number(draftCountResult.rows[0].count)).toBe(1);
    expect(Number(uploadCountResult.rows[0].count)).toBe(1);
  });

  it('supports FINAL archive reports without falling back to BUDGET shared data', async () => {
    const { deptId, unitIds } = await createDepartmentWithUnits({ codePrefix: 'FINAL_SCOPE' });
    const unitId = unitIds[0];
    const adminEmail = 'archive-admin-final@example.com';
    const adminUserId = await seedUser({ roleName: 'admin', email: adminEmail, deptId, unitId });
    const token = await login(adminEmail);

    const reportId = await insertArchiveReport({
      deptId,
      unitId,
      year: 2025,
      reportType: 'FINAL',
      userId: adminUserId,
      fileName: 'unit-final.pdf'
    });
    await insertSharedBudgetPayload({ reportId, deptId, unitId, year: 2025, reportType: 'FINAL' });

    const response = await request(app)
      .post(`/api/admin/archives/reports/${reportId}/create-draft`)
      .set('Authorization', `Bearer ${token}`)
      .send({});

    expect(response.status).toBe(201);
    expect(response.body.stage).toBe('FINAL');

    const payload = await buildFinalValues(response.body.draft_id);
    expect(payload.draft.stage).toBe('FINAL');
    expect(payload.values.facts.budget_revenue_total).toBe(200 * 10000);
    expect(payload.values.manual_inputs.budget_explanation.value_text).toContain('预算收支情况说明');
  });

  it('rejects reporter access to archive create-draft endpoint', async () => {
    const { deptId, unitIds } = await createDepartmentWithUnits({ codePrefix: 'REPORTER_SCOPE' });
    const unitId = unitIds[0];
    const adminUserId = await seedUser({ roleName: 'admin', email: 'archive-admin-owner@example.com', deptId, unitId });
    const reporterEmail = 'archive-reporter@example.com';
    await seedUser({ roleName: 'reporter', email: reporterEmail, deptId, unitId });
    const reporterToken = await login(reporterEmail);

    const reportId = await insertArchiveReport({
      deptId,
      unitId,
      year: 2025,
      reportType: 'BUDGET',
      userId: adminUserId,
      fileName: 'reporter-budget.pdf'
    });
    await insertSharedBudgetPayload({ reportId, deptId, unitId, year: 2025, reportType: 'BUDGET' });

    const response = await request(app)
      .post(`/api/admin/archives/reports/${reportId}/create-draft`)
      .set('Authorization', `Bearer ${reporterToken}`)
      .send({});

    expect(response.status).toBe(403);
  });
});
