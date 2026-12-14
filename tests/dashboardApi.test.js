process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const request = require('supertest');
const app = require('../src/app');
const db = require('../src/db');
const { migrateUp } = require('./helpers/migrations');
const { hashPassword } = require('../src/auth/password');
const { clearDashboardCache } = require('../src/services/dashboardService');

const resetTables = async () => {
  clearDashboardCache();
  await db.query(`
    TRUNCATE
      archive_preview_batch,
      org_dept_text_content,
      org_dept_line_items,
      org_dept_table_data,
      org_dept_annual_report,
      user_roles,
      users,
      org_unit,
      org_department
    RESTART IDENTITY CASCADE
  `);
};

const createDepartment = async ({ code, name }) => {
  const result = await db.query(
    `INSERT INTO org_department (code, name)
     VALUES ($1, $2)
     RETURNING id`,
    [code, name]
  );
  return result.rows[0].id;
};

const createUnit = async ({ departmentId, code, name }) => {
  const result = await db.query(
    `INSERT INTO org_unit (department_id, code, name)
     VALUES ($1, $2, $3)
     RETURNING id`,
    [departmentId, code, name]
  );
  return result.rows[0].id;
};

const seedUserWithRole = async ({ email, roleName, unitId = null, departmentId = null }) => {
  const passwordHash = await hashPassword('secret');
  const result = await db.query(
    `INSERT INTO users (email, password_hash, display_name, unit_id, department_id)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [email, passwordHash, email, unitId, departmentId]
  );
  const userId = result.rows[0].id;
  const roleResult = await db.query('SELECT id FROM roles WHERE name = $1', [roleName]);
  await db.query(
    `INSERT INTO user_roles (user_id, role_id)
     VALUES ($1, $2)`,
    [userId, roleResult.rows[0].id]
  );
  return userId;
};

const login = async (email) => {
  const response = await request(app)
    .post('/api/auth/login')
    .send({ email, password: 'secret' });

  expect(response.status).toBe(200);
  return response.body.token;
};

const createReport = async ({ departmentId, unitId, year, reportType = 'BUDGET', fileName }) => {
  const result = await db.query(
    `INSERT INTO org_dept_annual_report
       (department_id, unit_id, year, report_type, file_name, file_path, file_hash, file_size)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id`,
    [
      departmentId,
      unitId,
      year,
      reportType,
      fileName,
      `/tmp/${fileName}`,
      `hash-${fileName}`,
      1024
    ]
  );
  return result.rows[0].id;
};

const insertTable = async ({ reportId, departmentId, year, reportType = 'BUDGET', tableKey, rows }) => {
  await db.query(
    `INSERT INTO org_dept_table_data
       (report_id, department_id, year, report_type, table_key, table_title, page_numbers, row_count, col_count, data_json)
     VALUES ($1, $2, $3, $4, $5, $6, '{1}', $7, $8, $9::jsonb)`,
    [
      reportId,
      departmentId,
      year,
      reportType,
      tableKey,
      tableKey,
      rows.length,
      rows.reduce((max, row) => Math.max(max, Array.isArray(row) ? row.length : 0), 0),
      JSON.stringify(rows)
    ]
  );
};

const insertLineItem = async ({
  reportId,
  departmentId,
  year,
  reportType = 'BUDGET',
  rowIndex,
  classCode = null,
  typeCode = null,
  itemCode = null,
  itemName = null,
  valuesJson = {}
}) => {
  await db.query(
    `INSERT INTO org_dept_line_items
       (report_id, department_id, year, report_type, table_key, row_index, class_code, type_code, item_code, item_name, values_json)
     VALUES ($1, $2, $3, $4, 'general_budget', $5, $6, $7, $8, $9, $10::jsonb)`,
    [
      reportId,
      departmentId,
      year,
      reportType,
      rowIndex,
      classCode,
      typeCode,
      itemCode,
      itemName,
      JSON.stringify(valuesJson)
    ]
  );
};

const seedDashboardDataset = async () => {
  const departmentAId = await createDepartment({ code: 'D901', name: '部门A' });
  const departmentBId = await createDepartment({ code: 'D902', name: '部门B' });

  const unitAId = await createUnit({ departmentId: departmentAId, code: 'U901A', name: '单位A' });
  const unitBId = await createUnit({ departmentId: departmentAId, code: 'U901B', name: '单位B' });
  const unitCId = await createUnit({ departmentId: departmentBId, code: 'U902A', name: '单位C' });

  const report2024AId = await createReport({
    departmentId: departmentAId,
    unitId: unitAId,
    year: 2024,
    fileName: 'deptA-2024.pdf'
  });
  const report2025AId = await createReport({
    departmentId: departmentAId,
    unitId: unitAId,
    year: 2025,
    fileName: 'deptA-2025.pdf'
  });
  const report2025CId = await createReport({
    departmentId: departmentBId,
    unitId: unitCId,
    year: 2025,
    fileName: 'deptB-2025.pdf'
  });

  await insertTable({
    reportId: report2024AId,
    departmentId: departmentAId,
    year: 2024,
    tableKey: 'budget_summary',
    rows: [
      ['单位：万元'],
      ['收入总计', '1000', '支出总计', '900'],
      ['财政拨款收入', '700', '基本支出', '500'],
      ['事业收入', '200', '项目支出', '400'],
      ['其他收入', '100', '', '']
    ]
  });

  await insertTable({
    reportId: report2025AId,
    departmentId: departmentAId,
    year: 2025,
    tableKey: 'budget_summary',
    rows: [
      ['单位：万元'],
      ['收入总计', '1200', '支出总计', '1100'],
      ['财政拨款收入', '800', '基本支出', '700'],
      ['事业收入', '200', '项目支出', '400'],
      ['事业单位经营收入', '100', '', ''],
      ['其他收入', '100', '', '']
    ]
  });
  await insertTable({
    reportId: report2025AId,
    departmentId: departmentAId,
    year: 2025,
    tableKey: 'fiscal_grant_summary',
    rows: [
      ['单位：万元'],
      ['收入总计', '800', '支出总计', '800', '700', '80', '20']
    ]
  });
  await insertTable({
    reportId: report2025AId,
    departmentId: departmentAId,
    year: 2025,
    tableKey: 'three_public',
    rows: [
      ['单位：万元'],
      ['合计', '因公出国（境）费', '公务接待费'],
      ['小计', '购置费', '运行费'],
      ['30', '1', '2', '27', '5', '22', '40']
    ]
  });

  await insertTable({
    reportId: report2025CId,
    departmentId: departmentBId,
    year: 2025,
    tableKey: 'budget_summary',
    rows: [
      ['单位：万元'],
      ['收入总计', '500', '支出总计', '450'],
      ['财政拨款收入', '350', '基本支出', '250'],
      ['事业收入', '100', '项目支出', '200'],
      ['其他收入', '50', '', '']
    ]
  });

  await insertLineItem({
    reportId: report2025AId,
    departmentId: departmentAId,
    year: 2025,
    rowIndex: 0,
    classCode: '205',
    itemName: '教育支出',
    valuesJson: {}
  });
  await insertLineItem({
    reportId: report2025AId,
    departmentId: departmentAId,
    year: 2025,
    rowIndex: 1,
    classCode: '205',
    typeCode: '20501',
    itemName: '普通教育',
    valuesJson: {}
  });
  await insertLineItem({
    reportId: report2025AId,
    departmentId: departmentAId,
    year: 2025,
    rowIndex: 2,
    classCode: '205',
    typeCode: '20501',
    itemCode: '2050101',
    itemName: '小学教育',
    valuesJson: { total: 600000 }
  });
  await insertLineItem({
    reportId: report2025AId,
    departmentId: departmentAId,
    year: 2025,
    rowIndex: 3,
    classCode: '205',
    typeCode: '20501',
    itemCode: '2050102',
    itemName: '初中教育',
    valuesJson: { total: 400000 }
  });

  await db.query(
    `INSERT INTO org_dept_text_content
       (department_id, unit_id, year, report_type, category, content_text, source_report_id)
     VALUES ($1, $2, 2025, 'BUDGET', 'FUNCTION', '职能说明', $3)`,
    [departmentAId, unitAId, report2025AId]
  );

  await db.query(
    `INSERT INTO archive_preview_batch
       (report_id, department_id, unit_id, year, report_type, file_name, status)
     VALUES ($1, $2, $3, 2025, 'BUDGET', 'deptA-2025.pdf', 'COMMITTED')`,
    [report2025AId, departmentAId, unitAId]
  );

  return {
    departmentAId,
    departmentBId,
    unitAId,
    unitBId,
    unitCId
  };
};

describe('dashboard api', () => {
  beforeAll(async () => {
    await migrateUp();
  });

  beforeEach(async () => {
    await resetTables();
  });

  afterAll(async () => {
    await db.pool.end();
  });

  it('serves dashboard overview, ranking, detail, trends, and breakdown endpoints', async () => {
    const dataset = await seedDashboardDataset();
    await seedUserWithRole({
      email: 'admin@example.com',
      roleName: 'admin',
      unitId: dataset.unitAId,
      departmentId: dataset.departmentAId
    });
    const token = await login('admin@example.com');

    const yearsResponse = await request(app)
      .get('/api/dashboard/years?report_type=BUDGET')
      .set('Authorization', `Bearer ${token}`);
    expect(yearsResponse.status).toBe(200);
    expect(yearsResponse.body.years).toEqual([2025, 2024]);

    const overviewResponse = await request(app)
      .get('/api/dashboard/overview?year=2025&report_type=BUDGET')
      .set('Authorization', `Bearer ${token}`);
    expect(overviewResponse.status).toBe(200);
    expect(overviewResponse.body.summary.department_count).toBe(2);
    expect(overviewResponse.body.summary.unit_count).toBe(2);
    expect(overviewResponse.body.summary.expected_unit_count).toBe(3);
    expect(overviewResponse.body.summary.submitted_unit_count).toBe(2);
    expect(overviewResponse.body.summary.missing_unit_count).toBe(1);
    expect(Number(overviewResponse.body.summary.budget_revenue_total)).toBe(17000000);
    expect(overviewResponse.body.rankings.departments).toHaveLength(2);
    expect(overviewResponse.body.missing_units[0].unit_id).toBe(dataset.unitBId);

    const departmentsResponse = await request(app)
      .get('/api/dashboard/departments?year=2025&report_type=BUDGET&page_size=10')
      .set('Authorization', `Bearer ${token}`);
    expect(departmentsResponse.status).toBe(200);
    expect(departmentsResponse.body.total).toBe(2);
    expect(departmentsResponse.body.items[0].department_id).toBe(dataset.departmentAId);

    const departmentDetailResponse = await request(app)
      .get(`/api/dashboard/departments/${dataset.departmentAId}?year=2025&report_type=BUDGET`)
      .set('Authorization', `Bearer ${token}`);
    expect(departmentDetailResponse.status).toBe(200);
    expect(departmentDetailResponse.body.department.id).toBe(dataset.departmentAId);
    expect(departmentDetailResponse.body.summary.expected_unit_count).toBe(2);
    expect(departmentDetailResponse.body.summary.missing_unit_count).toBe(1);
    expect(departmentDetailResponse.body.units).toHaveLength(1);
    expect(departmentDetailResponse.body.subjects[0].code).toBe('205');
    expect(departmentDetailResponse.body.trends).toHaveLength(4);

    const unitDetailResponse = await request(app)
      .get(`/api/dashboard/units/${dataset.unitAId}?year=2025&report_type=BUDGET`)
      .set('Authorization', `Bearer ${token}`);
    expect(unitDetailResponse.status).toBe(200);
    expect(unitDetailResponse.body.unit.id).toBe(dataset.unitAId);
    expect(unitDetailResponse.body.summary.report_count).toBe(1);
    expect(unitDetailResponse.body.subjects).toHaveLength(2);

    const trendsResponse = await request(app)
      .get(`/api/dashboard/trends?metric_code=budget_revenue_total&report_type=BUDGET&unit_id=${dataset.unitAId}&year_from=2024&year_to=2025`)
      .set('Authorization', `Bearer ${token}`);
    expect(trendsResponse.status).toBe(200);
    expect(trendsResponse.body.points.map((item) => item.year)).toEqual([2024, 2025]);
    expect(trendsResponse.body.points.map((item) => Number(item.metric_value))).toEqual([10000000, 12000000]);

    const breakdownResponse = await request(app)
      .get(`/api/dashboard/subject-breakdown?year=2025&report_type=BUDGET&department_id=${dataset.departmentAId}&level=item&page_size=20`)
      .set('Authorization', `Bearer ${token}`);
    expect(breakdownResponse.status).toBe(200);
    expect(breakdownResponse.body.total).toBe(2);
    expect(breakdownResponse.body.items[0].item_code).toBe('2050101');
  });

  it('enforces unit-level scope for dashboard detail endpoints', async () => {
    const dataset = await seedDashboardDataset();
    await seedUserWithRole({
      email: 'viewer@example.com',
      roleName: 'viewer',
      unitId: dataset.unitAId,
      departmentId: dataset.departmentAId
    });
    const token = await login('viewer@example.com');

    const overviewResponse = await request(app)
      .get('/api/dashboard/overview?year=2025&report_type=BUDGET')
      .set('Authorization', `Bearer ${token}`);
    expect(overviewResponse.status).toBe(200);
    expect(overviewResponse.body.summary.department_count).toBe(1);
    expect(overviewResponse.body.summary.unit_count).toBe(1);
    expect(overviewResponse.body.summary.expected_unit_count).toBe(1);
    expect(overviewResponse.body.summary.submitted_unit_count).toBe(1);

    const forbiddenResponse = await request(app)
      .get(`/api/dashboard/units/${dataset.unitBId}?year=2025&report_type=BUDGET`)
      .set('Authorization', `Bearer ${token}`);
    expect(forbiddenResponse.status).toBe(403);
  });

  it('rejects overly wide trend windows', async () => {
    const dataset = await seedDashboardDataset();
    await seedUserWithRole({
      email: 'analyst@example.com',
      roleName: 'admin',
      unitId: dataset.unitAId,
      departmentId: dataset.departmentAId
    });
    const token = await login('analyst@example.com');

    const response = await request(app)
      .get(`/api/dashboard/trends?metric_code=budget_revenue_total&report_type=BUDGET&unit_id=${dataset.unitAId}&year_from=2010&year_to=2025`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
    expect(response.body.message).toContain('trend year range');
  });
});
