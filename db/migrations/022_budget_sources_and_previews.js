// Legacy drafts keep their original identifiers. A roll-up is not a unit (not even 本部).
exports.up = (pgm) => {
  for (const table of ['upload_job', 'report_draft', 'facts_budget']) {
    pgm.addColumn(table, { budget_department_id: { type: 'uuid', references: 'org_department', onDelete: 'RESTRICT' } });
    pgm.alterColumn(table, 'unit_id', { notNull: false });
    pgm.addConstraint(table, table + '_scope_xor', { check: 'num_nonnulls(unit_id, budget_department_id) = 1' });
  }
  pgm.addColumn('upload_job', { source_identity: { type: 'jsonb' } });
  pgm.addConstraint('upload_job', 'upload_job_budget_source_scope', {
    check: "(budget_department_id IS NULL OR source_identity IS NOT NULL) AND (source_identity IS NULL OR (stage = 'BUDGET' AND ((caliber = 'department' AND budget_department_id IS NOT NULL) OR (caliber = 'unit' AND unit_id IS NOT NULL))))"
  });
  pgm.dropConstraint('upload_job', 'upload_job_uniq_unit_id_year_file_hash');
  pgm.sql(`
    CREATE UNIQUE INDEX legacy_upload_hash ON upload_job (unit_id,year,file_hash) WHERE source_identity IS NULL;
    CREATE UNIQUE INDEX unit_budget_hash ON upload_job (unit_id,year,file_hash) WHERE source_identity IS NOT NULL;
    CREATE UNIQUE INDEX department_budget_hash ON upload_job (budget_department_id,year,file_hash) WHERE budget_department_id IS NOT NULL;
    CREATE TABLE budget_preview (
      id uuid PRIMARY KEY,
      draft_id uuid NOT NULL REFERENCES report_draft(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      revision timestamptz NOT NULL,
      snapshot_hash text NOT NULL,
      template_sha text NOT NULL,
      source_sha text NOT NULL,
      pdf_sha text NOT NULL,
      excel_sha text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      confirmed_version uuid UNIQUE REFERENCES report_version(id) ON DELETE RESTRICT
    );
    CREATE INDEX budget_preview_owner ON budget_preview (draft_id,user_id);
  `);
};

exports.down = (pgm) => {
  // Deliberately refuse a lossy rollback if rollups/duplicate legacy sources already exist.
  pgm.sql(`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM upload_job WHERE source_identity IS NOT NULL)
        THEN RAISE EXCEPTION 'Back up & migrate verified budget sources before downgrade'; END IF;
    END $$;
    DROP TABLE budget_preview;
    DROP INDEX legacy_upload_hash, unit_budget_hash, department_budget_hash;
    ALTER TABLE upload_job ADD CONSTRAINT upload_job_uniq_unit_id_year_file_hash UNIQUE(unit_id,year,file_hash);
  `);
  pgm.dropConstraint('upload_job', 'upload_job_budget_source_scope');
  pgm.dropColumn('upload_job', 'source_identity');
  for (const table of ['facts_budget', 'report_draft', 'upload_job']) {
    pgm.dropConstraint(table, table + '_scope_xor');
    pgm.alterColumn(table, 'unit_id', { notNull: true });
    pgm.dropColumn(table, 'budget_department_id');
  }
};
