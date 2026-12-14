// An existing unit or department assignment is NOT a budget roll-up grant.
// A dedicated customer account never inherits the department's child units.
exports.up = (pgm) => {
  pgm.addColumn('users', {
    budget_department_id: { type: 'uuid', references: 'org_department', onDelete: 'SET NULL' }
  });
  pgm.addConstraint('users', 'users_budget_department_exclusive', {
    check: 'budget_department_id IS NULL OR (department_id IS NULL AND unit_id IS NULL '
      + 'AND cardinality(managed_unit_ids) = 0 AND can_create_budget AND NOT can_create_final)'
  });
};

exports.down = (pgm) => {
  // Refuse to discard active grants without an explicit revocation first.
  pgm.sql(`DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM users WHERE budget_department_id IS NOT NULL)
      THEN RAISE EXCEPTION 'Revoke budget department grants before downgrade'; END IF;
  END $$;`);
  pgm.dropConstraint('users', 'users_budget_department_exclusive');
  pgm.dropColumn('users', 'budget_department_id');
};
