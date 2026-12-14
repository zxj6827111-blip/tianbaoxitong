exports.up = (pgm) => {
  pgm.sql(`
    CREATE INDEX IF NOT EXISTS org_dept_annual_report_dashboard_filter_idx
      ON org_dept_annual_report (year, report_type, department_id, unit_id);

    CREATE INDEX IF NOT EXISTS org_dept_table_data_dashboard_latest_idx
      ON org_dept_table_data (
        report_id,
        dashboard_canonicalize_table_key(table_key),
        updated_at DESC,
        created_at DESC,
        id DESC
      );

    CREATE INDEX IF NOT EXISTS org_dept_line_items_dashboard_breakdown_idx
      ON org_dept_line_items (
        report_id,
        dashboard_canonicalize_table_key(table_key)
      );

    CREATE INDEX IF NOT EXISTS archive_preview_batch_dashboard_latest_idx
      ON archive_preview_batch (report_id, created_at DESC, id DESC);
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DROP INDEX IF EXISTS archive_preview_batch_dashboard_latest_idx;
    DROP INDEX IF EXISTS org_dept_line_items_dashboard_breakdown_idx;
    DROP INDEX IF EXISTS org_dept_table_data_dashboard_latest_idx;
    DROP INDEX IF EXISTS org_dept_annual_report_dashboard_filter_idx;
  `);
};
