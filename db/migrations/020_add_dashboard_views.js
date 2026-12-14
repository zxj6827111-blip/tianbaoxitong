exports.up = (pgm) => {
  pgm.sql(`
    CREATE OR REPLACE FUNCTION dashboard_canonicalize_table_key(input_key text)
    RETURNS text
    LANGUAGE sql
    IMMUTABLE
    AS $$
      SELECT CASE COALESCE(BTRIM(input_key), '')
        WHEN 'FIN_01_income_expenditure_total' THEN 'budget_summary'
        WHEN 'FIN_02_income' THEN 'income_summary'
        WHEN 'FIN_03_expenditure' THEN 'expenditure_summary'
        WHEN 'FIN_04_fiscal_grant_total' THEN 'fiscal_grant_summary'
        WHEN 'FIN_05_general_public_budget' THEN 'general_budget'
        WHEN 'FIN_06_basic_expenditure' THEN 'basic_expenditure'
        WHEN 'FIN_07_three_public' THEN 'three_public'
        WHEN 'FIN_08_gov_fund' THEN 'gov_fund_budget'
        WHEN 'FIN_09_state_capital' THEN 'capital_budget'
        ELSE COALESCE(BTRIM(input_key), '')
      END
    $$;

    CREATE OR REPLACE FUNCTION dashboard_parse_numeric(raw_value text)
    RETURNS numeric
    LANGUAGE sql
    IMMUTABLE
    AS $$
      WITH cleaned AS (
        SELECT BTRIM(REGEXP_REPLACE(COALESCE(raw_value, ''), '[,\\s]+', '', 'g')) AS raw
      ),
      normalized AS (
        SELECT CASE
          WHEN raw ~ '^\\((.+)\\)$' THEN REGEXP_REPLACE(raw, '^\\((.+)\\)$', '-\\1')
          ELSE raw
        END AS value_text
        FROM cleaned
      )
      SELECT CASE
        WHEN value_text = '' OR value_text = '-' THEN NULL
        WHEN value_text ~ '^[-+]?\\d+(\\.\\d+)?$' THEN value_text::numeric
        ELSE NULL
      END
      FROM normalized
    $$;

    CREATE OR REPLACE FUNCTION dashboard_payload_rows(payload jsonb)
    RETURNS TABLE(row_json jsonb, row_index integer)
    LANGUAGE sql
    IMMUTABLE
    AS $$
      SELECT elem.value AS row_json,
             (elem.ordinality - 1)::integer AS row_index
      FROM jsonb_array_elements(
        CASE
          WHEN payload IS NULL THEN '[]'::jsonb
          WHEN jsonb_typeof(payload) = 'array' THEN payload
          WHEN jsonb_typeof(payload) = 'object' AND jsonb_typeof(payload -> 'rows') = 'array' THEN payload -> 'rows'
          ELSE '[]'::jsonb
        END
      ) WITH ORDINALITY AS elem(value, ordinality)
    $$;

    CREATE OR REPLACE FUNCTION dashboard_row_value(row_json jsonb, cell_index integer)
    RETURNS text
    LANGUAGE sql
    IMMUTABLE
    AS $$
      SELECT CASE
        WHEN row_json IS NULL THEN NULL
        WHEN jsonb_typeof(row_json) = 'array' THEN row_json ->> cell_index
        WHEN jsonb_typeof(row_json) = 'object' AND jsonb_typeof(row_json -> 'cells') = 'array' THEN (
          SELECT COALESCE(
            NULLIF(BTRIM(cell ->> 'raw_text'), ''),
            NULLIF(BTRIM(cell ->> 'normalized_text'), ''),
            CASE
              WHEN cell ? 'numeric_value' AND cell ->> 'numeric_value' <> '' THEN cell ->> 'numeric_value'
              ELSE NULL
            END
          )
          FROM jsonb_array_elements(row_json -> 'cells') AS cell
          WHERE COALESCE((cell ->> 'col_index')::integer, 0) = cell_index
          ORDER BY COALESCE((cell ->> 'col_index')::integer, 0)
          LIMIT 1
        )
        ELSE NULL
      END
    $$;

    CREATE OR REPLACE FUNCTION dashboard_detect_multiplier_to_yuan(payload jsonb, canonical_table_key text)
    RETURNS numeric
    LANGUAGE sql
    IMMUTABLE
    AS $$
      WITH source_text AS (
        SELECT REGEXP_REPLACE(
          CASE
            WHEN payload IS NULL THEN ''
            WHEN jsonb_typeof(payload) = 'array' THEN payload::text
            WHEN jsonb_typeof(payload) = 'object' AND jsonb_typeof(payload -> 'rows') = 'array' THEN (payload -> 'rows')::text
            ELSE payload::text
          END,
          '\\s+',
          '',
          'g'
        ) AS content
      )
      SELECT CASE
        WHEN content LIKE '%万元%' THEN 10000::numeric
        WHEN content LIKE '%千元%' THEN 1000::numeric
        WHEN content LIKE '%单位:元%' OR content LIKE '%单位：元%' THEN 1::numeric
        WHEN canonical_table_key = 'three_public' THEN 10000::numeric
        ELSE 1::numeric
      END
      FROM source_text
    $$;

    CREATE OR REPLACE FUNCTION dashboard_resolve_line_item_amount(values_json jsonb)
    RETURNS numeric
    LANGUAGE sql
    IMMUTABLE
    AS $$
      WITH values_resolved AS (
        SELECT
          dashboard_parse_numeric(values_json ->> 'total') AS total_value,
          dashboard_parse_numeric(values_json ->> 'total_actual') AS total_actual_value,
          dashboard_parse_numeric(values_json ->> 'budget') AS budget_value,
          dashboard_parse_numeric(values_json ->> 'actual') AS actual_value,
          dashboard_parse_numeric(values_json ->> 'amount') AS amount_value,
          dashboard_parse_numeric(values_json ->> 'basic') AS basic_value,
          dashboard_parse_numeric(values_json ->> 'basic_actual') AS basic_actual_value,
          dashboard_parse_numeric(values_json ->> 'project') AS project_value,
          dashboard_parse_numeric(values_json ->> 'project_actual') AS project_actual_value
      )
      SELECT COALESCE(
        total_value,
        total_actual_value,
        budget_value,
        actual_value,
        amount_value,
        CASE
          WHEN COALESCE(basic_value, basic_actual_value) IS NOT NULL
            OR COALESCE(project_value, project_actual_value) IS NOT NULL
          THEN COALESCE(basic_value, basic_actual_value, 0)
             + COALESCE(project_value, project_actual_value, 0)
          ELSE NULL
        END
      )
      FROM values_resolved
    $$;

    CREATE OR REPLACE VIEW dashboard_report_overview_v AS
    WITH table_counts AS (
      SELECT report_id, COUNT(*)::integer AS table_count
      FROM org_dept_table_data
      GROUP BY report_id
    ),
    line_item_counts AS (
      SELECT report_id, COUNT(*)::integer AS line_item_count
      FROM org_dept_line_items
      GROUP BY report_id
    ),
    text_counts AS (
      SELECT department_id, unit_id, year, report_type, COUNT(*)::integer AS text_content_count
      FROM org_dept_text_content
      GROUP BY department_id, unit_id, year, report_type
    ),
    latest_preview AS (
      SELECT DISTINCT ON (report_id)
        report_id,
        status,
        created_at
      FROM archive_preview_batch
      ORDER BY report_id, created_at DESC, id DESC
    )
    SELECT
      ar.department_id,
      dep.code AS department_code,
      dep.name AS department_name,
      ar.unit_id,
      unit.code AS unit_code,
      unit.name AS unit_name,
      ar.year,
      ar.report_type,
      ar.id AS report_id,
      COALESCE(
        latest_preview.status,
        CASE
          WHEN COALESCE(table_counts.table_count, 0) > 0
            OR COALESCE(line_item_counts.line_item_count, 0) > 0
            OR COALESCE(text_counts.text_content_count, 0) > 0
          THEN 'READY'
          ELSE 'REPORT_ONLY'
        END
      ) AS report_status,
      ar.created_at,
      ar.updated_at,
      COALESCE(table_counts.table_count, 0) > 0 AS has_table_data,
      COALESCE(line_item_counts.line_item_count, 0) > 0 AS has_line_items,
      COALESCE(text_counts.text_content_count, 0) > 0 AS has_text_content,
      CASE
        WHEN latest_preview.report_id IS NOT NULL THEN 'archive_preview_batch'
        ELSE 'org_dept_annual_report'
      END AS source_system,
      COALESCE(table_counts.table_count, 0) AS table_count,
      COALESCE(line_item_counts.line_item_count, 0) AS line_item_count,
      COALESCE(text_counts.text_content_count, 0) AS text_content_count
    FROM org_dept_annual_report ar
    LEFT JOIN org_department dep ON dep.id = ar.department_id
    LEFT JOIN org_unit unit ON unit.id = ar.unit_id
    LEFT JOIN table_counts ON table_counts.report_id = ar.id
    LEFT JOIN line_item_counts ON line_item_counts.report_id = ar.id
    LEFT JOIN text_counts
      ON text_counts.department_id = ar.department_id
     AND text_counts.unit_id IS NOT DISTINCT FROM ar.unit_id
     AND text_counts.year = ar.year
     AND text_counts.report_type = ar.report_type
    LEFT JOIN latest_preview ON latest_preview.report_id = ar.id;

    CREATE OR REPLACE VIEW dashboard_budget_summary_v AS
    WITH report_base AS (
      SELECT
        ar.id AS report_id,
        ar.department_id,
        dep.code AS department_code,
        dep.name AS department_name,
        ar.unit_id,
        unit.code AS unit_code,
        unit.name AS unit_name,
        ar.year,
        ar.report_type
      FROM org_dept_annual_report ar
      LEFT JOIN org_department dep ON dep.id = ar.department_id
      LEFT JOIN org_unit unit ON unit.id = ar.unit_id
    ),
    table_source AS (
      SELECT DISTINCT ON (td.report_id, dashboard_canonicalize_table_key(td.table_key))
        td.report_id,
        dashboard_canonicalize_table_key(td.table_key) AS table_key,
        td.data_json,
        dashboard_detect_multiplier_to_yuan(
          td.data_json,
          dashboard_canonicalize_table_key(td.table_key)
        ) AS multiplier_to_yuan
      FROM org_dept_table_data td
      ORDER BY td.report_id, dashboard_canonicalize_table_key(td.table_key), td.updated_at DESC, td.created_at DESC, td.id DESC
    ),
    budget_summary_pairs AS (
      SELECT
        ts.report_id,
        REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 0), ''), '\\s+', '', 'g') AS label,
        dashboard_parse_numeric(dashboard_row_value(rows.row_json, 1)) * ts.multiplier_to_yuan AS value_yuan
      FROM table_source ts
      CROSS JOIN LATERAL dashboard_payload_rows(ts.data_json) AS rows(row_json, row_index)
      WHERE ts.table_key = 'budget_summary'

      UNION ALL

      SELECT
        ts.report_id,
        REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 2), ''), '\\s+', '', 'g') AS label,
        dashboard_parse_numeric(dashboard_row_value(rows.row_json, 3)) * ts.multiplier_to_yuan AS value_yuan
      FROM table_source ts
      CROSS JOIN LATERAL dashboard_payload_rows(ts.data_json) AS rows(row_json, row_index)
      WHERE ts.table_key = 'budget_summary'
    ),
    budget_summary_agg AS (
      SELECT
        report_id,
        MAX(value_yuan) FILTER (WHERE label LIKE '%收入总计%') AS budget_revenue_total,
        MAX(value_yuan) FILTER (WHERE label LIKE '%财政拨款收入%') AS budget_revenue_fiscal,
        MAX(value_yuan) FILTER (WHERE label LIKE '%事业收入%' AND label NOT LIKE '%经营%') AS budget_revenue_business,
        MAX(value_yuan) FILTER (WHERE label LIKE '%事业单位经营收入%') AS budget_revenue_operation,
        MAX(value_yuan) FILTER (WHERE label LIKE '%其他收入%') AS budget_revenue_other,
        MAX(value_yuan) FILTER (WHERE label LIKE '%支出总计%') AS budget_expenditure_total,
        MAX(value_yuan) FILTER (WHERE label LIKE '%基本支出%') AS budget_expenditure_basic,
        MAX(value_yuan) FILTER (WHERE label LIKE '%项目支出%') AS budget_expenditure_project
      FROM budget_summary_pairs
      WHERE label <> '' AND value_yuan IS NOT NULL
      GROUP BY report_id
    ),
    income_summary_agg AS (
      SELECT
        ts.report_id,
        SUM(dashboard_parse_numeric(dashboard_row_value(rows.row_json, 2)) * ts.multiplier_to_yuan) AS budget_revenue_total,
        SUM(dashboard_parse_numeric(dashboard_row_value(rows.row_json, 3)) * ts.multiplier_to_yuan) AS budget_revenue_fiscal,
        SUM(dashboard_parse_numeric(dashboard_row_value(rows.row_json, 4)) * ts.multiplier_to_yuan) AS budget_revenue_business,
        SUM(dashboard_parse_numeric(dashboard_row_value(rows.row_json, 5)) * ts.multiplier_to_yuan) AS budget_revenue_operation,
        SUM(dashboard_parse_numeric(dashboard_row_value(rows.row_json, 6)) * ts.multiplier_to_yuan) AS budget_revenue_other
      FROM table_source ts
      CROSS JOIN LATERAL dashboard_payload_rows(ts.data_json) AS rows(row_json, row_index)
      WHERE ts.table_key = 'income_summary'
        AND REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 0), ''), '\\s+', '', 'g') ~ '^\\d{3}$'
        AND REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 1), ''), '\\s+', '', 'g') <> ''
        AND REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 1), ''), '\\s+', '', 'g') !~ '^\\d+$'
      GROUP BY ts.report_id
    ),
    expenditure_summary_agg AS (
      SELECT
        ts.report_id,
        SUM(dashboard_parse_numeric(dashboard_row_value(rows.row_json, 2)) * ts.multiplier_to_yuan) AS budget_expenditure_total,
        SUM(dashboard_parse_numeric(dashboard_row_value(rows.row_json, 3)) * ts.multiplier_to_yuan) AS budget_expenditure_basic,
        SUM(dashboard_parse_numeric(dashboard_row_value(rows.row_json, 4)) * ts.multiplier_to_yuan) AS budget_expenditure_project
      FROM table_source ts
      CROSS JOIN LATERAL dashboard_payload_rows(ts.data_json) AS rows(row_json, row_index)
      WHERE ts.table_key = 'expenditure_summary'
        AND REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 0), ''), '\\s+', '', 'g') ~ '^\\d{3}$'
        AND REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 1), ''), '\\s+', '', 'g') <> ''
        AND REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 1), ''), '\\s+', '', 'g') !~ '^\\d+$'
      GROUP BY ts.report_id
    ),
    fiscal_grant_summary_agg AS (
      SELECT
        ts.report_id,
        MAX(dashboard_parse_numeric(dashboard_row_value(rows.row_json, 1)) * ts.multiplier_to_yuan) FILTER (
          WHERE REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 0), ''), '\\s+', '', 'g') LIKE '%收入总计%'
             OR REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 2), ''), '\\s+', '', 'g') LIKE '%收入总计%'
             OR REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 0), ''), '\\s+', '', 'g') LIKE '%支出总计%'
             OR REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 2), ''), '\\s+', '', 'g') LIKE '%支出总计%'
        ) AS fiscal_grant_revenue_total,
        MAX(dashboard_parse_numeric(dashboard_row_value(rows.row_json, 3)) * ts.multiplier_to_yuan) FILTER (
          WHERE REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 0), ''), '\\s+', '', 'g') LIKE '%收入总计%'
             OR REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 2), ''), '\\s+', '', 'g') LIKE '%收入总计%'
             OR REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 0), ''), '\\s+', '', 'g') LIKE '%支出总计%'
             OR REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 2), ''), '\\s+', '', 'g') LIKE '%支出总计%'
        ) AS fiscal_grant_expenditure_total,
        MAX(dashboard_parse_numeric(dashboard_row_value(rows.row_json, 4)) * ts.multiplier_to_yuan) FILTER (
          WHERE REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 0), ''), '\\s+', '', 'g') LIKE '%收入总计%'
             OR REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 2), ''), '\\s+', '', 'g') LIKE '%收入总计%'
             OR REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 0), ''), '\\s+', '', 'g') LIKE '%支出总计%'
             OR REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 2), ''), '\\s+', '', 'g') LIKE '%支出总计%'
        ) AS fiscal_grant_expenditure_general,
        MAX(dashboard_parse_numeric(dashboard_row_value(rows.row_json, 5)) * ts.multiplier_to_yuan) FILTER (
          WHERE REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 0), ''), '\\s+', '', 'g') LIKE '%收入总计%'
             OR REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 2), ''), '\\s+', '', 'g') LIKE '%收入总计%'
             OR REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 0), ''), '\\s+', '', 'g') LIKE '%支出总计%'
             OR REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 2), ''), '\\s+', '', 'g') LIKE '%支出总计%'
        ) AS fiscal_grant_expenditure_gov_fund,
        MAX(dashboard_parse_numeric(dashboard_row_value(rows.row_json, 6)) * ts.multiplier_to_yuan) FILTER (
          WHERE REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 0), ''), '\\s+', '', 'g') LIKE '%收入总计%'
             OR REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 2), ''), '\\s+', '', 'g') LIKE '%收入总计%'
             OR REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 0), ''), '\\s+', '', 'g') LIKE '%支出总计%'
             OR REGEXP_REPLACE(COALESCE(dashboard_row_value(rows.row_json, 2), ''), '\\s+', '', 'g') LIKE '%支出总计%'
        ) AS fiscal_grant_expenditure_capital
      FROM table_source ts
      CROSS JOIN LATERAL dashboard_payload_rows(ts.data_json) AS rows(row_json, row_index)
      WHERE ts.table_key = 'fiscal_grant_summary'
      GROUP BY ts.report_id
    ),
    three_public_rows AS (
      SELECT
        ts.report_id,
        rows.row_index,
        dashboard_parse_numeric(dashboard_row_value(rows.row_json, 0)) * ts.multiplier_to_yuan AS col0,
        dashboard_parse_numeric(dashboard_row_value(rows.row_json, 1)) * ts.multiplier_to_yuan AS col1,
        dashboard_parse_numeric(dashboard_row_value(rows.row_json, 2)) * ts.multiplier_to_yuan AS col2,
        dashboard_parse_numeric(dashboard_row_value(rows.row_json, 3)) * ts.multiplier_to_yuan AS col3,
        dashboard_parse_numeric(dashboard_row_value(rows.row_json, 4)) * ts.multiplier_to_yuan AS col4,
        dashboard_parse_numeric(dashboard_row_value(rows.row_json, 5)) * ts.multiplier_to_yuan AS col5,
        dashboard_parse_numeric(dashboard_row_value(rows.row_json, 6)) * ts.multiplier_to_yuan AS col6,
        (
          CASE WHEN dashboard_parse_numeric(dashboard_row_value(rows.row_json, 0)) IS NOT NULL THEN 1 ELSE 0 END
          + CASE WHEN dashboard_parse_numeric(dashboard_row_value(rows.row_json, 1)) IS NOT NULL THEN 1 ELSE 0 END
          + CASE WHEN dashboard_parse_numeric(dashboard_row_value(rows.row_json, 2)) IS NOT NULL THEN 1 ELSE 0 END
          + CASE WHEN dashboard_parse_numeric(dashboard_row_value(rows.row_json, 3)) IS NOT NULL THEN 1 ELSE 0 END
          + CASE WHEN dashboard_parse_numeric(dashboard_row_value(rows.row_json, 4)) IS NOT NULL THEN 1 ELSE 0 END
          + CASE WHEN dashboard_parse_numeric(dashboard_row_value(rows.row_json, 5)) IS NOT NULL THEN 1 ELSE 0 END
          + CASE WHEN dashboard_parse_numeric(dashboard_row_value(rows.row_json, 6)) IS NOT NULL THEN 1 ELSE 0 END
        ) AS numeric_cell_count
      FROM table_source ts
      CROSS JOIN LATERAL dashboard_payload_rows(ts.data_json) AS rows(row_json, row_index)
      WHERE ts.table_key = 'three_public'
    ),
    three_public_agg AS (
      SELECT DISTINCT ON (report_id)
        report_id,
        col0 AS three_public_total,
        col1 AS three_public_outbound,
        col2 AS three_public_reception,
        col3 AS three_public_vehicle_total,
        col4 AS three_public_vehicle_purchase,
        col5 AS three_public_vehicle_operation,
        col6 AS operation_fund
      FROM three_public_rows
      WHERE numeric_cell_count >= 3
      ORDER BY report_id, row_index DESC
    )
    SELECT
      rb.department_id,
      rb.department_code,
      rb.department_name,
      rb.unit_id,
      rb.unit_code,
      rb.unit_name,
      rb.year,
      rb.report_type,
      rb.report_id,
      COALESCE(
        budget_summary_agg.budget_revenue_total,
        income_summary_agg.budget_revenue_total,
        CASE
          WHEN COALESCE(budget_summary_agg.budget_revenue_fiscal, income_summary_agg.budget_revenue_fiscal) IS NOT NULL
            OR COALESCE(budget_summary_agg.budget_revenue_business, income_summary_agg.budget_revenue_business) IS NOT NULL
            OR COALESCE(budget_summary_agg.budget_revenue_operation, income_summary_agg.budget_revenue_operation) IS NOT NULL
            OR COALESCE(budget_summary_agg.budget_revenue_other, income_summary_agg.budget_revenue_other) IS NOT NULL
          THEN COALESCE(budget_summary_agg.budget_revenue_fiscal, income_summary_agg.budget_revenue_fiscal, 0)
             + COALESCE(budget_summary_agg.budget_revenue_business, income_summary_agg.budget_revenue_business, 0)
             + COALESCE(budget_summary_agg.budget_revenue_operation, income_summary_agg.budget_revenue_operation, 0)
             + COALESCE(budget_summary_agg.budget_revenue_other, income_summary_agg.budget_revenue_other, 0)
          ELSE NULL
        END
      ) AS budget_revenue_total,
      COALESCE(budget_summary_agg.budget_revenue_fiscal, income_summary_agg.budget_revenue_fiscal) AS budget_revenue_fiscal,
      COALESCE(budget_summary_agg.budget_revenue_business, income_summary_agg.budget_revenue_business) AS budget_revenue_business,
      COALESCE(budget_summary_agg.budget_revenue_operation, income_summary_agg.budget_revenue_operation) AS budget_revenue_operation,
      COALESCE(budget_summary_agg.budget_revenue_other, income_summary_agg.budget_revenue_other) AS budget_revenue_other,
      COALESCE(budget_summary_agg.budget_expenditure_total, expenditure_summary_agg.budget_expenditure_total) AS budget_expenditure_total,
      COALESCE(budget_summary_agg.budget_expenditure_basic, expenditure_summary_agg.budget_expenditure_basic) AS budget_expenditure_basic,
      COALESCE(budget_summary_agg.budget_expenditure_project, expenditure_summary_agg.budget_expenditure_project) AS budget_expenditure_project,
      COALESCE(budget_summary_agg.budget_expenditure_basic, expenditure_summary_agg.budget_expenditure_basic) AS basic_expenditure_total,
      COALESCE(budget_summary_agg.budget_expenditure_project, expenditure_summary_agg.budget_expenditure_project) AS project_expenditure_total,
      COALESCE(
        fiscal_grant_summary_agg.fiscal_grant_revenue_total,
        COALESCE(budget_summary_agg.budget_revenue_fiscal, income_summary_agg.budget_revenue_fiscal)
      ) AS fiscal_grant_revenue_total,
      COALESCE(
        fiscal_grant_summary_agg.fiscal_grant_expenditure_total,
        COALESCE(budget_summary_agg.budget_expenditure_total, expenditure_summary_agg.budget_expenditure_total)
      ) AS fiscal_grant_expenditure_total,
      COALESCE(
        fiscal_grant_summary_agg.fiscal_grant_expenditure_general,
        fiscal_grant_summary_agg.fiscal_grant_expenditure_total,
        COALESCE(budget_summary_agg.budget_expenditure_total, expenditure_summary_agg.budget_expenditure_total)
      ) AS fiscal_grant_expenditure_general,
      fiscal_grant_summary_agg.fiscal_grant_expenditure_gov_fund,
      fiscal_grant_summary_agg.fiscal_grant_expenditure_capital,
      three_public_agg.three_public_total,
      three_public_agg.three_public_outbound,
      three_public_agg.three_public_reception,
      three_public_agg.three_public_vehicle_total,
      three_public_agg.three_public_vehicle_purchase,
      three_public_agg.three_public_vehicle_operation,
      three_public_agg.operation_fund
    FROM report_base rb
    LEFT JOIN budget_summary_agg ON budget_summary_agg.report_id = rb.report_id
    LEFT JOIN income_summary_agg ON income_summary_agg.report_id = rb.report_id
    LEFT JOIN expenditure_summary_agg ON expenditure_summary_agg.report_id = rb.report_id
    LEFT JOIN fiscal_grant_summary_agg ON fiscal_grant_summary_agg.report_id = rb.report_id
    LEFT JOIN three_public_agg ON three_public_agg.report_id = rb.report_id;

    CREATE OR REPLACE VIEW dashboard_subject_breakdown_v AS
    WITH report_base AS (
      SELECT
        ar.id AS report_id,
        ar.department_id,
        dep.code AS department_code,
        dep.name AS department_name,
        ar.unit_id,
        unit.code AS unit_code,
        unit.name AS unit_name,
        ar.year,
        ar.report_type
      FROM org_dept_annual_report ar
      LEFT JOIN org_department dep ON dep.id = ar.department_id
      LEFT JOIN org_unit unit ON unit.id = ar.unit_id
    ),
    table_multiplier AS (
      SELECT DISTINCT ON (td.report_id, dashboard_canonicalize_table_key(td.table_key))
        td.report_id,
        dashboard_canonicalize_table_key(td.table_key) AS table_key,
        dashboard_detect_multiplier_to_yuan(
          td.data_json,
          dashboard_canonicalize_table_key(td.table_key)
        ) AS multiplier_to_yuan
      FROM org_dept_table_data td
      ORDER BY td.report_id, dashboard_canonicalize_table_key(td.table_key), td.updated_at DESC, td.created_at DESC, td.id DESC
    ),
    line_item_source AS (
      SELECT
        rb.department_id,
        rb.department_code,
        rb.department_name,
        rb.unit_id,
        rb.unit_code,
        rb.unit_name,
        rb.year,
        rb.report_type,
        li.report_id,
        dashboard_canonicalize_table_key(li.table_key) AS table_key,
        BTRIM(COALESCE(li.class_code, '')) AS class_code,
        BTRIM(COALESCE(li.type_code, '')) AS type_code,
        BTRIM(COALESCE(li.item_code, '')) AS item_code,
        NULLIF(BTRIM(COALESCE(li.item_name, '')), '') AS item_name,
        dashboard_resolve_line_item_amount(li.values_json) * COALESCE(
          table_multiplier.multiplier_to_yuan,
          CASE
            WHEN dashboard_canonicalize_table_key(li.table_key) = 'three_public' THEN 10000::numeric
            ELSE 1::numeric
          END
        ) AS amount_yuan
      FROM org_dept_line_items li
      JOIN report_base rb ON rb.report_id = li.report_id
      LEFT JOIN table_multiplier
        ON table_multiplier.report_id = li.report_id
       AND table_multiplier.table_key = dashboard_canonicalize_table_key(li.table_key)
    ),
    class_name_map AS (
      SELECT
        report_id,
        class_code,
        MIN(item_name) AS class_name
      FROM line_item_source
      WHERE class_code <> ''
        AND item_name IS NOT NULL
        AND item_code = ''
      GROUP BY report_id, class_code
    ),
    type_name_map AS (
      SELECT
        report_id,
        type_code,
        MIN(item_name) AS type_name
      FROM line_item_source
      WHERE type_code <> ''
        AND item_name IS NOT NULL
        AND item_code = ''
      GROUP BY report_id, type_code
    )
    SELECT
      lis.department_id,
      lis.department_code,
      lis.department_name,
      lis.unit_id,
      lis.unit_code,
      lis.unit_name,
      lis.year,
      lis.report_type,
      lis.report_id,
      lis.table_key,
      NULLIF(lis.class_code, '') AS class_code,
      class_name_map.class_name,
      NULLIF(lis.type_code, '') AS type_code,
      type_name_map.type_name,
      NULLIF(lis.item_code, '') AS item_code,
      lis.item_name,
      SUM(lis.amount_yuan) AS amount_total_yuan,
      COUNT(*)::integer AS source_row_count
    FROM line_item_source lis
    LEFT JOIN class_name_map
      ON class_name_map.report_id = lis.report_id
     AND class_name_map.class_code = lis.class_code
    LEFT JOIN type_name_map
      ON type_name_map.report_id = lis.report_id
     AND type_name_map.type_code = lis.type_code
    WHERE lis.amount_yuan IS NOT NULL
      AND (lis.class_code <> '' OR lis.type_code <> '' OR lis.item_code <> '')
    GROUP BY
      lis.department_id,
      lis.department_code,
      lis.department_name,
      lis.unit_id,
      lis.unit_code,
      lis.unit_name,
      lis.year,
      lis.report_type,
      lis.report_id,
      lis.table_key,
      lis.class_code,
      class_name_map.class_name,
      lis.type_code,
      type_name_map.type_name,
      lis.item_code,
      lis.item_name;

    CREATE OR REPLACE VIEW dashboard_trend_yearly_v AS
    SELECT
      summary.department_id,
      summary.department_code,
      summary.department_name,
      summary.unit_id,
      summary.unit_code,
      summary.unit_name,
      summary.report_type,
      summary.year,
      summary.report_id,
      metric.metric_code,
      metric.metric_name,
      metric.metric_value
    FROM dashboard_budget_summary_v summary
    CROSS JOIN LATERAL (
      VALUES
        ('budget_revenue_total', '收入总计', summary.budget_revenue_total),
        ('budget_revenue_fiscal', '财政拨款收入', summary.budget_revenue_fiscal),
        ('budget_revenue_business', '事业收入', summary.budget_revenue_business),
        ('budget_revenue_operation', '事业单位经营收入', summary.budget_revenue_operation),
        ('budget_revenue_other', '其他收入', summary.budget_revenue_other),
        ('budget_expenditure_total', '支出总计', summary.budget_expenditure_total),
        ('budget_expenditure_basic', '基本支出', summary.budget_expenditure_basic),
        ('budget_expenditure_project', '项目支出', summary.budget_expenditure_project),
        ('fiscal_grant_revenue_total', '财政拨款收入合计', summary.fiscal_grant_revenue_total),
        ('fiscal_grant_expenditure_total', '财政拨款支出合计', summary.fiscal_grant_expenditure_total),
        ('fiscal_grant_expenditure_general', '一般公共预算财政拨款支出', summary.fiscal_grant_expenditure_general),
        ('fiscal_grant_expenditure_gov_fund', '政府性基金预算财政拨款支出', summary.fiscal_grant_expenditure_gov_fund),
        ('fiscal_grant_expenditure_capital', '国有资本经营预算财政拨款支出', summary.fiscal_grant_expenditure_capital),
        ('three_public_total', '三公经费合计', summary.three_public_total),
        ('three_public_outbound', '因公出国（境）费', summary.three_public_outbound),
        ('three_public_reception', '公务接待费', summary.three_public_reception),
        ('three_public_vehicle_total', '公务用车购置及运行费', summary.three_public_vehicle_total),
        ('three_public_vehicle_purchase', '公务用车购置费', summary.three_public_vehicle_purchase),
        ('three_public_vehicle_operation', '公务用车运行费', summary.three_public_vehicle_operation),
        ('operation_fund', '机关运行经费', summary.operation_fund)
    ) AS metric(metric_code, metric_name, metric_value)
    WHERE metric.metric_value IS NOT NULL;

    CREATE OR REPLACE VIEW dashboard_completion_status_v AS
    WITH expected_units AS (
      SELECT department_id, COUNT(*)::integer AS expected_unit_count
      FROM org_unit
      GROUP BY department_id
    ),
    report_stats AS (
      SELECT
        overview.department_id,
        overview.department_code,
        overview.department_name,
        overview.year,
        COUNT(*) FILTER (WHERE overview.report_type = 'BUDGET')::integer AS budget_report_count,
        COUNT(*) FILTER (WHERE overview.report_type = 'FINAL')::integer AS final_report_count,
        COUNT(DISTINCT overview.unit_id) FILTER (
          WHERE overview.report_type = 'BUDGET'
            AND overview.unit_id IS NOT NULL
        )::integer AS budget_submitted_unit_count,
        COUNT(DISTINCT overview.unit_id) FILTER (
          WHERE overview.report_type = 'FINAL'
            AND overview.unit_id IS NOT NULL
        )::integer AS final_submitted_unit_count,
        COUNT(*) FILTER (WHERE overview.source_system = 'archive_preview_batch')::integer AS preview_batch_count,
        COUNT(*) FILTER (WHERE overview.source_system = 'org_dept_annual_report')::integer AS direct_archive_count
      FROM dashboard_report_overview_v overview
      GROUP BY
        overview.department_id,
        overview.department_code,
        overview.department_name,
        overview.year
    )
    SELECT
      report_stats.department_id,
      report_stats.department_code,
      report_stats.department_name,
      report_stats.year,
      COALESCE(expected_units.expected_unit_count, 0) AS expected_unit_count,
      report_stats.budget_report_count,
      report_stats.final_report_count,
      report_stats.budget_submitted_unit_count,
      report_stats.final_submitted_unit_count,
      GREATEST(COALESCE(expected_units.expected_unit_count, 0) - report_stats.budget_submitted_unit_count, 0) AS budget_missing_unit_count,
      GREATEST(COALESCE(expected_units.expected_unit_count, 0) - report_stats.final_submitted_unit_count, 0) AS final_missing_unit_count,
      report_stats.preview_batch_count,
      report_stats.direct_archive_count
    FROM report_stats
    LEFT JOIN expected_units
      ON expected_units.department_id = report_stats.department_id;
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DROP VIEW IF EXISTS dashboard_completion_status_v;
    DROP VIEW IF EXISTS dashboard_trend_yearly_v;
    DROP VIEW IF EXISTS dashboard_subject_breakdown_v;
    DROP VIEW IF EXISTS dashboard_budget_summary_v;
    DROP VIEW IF EXISTS dashboard_report_overview_v;

    DROP FUNCTION IF EXISTS dashboard_resolve_line_item_amount(jsonb);
    DROP FUNCTION IF EXISTS dashboard_detect_multiplier_to_yuan(jsonb, text);
    DROP FUNCTION IF EXISTS dashboard_row_value(jsonb, integer);
    DROP FUNCTION IF EXISTS dashboard_payload_rows(jsonb);
    DROP FUNCTION IF EXISTS dashboard_parse_numeric(text);
    DROP FUNCTION IF EXISTS dashboard_canonicalize_table_key(text);
  `);
};
