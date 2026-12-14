const db = require('../src/db');
const { migrateUp } = require('./helpers/migrations');

const resetTables = async () => {
  await db.query(`
    TRUNCATE
      archive_preview_batch,
      org_dept_text_content,
      org_dept_line_items,
      org_dept_table_data,
      org_dept_annual_report,
      org_unit,
      org_department
    RESTART IDENTITY CASCADE
  `);
};

const createDepartmentAndUnits = async () => {
  const departmentResult = await db.query(
    `INSERT INTO org_department (code, name)
     VALUES ('D900', '测试部门')
     RETURNING id`
  );
  const departmentId = departmentResult.rows[0].id;

  const unitAResult = await db.query(
    `INSERT INTO org_unit (department_id, code, name)
     VALUES ($1, 'U900A', '测试单位A')
     RETURNING id`,
    [departmentId]
  );

  const unitBResult = await db.query(
    `INSERT INTO org_unit (department_id, code, name)
     VALUES ($1, 'U900B', '测试单位B')
     RETURNING id`,
    [departmentId]
  );

  return {
    departmentId,
    unitAId: unitAResult.rows[0].id,
    unitBId: unitBResult.rows[0].id
  };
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
      `hash-${year}-${reportType}`,
      2048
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
  tableKey = 'general_budget',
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
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`,
    [
      reportId,
      departmentId,
      year,
      reportType,
      tableKey,
      rowIndex,
      classCode,
      typeCode,
      itemCode,
      itemName,
      JSON.stringify(valuesJson)
    ]
  );
};

describe('dashboard views', () => {
  beforeAll(async () => {
    await migrateUp();
  });

  beforeEach(async () => {
    await resetTables();
  });

  afterAll(async () => {
    await db.pool.end();
  });

  it('exposes first-stage dashboard views from shared archive data', async () => {
    const { departmentId, unitAId } = await createDepartmentAndUnits();

    const report2024Id = await createReport({
      departmentId,
      unitId: unitAId,
      year: 2024,
      fileName: 'budget-2024.pdf'
    });

    const report2025Id = await createReport({
      departmentId,
      unitId: unitAId,
      year: 2025,
      fileName: 'budget-2025.pdf'
    });

    await insertTable({
      reportId: report2024Id,
      departmentId,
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
      reportId: report2025Id,
      departmentId,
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
      reportId: report2025Id,
      departmentId,
      year: 2025,
      tableKey: 'fiscal_grant_summary',
      rows: [
        ['单位：万元'],
        ['收入总计', '800', '支出总计', '800', '700', '80', '20']
      ]
    });

    await insertTable({
      reportId: report2025Id,
      departmentId,
      year: 2025,
      tableKey: 'three_public',
      rows: [
        ['单位：万元'],
        ['合计', '因公出国（境）费', '公务接待费'],
        ['小计', '购置费', '运行费'],
        ['30', '1', '2', '27', '5', '22', '40']
      ]
    });

    await insertLineItem({
      reportId: report2025Id,
      departmentId,
      year: 2025,
      rowIndex: 0,
      classCode: '205',
      itemName: '教育支出',
      valuesJson: {}
    });
    await insertLineItem({
      reportId: report2025Id,
      departmentId,
      year: 2025,
      rowIndex: 1,
      classCode: '205',
      typeCode: '20501',
      itemName: '普通教育',
      valuesJson: {}
    });
    await insertLineItem({
      reportId: report2025Id,
      departmentId,
      year: 2025,
      rowIndex: 2,
      classCode: '205',
      typeCode: '20501',
      itemCode: '2050101',
      itemName: '小学教育',
      valuesJson: { total: 600000 }
    });
    await insertLineItem({
      reportId: report2025Id,
      departmentId,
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
       VALUES ($1, $2, 2025, 'BUDGET', 'FUNCTION', '这是说明文本', $3)`,
      [departmentId, unitAId, report2025Id]
    );

    await db.query(
      `INSERT INTO archive_preview_batch
         (report_id, department_id, unit_id, year, report_type, file_name, status)
       VALUES ($1, $2, $3, 2025, 'BUDGET', 'budget-2025.pdf', 'COMMITTED')`,
      [report2025Id, departmentId, unitAId]
    );

    const overviewResult = await db.query(
      `SELECT report_status, has_table_data, has_line_items, has_text_content, source_system
       FROM dashboard_report_overview_v
       WHERE report_id = $1`,
      [report2025Id]
    );
    expect(overviewResult.rowCount).toBe(1);
    expect(overviewResult.rows[0].report_status).toBe('COMMITTED');
    expect(overviewResult.rows[0].has_table_data).toBe(true);
    expect(overviewResult.rows[0].has_line_items).toBe(true);
    expect(overviewResult.rows[0].has_text_content).toBe(true);
    expect(overviewResult.rows[0].source_system).toBe('archive_preview_batch');

    const summaryResult = await db.query(
      `SELECT *
       FROM dashboard_budget_summary_v
       WHERE report_id = $1`,
      [report2025Id]
    );
    expect(summaryResult.rowCount).toBe(1);

    const summary = summaryResult.rows[0];
    expect(Number(summary.budget_revenue_total)).toBe(12000000);
    expect(Number(summary.budget_revenue_fiscal)).toBe(8000000);
    expect(Number(summary.budget_revenue_business)).toBe(2000000);
    expect(Number(summary.budget_revenue_operation)).toBe(1000000);
    expect(Number(summary.budget_revenue_other)).toBe(1000000);
    expect(Number(summary.budget_expenditure_total)).toBe(11000000);
    expect(Number(summary.budget_expenditure_basic)).toBe(7000000);
    expect(Number(summary.budget_expenditure_project)).toBe(4000000);
    expect(Number(summary.fiscal_grant_revenue_total)).toBe(8000000);
    expect(Number(summary.fiscal_grant_expenditure_total)).toBe(8000000);
    expect(Number(summary.fiscal_grant_expenditure_general)).toBe(7000000);
    expect(Number(summary.fiscal_grant_expenditure_gov_fund)).toBe(800000);
    expect(Number(summary.fiscal_grant_expenditure_capital)).toBe(200000);
    expect(Number(summary.three_public_total)).toBe(300000);
    expect(Number(summary.three_public_vehicle_operation)).toBe(220000);
    expect(Number(summary.operation_fund)).toBe(400000);

    const trendResult = await db.query(
      `SELECT year, metric_code, metric_value
       FROM dashboard_trend_yearly_v
       WHERE department_id = $1
         AND unit_id = $2
         AND report_type = 'BUDGET'
         AND metric_code = 'budget_revenue_total'
       ORDER BY year`,
      [departmentId, unitAId]
    );
    expect(trendResult.rows.map((row) => Number(row.year))).toEqual([2024, 2025]);
    expect(trendResult.rows.map((row) => Number(row.metric_value))).toEqual([10000000, 12000000]);

    const breakdownResult = await db.query(
      `SELECT class_code, class_name, type_code, type_name, item_code, item_name, amount_total_yuan
       FROM dashboard_subject_breakdown_v
       WHERE report_id = $1
         AND item_code = '2050101'`,
      [report2025Id]
    );
    expect(breakdownResult.rowCount).toBe(1);
    expect(breakdownResult.rows[0].class_code).toBe('205');
    expect(breakdownResult.rows[0].class_name).toBe('教育支出');
    expect(breakdownResult.rows[0].type_code).toBe('20501');
    expect(breakdownResult.rows[0].type_name).toBe('普通教育');
    expect(Number(breakdownResult.rows[0].amount_total_yuan)).toBe(600000);

    const completionResult = await db.query(
      `SELECT *
       FROM dashboard_completion_status_v
       WHERE department_id = $1
         AND year = 2025`,
      [departmentId]
    );
    expect(completionResult.rowCount).toBe(1);
    expect(Number(completionResult.rows[0].expected_unit_count)).toBe(2);
    expect(Number(completionResult.rows[0].budget_report_count)).toBe(1);
    expect(Number(completionResult.rows[0].budget_submitted_unit_count)).toBe(1);
    expect(Number(completionResult.rows[0].budget_missing_unit_count)).toBe(1);
    expect(Number(completionResult.rows[0].preview_batch_count)).toBe(1);
  });
});
