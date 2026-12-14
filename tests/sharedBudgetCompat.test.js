process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const db = require('../src/db');
const { migrateUp } = require('./helpers/migrations');
const { getLineItems } = require('../src/services/lineItemsService');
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

const createDraftContext = async ({ year }) => {
  const departmentResult = await db.query(
    `INSERT INTO org_department (code, name)
     VALUES ($1, $2)
     RETURNING id`,
    [`D${year}`, `Shared Budget Department ${year}`]
  );
  const deptId = departmentResult.rows[0].id;

  const unitResult = await db.query(
    `INSERT INTO org_unit (department_id, code, name)
     VALUES ($1, $2, $3)
     RETURNING id`,
    [deptId, `U${year}`, 'Shared Budget Unit']
  );
  const unitId = unitResult.rows[0].id;

  const uploadResult = await db.query(
    `INSERT INTO upload_job (unit_id, year, caliber, file_name, file_hash, status)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id`,
    [unitId, year, 'unit', 'shared-budget.pdf', `hash-${year}`, 'PARSED']
  );
  const uploadId = uploadResult.rows[0].id;

  const draftResult = await db.query(
    `INSERT INTO report_draft (unit_id, year, template_version, status, upload_id)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [unitId, year, 'shanghai_v1', 'DRAFT', uploadId]
  );

  return {
    deptId,
    unitId,
    uploadId,
    draftId: draftResult.rows[0].id
  };
};

const insertSharedReport = async ({ deptId, unitId, year, tables, lineItems }) => {
  const reportResult = await db.query(
    `INSERT INTO org_dept_annual_report
       (department_id, unit_id, year, report_type, file_name, file_path, file_hash, file_size)
     VALUES ($1, $2, $3, 'BUDGET', $4, $5, $6, $7)
     RETURNING id`,
    [deptId, unitId, year, `shared-${year}.pdf`, `/tmp/shared-${year}.pdf`, `shared-hash-${year}`, 1024]
  );
  const reportId = reportResult.rows[0].id;

  for (const table of tables) {
    const rows = table.rows;
    const normalizedRows = Array.isArray(rows)
      ? rows
      : (rows && typeof rows === 'object' ? rows.rows || [] : []);
    const rowCount = Array.isArray(normalizedRows) ? normalizedRows.length : 0;
    const colCount = Array.isArray(normalizedRows) && normalizedRows.length > 0
      ? Math.max(
        ...normalizedRows.map((row) => {
          if (Array.isArray(row)) return row.length;
          if (Array.isArray(row?.cells)) return row.cells.length;
          return 0;
        }),
        0
      )
      : 0;

    await db.query(
      `INSERT INTO org_dept_table_data
         (report_id, department_id, year, report_type, table_key, table_title, page_numbers, row_count, col_count, data_json)
       VALUES ($1, $2, $3, 'BUDGET', $4, $5, '{1}', $6, $7, $8::jsonb)`,
      [
        reportId,
        deptId,
        year,
        table.table_key,
        table.table_key,
        rowCount,
        colCount,
        JSON.stringify(table.rows)
      ]
    );
  }

  for (const item of lineItems) {
    await db.query(
      `INSERT INTO org_dept_line_items
         (report_id, department_id, year, report_type, table_key, row_index, class_code, type_code, item_code, item_name, values_json)
       VALUES ($1, $2, $3, 'BUDGET', $4, $5, $6, $7, $8, $9, $10::jsonb)`,
      [
        reportId,
        deptId,
        year,
        item.table_key,
        item.row_index,
        item.class_code || null,
        item.type_code || null,
        item.item_code || null,
        item.item_name || null,
        JSON.stringify(item.values_json || {})
      ]
    );
  }

  return reportId;
};

describe('shared budget compatibility', () => {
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

  it('falls back to shared report line items when upload facts are missing', async () => {
    const { deptId, unitId, uploadId, draftId } = await createDraftContext({ year: 2025 });

    await insertSharedReport({
      deptId,
      unitId,
      year: 2024,
      tables: [
        { table_key: 'FIN_05_general_public_budget', rows: buildGovTableRows([['单位：万元']]) },
        { table_key: 'FIN_06_basic_expenditure', rows: buildGovTableRows([['单位：万元']]) }
      ],
      lineItems: [
        { table_key: 'FIN_05_general_public_budget', row_index: 0, class_code: '201', item_name: '教育支出', values_json: {} },
        { table_key: 'FIN_05_general_public_budget', row_index: 1, class_code: '201', type_code: '20105', item_name: '普通教育', values_json: {} },
        {
          table_key: 'FIN_05_general_public_budget',
          row_index: 2,
          class_code: '201',
          type_code: '20105',
          item_code: '2010501',
          item_name: '学前教育',
          values_json: { total_actual: 100, basic_actual: 40, project_actual: 60 }
        },
        {
          table_key: 'FIN_06_basic_expenditure',
          row_index: 0,
          class_code: '301',
          type_code: '30101',
          item_code: '3010101',
          item_name: '基本工资',
          values_json: { total_actual: 40, personnel_actual: 25, public_actual: 15 }
        }
      ]
    });

    await insertSharedReport({
      deptId,
      unitId,
      year: 2025,
      tables: [
        { table_key: 'FIN_05_general_public_budget', rows: buildGovTableRows([['单位：万元']]) },
        { table_key: 'FIN_06_basic_expenditure', rows: buildGovTableRows([['单位：万元']]) }
      ],
      lineItems: [
        { table_key: 'FIN_05_general_public_budget', row_index: 0, class_code: '201', item_name: '教育支出', values_json: {} },
        { table_key: 'FIN_05_general_public_budget', row_index: 1, class_code: '201', type_code: '20105', item_name: '普通教育', values_json: {} },
        {
          table_key: 'FIN_05_general_public_budget',
          row_index: 2,
          class_code: '201',
          type_code: '20105',
          item_code: '2010501',
          item_name: '学前教育',
          values_json: { total_actual: 120, basic_actual: 50, project_actual: 70 }
        },
        {
          table_key: 'FIN_06_basic_expenditure',
          row_index: 0,
          class_code: '301',
          type_code: '30101',
          item_code: '3010101',
          item_name: '基本工资',
          values_json: { total_actual: 50, personnel_actual: 30, public_actual: 20 }
        }
      ]
    });

    const items = await getLineItems({
      draftId,
      uploadId,
      threshold: 0.1,
      unitId,
      year: 2025
    });

    const dynamicItem = items.find((item) => item.item_key === 'line_item_2010501');
    expect(dynamicItem).toBeTruthy();
    expect(dynamicItem.item_label).toContain('学前教育');
    expect(dynamicItem.amount_current_wanyuan).toBe(120);
    expect(dynamicItem.amount_prev_wanyuan).toBe(100);

    const personnelItem = items.find((item) => item.item_key === 'fiscal_grant_expenditure_personnel');
    const publicItem = items.find((item) => item.item_key === 'fiscal_grant_expenditure_public');
    const projectItem = items.find((item) => item.item_key === 'fiscal_grant_expenditure_project');

    expect(personnelItem.amount_current_wanyuan).toBe(30);
    expect(personnelItem.amount_prev_wanyuan).toBe(25);
    expect(publicItem.amount_current_wanyuan).toBe(20);
    expect(publicItem.amount_prev_wanyuan).toBe(15);
    expect(projectItem.amount_current_wanyuan).toBe(70);
    expect(projectItem.amount_prev_wanyuan).toBe(60);
  });

  it('builds final values from shared report tables when facts_budget is empty', async () => {
    const { deptId, unitId, draftId } = await createDraftContext({ year: 2025 });

    await insertSharedReport({
      deptId,
      unitId,
      year: 2025,
      tables: [
        {
          table_key: 'FIN_02_income',
          rows: buildGovTableRows([
            ['单位：万元'],
            ['201', '财政拨款收入', '200', '120', '40', '20', '20']
          ])
        },
        {
          table_key: 'FIN_03_expenditure',
          rows: buildGovTableRows([
            ['单位：万元'],
            ['201', '教育支出', '200', '130', '70']
          ])
        },
        {
          table_key: 'FIN_04_fiscal_grant_total',
          rows: buildGovTableRows([
            ['单位：万元'],
            ['支出总计', '200', '', '150', '140', '10', '0']
          ])
        },
        { table_key: 'FIN_05_general_public_budget', rows: buildGovTableRows([['单位：万元']]) },
        { table_key: 'FIN_06_basic_expenditure', rows: buildGovTableRows([['单位：万元']]) }
      ],
      lineItems: [
        { table_key: 'FIN_05_general_public_budget', row_index: 0, class_code: '201', item_name: '教育支出', values_json: {} },
        { table_key: 'FIN_05_general_public_budget', row_index: 1, class_code: '201', type_code: '20105', item_name: '普通教育', values_json: {} },
        {
          table_key: 'FIN_05_general_public_budget',
          row_index: 2,
          class_code: '201',
          type_code: '20105',
          item_code: '2010501',
          item_name: '学前教育',
          values_json: { total_actual: 120, basic_actual: 50, project_actual: 70 }
        },
        {
          table_key: 'FIN_06_basic_expenditure',
          row_index: 0,
          class_code: '301',
          type_code: '30101',
          item_code: '3010101',
          item_name: '基本工资',
          values_json: { total_actual: 50, personnel_actual: 30, public_actual: 20 }
        }
      ]
    });

    const payload = await buildFinalValues(draftId);

    expect(payload).toBeTruthy();
    expect(payload.values.facts.budget_revenue_total).toBe(200 * 10000);
    expect(payload.values.facts.budget_revenue_fiscal).toBe(120 * 10000);
    expect(payload.values.facts.budget_expenditure_total).toBe(200 * 10000);
    expect(payload.values.facts.budget_expenditure_basic).toBe(130 * 10000);
    expect(payload.values.facts.budget_expenditure_project).toBe(70 * 10000);
    expect(payload.values.facts.fiscal_grant_expenditure_total).toBe(150 * 10000);
    expect(payload.values.manual_inputs.unit_full_name.value_text).toBe('Shared Budget Unit');
    expect(payload.values.line_items_reason.some((item) => item.item_key === 'line_item_2010501')).toBe(true);
  });
});
