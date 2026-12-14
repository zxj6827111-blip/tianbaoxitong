// No conversion of BUDGET rows or legacy department scopes. FINAL is opt-in.
exports.up = pgm => pgm.sql(`
  CREATE TABLE final_department_grant (
    user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    department_id uuid NOT NULL REFERENCES org_department ON DELETE CASCADE,
    granted_by uuid REFERENCES users ON DELETE SET NULL,
    granted_at timestamptz NOT NULL DEFAULT now()
  );
  -- Do not resurrect an earlier department grant after transfer or revocation.
  CREATE FUNCTION invalidate_final_grant() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    IF TG_TABLE_NAME='users' THEN
      DELETE FROM final_department_grant WHERE user_id=OLD.id;
    ELSE
      DELETE FROM final_department_grant WHERE user_id=OLD.user_id;
    END IF;
    RETURN OLD;
  END $$;
  CREATE TRIGGER expire_final_scope AFTER UPDATE ON users FOR EACH ROW
    WHEN (OLD.department_id IS DISTINCT FROM NEW.department_id OR NEW.can_create_final=false)
    EXECUTE FUNCTION invalidate_final_grant();
  CREATE TRIGGER expire_final_role AFTER DELETE OR UPDATE ON user_roles
    FOR EACH ROW EXECUTE FUNCTION invalidate_final_grant();

  CREATE TABLE final_draft (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id uuid NOT NULL REFERENCES users ON DELETE RESTRICT,
    department_id uuid NOT NULL REFERENCES org_department ON DELETE RESTRICT,
    unit_id uuid REFERENCES org_unit ON DELETE RESTRICT,
    subject jsonb NOT NULL,
    file_name text NOT NULL,
    source_sha text NOT NULL CHECK (source_sha ~ '^[a-f0-9]{64}$'),
    source_file bytea NOT NULL CHECK (encode(digest(source_file,'sha256'),'hex')=source_sha),
    supplements jsonb NOT NULL DEFAULT '{}'::jsonb,
    revision int NOT NULL DEFAULT 1 CHECK (revision>0),
    edited_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (owner_id,source_sha)
  );
  CREATE INDEX final_recent ON final_draft(owner_id,edited_at DESC);
  CREATE TABLE final_preview (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    draft_id uuid NOT NULL UNIQUE REFERENCES final_draft ON DELETE CASCADE,
    revision int NOT NULL,
    snapshot_sha text NOT NULL,
    ready boolean NOT NULL,
    pdf bytea NOT NULL,
    pdf_sha text NOT NULL CHECK (encode(digest(pdf,'sha256'),'hex')=pdf_sha),
    viewed_at timestamptz
  );
  CREATE TABLE final_version (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    draft_id uuid NOT NULL REFERENCES final_draft ON DELETE RESTRICT,
    revision int NOT NULL,
    snapshot jsonb NOT NULL,
    snapshot_sha text NOT NULL,
    pdf bytea NOT NULL,
    pdf_sha text NOT NULL CHECK (encode(digest(pdf,'sha256'),'hex')=pdf_sha),
    confirmed_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(draft_id,revision)
  );
  CREATE FUNCTION reject_final_overwrite() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    RAISE EXCEPTION 'Cannot rewrite a FINAL source or issued report';
  END $$;
  CREATE TRIGGER fixed_final_source BEFORE UPDATE OF owner_id,department_id,unit_id,subject,source_sha,source_file,file_name,id
    ON final_draft FOR EACH ROW EXECUTE FUNCTION reject_final_overwrite();
  CREATE TRIGGER fixed_final_version BEFORE UPDATE OR DELETE ON final_version
    FOR EACH ROW EXECUTE FUNCTION reject_final_overwrite();
`);

exports.down = pgm => pgm.sql(`
  DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM final_draft) OR EXISTS (SELECT 1 FROM final_department_grant)
      THEN RAISE EXCEPTION 'Archive FINAL reports, sources and grants before downgrade'; END IF;
  END $$;
  DROP TRIGGER expire_final_scope ON users;
  DROP TRIGGER expire_final_role ON user_roles;
  DROP TABLE final_version, final_preview, final_draft, final_department_grant;
  DROP FUNCTION reject_final_overwrite(), invalidate_final_grant();
`);
