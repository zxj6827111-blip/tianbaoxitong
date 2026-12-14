process.env.JWT_SECRET = 'test-only-budget-workflow';
process.env.REQUEST_LOG = 'off';
jest.mock('../src/services/reportExcelService', () => {
  const fs = require('node:fs/promises');
  const { ensureReportDir, getReportFilePath } = require('../src/services/reportStorage');
  const digest = v => require('node:crypto').createHash('sha256').update(v).digest('hex');
  return {
    resolveTemplatePath: () => __filename,
    renderExcel: jest.fn(async ({ values, reportVersionId, suffix }) => {
      await ensureReportDir();
      const excelPath = getReportFilePath({ reportVersionId, suffix });
      await fs.writeFile(excelPath, JSON.stringify(values));
      return { excelPath, excelSha: digest(await fs.readFile(excelPath)), templateSha: digest(await fs.readFile(__filename)) };
    })
  };
});
jest.mock('../src/services/excelPdfService', () => ({
  renderPdfFromExcel: jest.fn(async ({ excelPath, reportVersionId, suffix }) => {
    const fs = require('node:fs/promises');
    const { getReportFilePath } = require('../src/services/reportStorage');
    const pdfPath = getReportFilePath({ reportVersionId, suffix });
    await fs.writeFile(pdfPath, 'pdf:' + await fs.readFile(excelPath, 'utf8'));
    return { pdfPath, pdfSha: require('node:crypto').createHash('sha256').update(await fs.readFile(pdfPath)).digest('hex') };
  })
}));
jest.mock('../src/services/pdfPreflightService', () => ({
  validatePdfOutput: jest.fn(async () => ({ pageCount: 19, blankPages: [] }))
}));
const request = require('supertest');
const fs = require('node:fs/promises');
const db = require('../src/db');
const app = require('../src/app');
const { signToken } = require('../src/auth/jwt');
const { migrateUp } = require('./helpers/migrations');
const { create } = require('./helpers/createBudgetSource');
const { getReportFilePath } = require('../src/services/reportStorage');
const { validatePdfOutput } = require('../src/services/pdfPreflightService');
const { renderExcel } = require('../src/services/reportExcelService');
const { getUploadFilePath } = require('../src/services/uploadStorage');
jest.setTimeout(60000);

describe('verified annual budgets: real parser and database, isolated renderer doubles', () => {
  let dep, unit, admin, other, reporter, secondUnit;
  const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
  const auth = (req, account = admin) => req.set('Authorization', 'Bearer ' + signToken({ userId: account }));
  beforeAll(async () => {
    await migrateUp();
    dep = (await one("INSERT INTO org_department (code,name) VALUES ('BD','试验机构') RETURNING id")).id;
    unit = (await one("INSERT INTO org_unit (department_id,code,name) VALUES ($1,'BU','试验机构（本部）') RETURNING id", [dep])).id;
    secondUnit = (await one("INSERT INTO org_unit (department_id,code,name) VALUES ($1,'BU2','其他机构') RETURNING id", [dep])).id;
    const user = async (mail, role, id = null) => {
      const row = await one("INSERT INTO users (email,display_name,password_hash,unit_id) VALUES ($1,'预算测试','unused',$2) RETURNING id", [mail, id]);
      await db.query('INSERT INTO user_roles(user_id,role_id) SELECT $1,id FROM roles WHERE name=$2', [row.id, role]);
      return row.id;
    };
    admin = await user('a@example.invalid', 'admin');
    other = await user('b@example.invalid', 'admin');
    reporter = await user('r@example.invalid', 'reporter', unit);
  });
  afterAll(async () => { await db.pool.end(); });

  const upload = (bytes, caliber = 'unit', year = 2025, id = unit, who = admin) => {
    const req = auth(request(app).post('/api/uploads'), who).field('year', String(year)).field('department_id', dep).field('caliber', caliber);
    if (caliber === 'unit') req.field('unit_id', id);
    return req.attach('file', bytes, '预算.xlsx');
  };
  const endpoint = id => '/api/drafts/' + id;
  const get = async (url, account = admin) => auth(request(app).get(url), account);
  const save = async (url, data, revision, method = 'post', who = admin) => {
    const res = await auth(request(app)[method](url), who).send({ ...data, if_match_updated_at: revision });
    return res;
  };
  const expectOK = response => {
    if (response.status >= 300) throw new Error(response.status + ' ' + JSON.stringify(response.body));
    return response.body;
  };
  const fill = async id => {
    const url = endpoint(id);
    const detail = expectOK(await get(url));
    const inputs = require('./helpers/budgetSupplement').getBudgetTestInputs(detail);
    const items = detail.budget.line_items.map(r => ({ item_key: r.item_key, reason_text: '本年度示例用途。' }));
    expect(items.length).toBeGreaterThan(0);
    const updated = expectOK(await save(url + '/manual-inputs', { inputs }, detail.draft.updated_at, 'patch'));
    const reasons = expectOK(await save(url + '/line-items', { items }, updated.draft.updated_at, 'patch'));
    const checked = expectOK(await save(url + '/validate', {}, reasons.draft.updated_at));
    expect(checked.issues).toEqual([]);
    return expectOK(await save(url + '/submit', {}, checked.draft.updated_at)).draft.updated_at;
  };
  let draft, rollup;
  it('isolates same-year lead unit / department; rejects wrong subject, year, caliber, role and duplicate races', async () => {
    const bytes = create();
    const responses = await Promise.all([upload(bytes), upload(bytes)]);
    const first = expectOK(responses[0]);
    expect(expectOK(responses[1]).draft_id).toBe(first.draft_id);
    draft = first.draft_id;
    const detail = expectOK(await get(endpoint(draft)));
    expect(detail.draft.unit_name).toBe('试验机构（本部）');
    expect(detail.budget.facts.operation_fund).toBe(123400);
    const tables = expectOK(await get(endpoint(draft) + '/budget-tables'));
    expect(tables.tables.filter(t => t.status === 'READY')).toHaveLength(9);
    expect(tables.tables[0].title).toMatch(/^2025年单位/);
    expect((await upload(bytes, 'unit', 2024)).body.code).toBe('YEAR_MISMATCH');
    expect((await upload(bytes, 'unit', 2025, secondUnit)).body.code).toBe('SOURCE_NAME_MISMATCH');
    expect((await upload(bytes, 'department')).body.code).toBe('CALIBER_MISMATCH');
    expect((await upload(Buffer.from('bad'))).status).toBe(422);
    const dbytes = create(undefined, 'department');
    expect((await upload(dbytes, 'department', 2025, unit, reporter)).status).toBe(403);
    rollup = expectOK(await upload(dbytes, 'department')).draft_id;
    expect(rollup).not.toBe(draft);
    expect((await get(endpoint(rollup), reporter)).status).toBe(403);
    const dept = expectOK(await get(endpoint(rollup)));
    expect(dept.draft.unit_id).toBeNull();
    expect(dept.draft.unit_name).toBe('试验机构');
    expect(dept.budget.fields.some(f => f.key === 'project_title')).toBe(true);
    expect(detail.budget.fields.some(f => f.key === 'project_title')).toBe(false);
    expect((await one('SELECT count(*)::int n FROM report_draft')).n).toBe(2);
    const invalid = expectOK(await save(endpoint(draft) + '/validate', {}, detail.draft.updated_at));
    expect(invalid.fatal_count).toBeGreaterThan(0);
    expect((await save(endpoint(draft) + '/submit', {}, invalid.draft.updated_at)).status).toBe(409);
    expect((await save(endpoint(draft) + '/manual-inputs', { inputs: [{ key: 'unit_full_name', value_text: '改名' }] }, invalid.draft.updated_at, 'patch')).status).toBe(409);
  });
  it('keeps unknowns blank; blocks inconsistent supplements, false comparisons and number-only prose', async () => {
    const url = endpoint(draft);
    const detail = expectOK(await get(url));
    const { fields, facts } = detail.budget;
    const initial = new Map(detail.manual_inputs.map(row => [row.key, row]));
    for (const field of fields.filter(f => f.type !== 'text')) {
      expect(initial.get(field.key)?.value_numeric == null).toBe(true);
    }
    expect(facts.budget_expenditure_project).toBe(40);
    expect(fields.some(f => ['operation_agency_count','procurement_sme','performance_unit_count','project_amount'].includes(f.key))).toBe(false);
    const patch = async (inputs, rev) => save(url + '/manual-inputs', { inputs }, rev, 'patch');
    for (const [key, value_numeric, code] of [
      ['procurement_total', '1.001', 'INVALID_AMOUNT'], ['asset_vehicle_total', '0.5', 'INVALID_COUNT'],
      ['asset_vehicle_total', '-1', 'INVALID_COUNT'], ['procurement_total', false, 'INVALID_AMOUNT'],
      ['procurement_sme', 7, 'INVALID_INPUT_KEY'], ['project_amount', 1, 'INVALID_INPUT_KEY'],
      ['budget_revenue_total', 3, 'INVALID_INPUT_KEY']
    ]) {
      expect((await patch([{ key, value_numeric }], detail.draft.updated_at)).body.code).toBe(code);
    }
    const originalInputs = require('./helpers/budgetSupplement').getBudgetTestInputs(detail);
    const overrides = {
      prior_source: '2024年部门预算｜试验机构｜预算表第1页',
      procurement_total: 10, procurement_goods: 8, procurement_construction: 9, procurement_services: 7,
      procurement_source: '', performance_notes: '绩效项目共1项，纳入5项。', performance_amount: 41,
      state_owned_assets: '现有车辆总数1辆，其中其他用车3辆。', performance_project_count: 0,
      asset_vehicle_total: 1, asset_vehicle_other: 3, planned_vehicle_total: null, budget_change_reason: '0'
    };
    const malformed = originalInputs.map(input => {
      const { key } = input;
      if (key in overrides) return { key, ['value_text' in input ? 'value_text' : 'value_numeric']: overrides[key] };
      if (key.startsWith('asset_vehicle_')) return { key, value_numeric: '0.00' };
      return input;
    });
    const state = expectOK(await patch(malformed, detail.draft.updated_at));
    const badItems = detail.budget.line_items.map(({ item_key }) => ({ item_key, reason_text: '主要用于：0' }));
    const saved = expectOK(await save(url + '/line-items', { items: badItems }, state.draft.updated_at, 'patch'));
    const validation = expectOK(await save(url + '/validate', {}, saved.draft.updated_at));
    const { issues } = validation;
    const hits = rule => issues.filter(i => i.rule_id === rule).flatMap(i => i.evidence.manual_keys);
    expect(hits('DISCLOSURE_UNBALANCED')).toEqual(expect.arrayContaining(['procurement_total', 'asset_vehicle_total']));
    expect(hits('DISCLOSURE_LIMIT')).toContain('performance_amount');
    expect(hits('PERFORMANCE_SCOPE')).toContain('performance_project_count');
    expect(hits('STRUCTURED_VALUES_ONLY')).toEqual(expect.arrayContaining(['state_owned_assets', 'performance_notes']));
    expect(hits('BUDGET.RZ004')).toEqual(expect.arrayContaining(['budget_change_reason','planned_vehicle_total','procurement_source']));
    expect(hits('PRIOR_SOURCE')).toContain('prior_source');
    expect(issues.some(i => i.rule_id === 'REASON_REQUIRED_MISSING')).toBe(true);
    for (const endpoint of ['/submit','/preview','/generate']) {
      expect((await save(url + endpoint, {}, validation.draft.updated_at)).status).toBe(endpoint === '/preview' ? 400 : 409);
    }
    expect((await one('SELECT count(*)::int n FROM budget_preview')).n).toBe(0);
  });
  it('renders the two reporting scopes from exact values, validates both fleets and nested SME reserves', async () => {
    const detail = expectOK(await get(endpoint(rollup)));
    const { getBudgetTestInputs } = require('./helpers/budgetSupplement');
    const { loadBudgetDraft } = require('../src/services/budgetWorkflow');
    const initial = getBudgetTestInputs(detail);
    const amounts = {
      procurement_total: 100, procurement_goods: 0.10, procurement_construction: 0.20, procurement_services: 99.70,
      procurement_sme: 50, procurement_micro: 20, asset_vehicle_total: 2, asset_vehicle_other: 2,
      planned_vehicle_total: 1, planned_vehicle_emergency: 1
    };
    for (const row of initial) {
      if (row.key in amounts) row.value_numeric = amounts[row.key];
      else if (/^(asset|planned)_vehicle_/.test(row.key)) row.value_numeric = 0;
    }
    const rev = expectOK(await save(endpoint(rollup) + '/manual-inputs', { inputs: initial }, detail.draft.updated_at, 'patch')).draft.updated_at;
    const items = detail.budget.line_items.map(i => ({ item_key: i.item_key, reason_text: '教学费用。' }));
    let revision = expectOK(await save(endpoint(rollup) + '/line-items', { items }, rev, 'patch')).draft.updated_at;
    const tested = await loadBudgetDraft(detail.draft);
    expect(tested.issues).toEqual([]);
    expect(tested.values.prior_reference).toMatchObject({ mode: 'manual', caliber: 'department', year: 2024, subject: '试验机构' });
    const notes = tested.values.manual_inputs.other_notes.value_text;
    expect(notes).toContain('三、政府采购预算情况');
    expect(notes).toContain('政府采购货物预算0.10元');
    expect(notes).toContain('面向中小企业预留政府采购项目预算金额0.01万元');
    expect(notes).toContain('涉及项目预算资金40.00元');
    expect(notes).toContain('共有车辆2辆');
    expect(notes).toContain('安排购置车辆1辆');
    expect(notes).toContain('应急保障用车1辆');
    expect(notes.indexOf('四、绩效目标设置情况')).toBeLessThan(notes.indexOf('五、国有资产占有使用情况'));
    expect(notes).not.toContain('台账');
    expect(tested.values.manual_inputs.project_budget_arrangement.value_text).toContain('财政资金预算安排40.00元');
    const overrides = {
      procurement_sme: 101, procurement_micro: 102, operation_agency_count: 0, performance_unit_count: 0,
      project_amount: 41, planned_vehicle_total: 0, asset_vehicle_secret: null, prev_three_public_outbound: 1,
      three_public_outbound_reason: '', prior_source: '2024年部门预算｜其他机构｜第一张预算表'
    };
    const inputs = Object.entries(overrides).map(([key, value]) =>
      ({ key, [typeof value === 'string' ? 'value_text' : 'value_numeric']: value }));
    revision = expectOK(await save(endpoint(rollup) + '/manual-inputs', { inputs }, revision, 'patch')).draft.updated_at;
    const validation = expectOK(await save(endpoint(rollup) + '/validate', {}, revision));
    const hits = rule => validation.issues.filter(i => i.rule_id === rule).flatMap(i => i.evidence.manual_keys);
    expect(hits('DISCLOSURE_LIMIT')).toEqual(expect.arrayContaining(['procurement_sme','procurement_micro','project_amount']));
    expect(hits('DISCLOSURE_UNBALANCED')).toContain('planned_vehicle_total');
    expect(hits('BUDGET.RZ004')).toEqual(expect.arrayContaining(['asset_vehicle_secret', 'three_public_outbound_reason']));
    expect(hits('OPERATION_SCOPE')).toContain('operation_agency_count');
    expect(hits('PERFORMANCE_UNITS')).toContain('performance_unit_count');
    expect(hits('PRIOR_SOURCE')).toContain('prior_source');
    expect(hits('BUDGET_UNBALANCED')).toContain('prev_three_public_outbound');
  });
  it('cannot promote changed or cross-account pairs; failed preflight leaves no version', async () => {
    const url = endpoint(draft);
    const revision = await fill(draft);
    const detail = expectOK(await get(url));
    const snapshot = await require('../src/services/budgetWorkflow').loadBudgetDraft(detail.draft);
    const manual = snapshot.values.manual_inputs;
    const sections = manual.other_notes.value_text.split('五、国有资产占有使用情况')[1];
    expect(sections.match(/用车0辆/g)).toHaveLength(16);
    for (const prefix of ['asset', 'planned']) {
      const key = prefix + '_vehicle_other';
      expect(manual[prefix + '_vehicle_total'].value_numeric).toBe(0);
      expect(manual[key].value_numeric).toBeNull();
      expect(detail.manual_inputs.find(i => i.key === key).value_numeric).toBeNull();
    }
    validatePdfOutput.mockRejectedValueOnce(new Error('test preflight rejection'));
    expect((await save(url + '/preview', {}, revision)).status).toBe(500);
    expect((await one('SELECT count(*)::int n FROM budget_preview')).n).toBe(0);
    expect((await one('SELECT count(*)::int n FROM report_version')).n).toBe(0);
    const preview = expectOK(await save(url + '/preview', {}, revision));
    const confirm = { preview_id: preview.preview_id, confirm: true };
    expect((await get(url + '/preview/pdf')).status).toBe(409);
    expect((await get(url + '/preview/pdf?preview_id=' + preview.preview_id, other)).status).toBe(409);
    expect((await save(url + '/generate', confirm, revision, 'post', other)).status).toBe(409);
    const draftInfo = expectOK(await get(url)).draft;
    const source = getUploadFilePath(draftInfo.upload_id, draftInfo.file_name);
    const bytes = await fs.readFile(source);
    await fs.writeFile(source, Buffer.concat([bytes, Buffer.from('stale')]));
    try { expect((await save(url + '/generate', confirm, revision)).status).toBe(409); }
    finally { await fs.writeFile(source, bytes); }
    const path = getReportFilePath({ reportVersionId: 'budget_' + preview.preview_id, suffix: 'report.xlsx' });
    await fs.writeFile(path, 'mixed pair');
    expect((await save(url + '/generate', confirm, revision)).body.code).toBe('PREVIEW_CHANGED');
    expect((await one('SELECT count(*)::int n FROM report_version')).n).toBe(0);
    const next = expectOK(await save(url + '/preview', {}, revision));
    const changes = { inputs: [{ key: 'budget_change_reason', value_text: '已调整' }] };
    expectOK(await save(url + '/manual-inputs', changes, revision, 'patch'));
    expect((await save(url + '/manual-inputs', changes, revision, 'patch')).status).toBe(409);
    expect((await get(url + '/preview/pdf?preview_id=' + next.preview_id)).status).toBe(409);
  });
  it('revalidates persisted numeric supplements before preview and confirmation even after submission', async () => {
    const url = endpoint(draft);
    const rev = await fill(draft);
    const update = async value => db.query("UPDATE manual_inputs SET value_numeric=$1 WHERE draft_id=$2 AND key='procurement_goods'", [value, draft]);
    await update(1);
    expect((await save(url + '/preview', {}, rev)).body.code).toBe('FATAL_VALIDATION');
    await update(null);
    const preview = expectOK(await save(url + '/preview', {}, rev));
    await update(1);
    expect((await save(url + '/generate', { preview_id: preview.preview_id, confirm: true }, rev)).body.code).toBe('FATAL_VALIDATION');
    await update(null);
    expect((await one('SELECT count(*)::int n FROM report_version')).n).toBe(0);
  });
  it('freezes the reviewed pair once, even on concurrent confirm, and preserves it on same-year reupload', async () => {
    for (const id of [draft, rollup]) {
      const url = endpoint(id);
      const revision = await fill(id);
      const preview = expectOK(await save(url + '/preview', {}, revision));
      const confirm = { preview_id: preview.preview_id, confirm: true };
      const previewPdf = await get(url + '/preview/pdf?preview_id=' + preview.preview_id);
      expect(previewPdf.status).toBe(200);
      expect((await save(url + '/generate', { preview_id: preview.preview_id }, revision)).status).toBe(409);
      const calls = renderExcel.mock.calls.length;
      const results = await Promise.all([save(url + '/generate', confirm, revision), save(url + '/generate', confirm, revision)]);
      expect(results.map(r => r.status).sort()).toEqual([201, 409]);
      const result = results.find(r => r.status === 201).body;
      const version = result.report_version_id;
      expect(result.provenance.prior_budget.mode).toBe('manual');
      expect(result.provenance.prior_budget.year).toBe(2024);
      expect(result.provenance.manual_source_hashes.assets_source).toMatch(/^[a-f0-9]{64}$/);
      expect(JSON.stringify(result.provenance)).not.toContain('验收台账');
      expect(renderExcel.mock.calls.length).toBe(calls);
      const route = '/api/report_versions/' + version + '/download/';
      expect((await get(route + 'pdf')).body).toEqual(previewPdf.body);
      expect((await get(route + 'excel')).status).toBe(200);
      if (id === rollup) expect((await get(route + 'excel', reporter)).status).toBe(403);
      expect((await upload(Buffer.from('damaged'))).status).toBe(422);
      expect((await get(route + 'pdf')).body).toEqual(previewPdf.body);
    }
    const different = expectOK(await upload(Buffer.concat([create(), Buffer.from('new version')])));
    expect(different.draft_id).not.toBe(draft);
    expect((await one('SELECT count(*)::int n FROM report_version')).n).toBe(2);
    expect((await one('SELECT count(*)::int n FROM report_draft')).n).toBe(3);
  });
  it('requires exact prior version, subject and caliber; re-reads the original before confirmation', async () => {
    const prior = create(data => { for (const table of data) table.A2 = table.A2.replace('2025', '2024'); });
    const old = expectOK(await upload(prior, 'unit', 2024));
    const source = expectOK(await get(endpoint(old.draft_id))).draft;
    const url = endpoint(draft);
    const detail = expectOK(await get(url));
    const [version] = detail.budget.previous_sources;
    expect(version.id).toBe(source.upload_id);
    const inputs = require('./helpers/budgetSupplement').getBudgetTestInputs(detail, version);
    const citation = inputs.find(i => i.key === 'prior_source').value_text;
    let rev = expectOK(await save(url + '/manual-inputs', { inputs }, detail.draft.updated_at, 'patch')).draft.updated_at;
    const attempt = async values => {
      rev = expectOK(await save(url + '/manual-inputs', { inputs: values }, rev, 'patch')).draft.updated_at;
      const check = expectOK(await save(url + '/validate', {}, rev));
      rev = check.draft.updated_at;
      return check.issues.map(i => i.rule_id);
    };
    expect(await attempt([{ key: 'prior_source', value_text: '其他单位 ' + citation }])).toContain('PRIOR_VERSION_MISMATCH');
    expect(await attempt([{ key: 'prior_source', value_text: citation }, { key: 'prev_operation_fund', value_numeric: 1 }]))
      .toContain('PRIOR_VERSION_MISMATCH');
    expect(await attempt(inputs)).toEqual([]);
    rev = expectOK(await save(url + '/submit', {}, rev)).draft.updated_at;
    const preview = expectOK(await save(url + '/preview', {}, rev));
    const file = getUploadFilePath(source.upload_id, source.file_name);
    await fs.writeFile(file, Buffer.concat([prior, Buffer.from('changed')]));
    try {
      expect((await save(url + '/generate', { preview_id: preview.preview_id, confirm: true }, rev)).body.code).toBe('PRIOR_VERSION_MISMATCH');
    } finally { await fs.writeFile(file, prior); }
  });
  it('matches current vehicle purchases to structured counts without populating blanks from narrative', async () => {
    const bytes = create(data => { data[8].E9 = 15; }, 'department');
    const id = expectOK(await upload(bytes, 'department')).draft_id;
    const url = endpoint(id);
    const detail = expectOK(await get(url));
    expect(detail.budget.facts.three_public_vehicle_purchase).toBe(150000);
    const sample = require('./helpers/budgetSupplement').getBudgetTestInputs(detail);
    const reason = '2025年新增1辆公务用车购置，但与2024年购置的车辆类型不同。';
    const replacements = {
      three_public_vehicle_total_reason: reason,
      budget_change_reason: '因新增两项街道便民服务改革工作，扩大服务覆盖面。',
      project_overview: '整合两个社区的托育服务，形成一个便民服务中心。'
    };
    for (const input of sample) {
      if (input.key in replacements) input.value_text = replacements[input.key];
      if (input.key === 'planned_vehicle_total') input.value_numeric = null;
    }
    const first = expectOK(await save(url + '/manual-inputs', { inputs: sample }, detail.draft.updated_at, 'patch'));
    const items = detail.budget.line_items.map(i => ({ item_key: i.item_key, reason_text: '业务支出。' }));
    let revision = expectOK(await save(url + '/line-items', { items }, first.draft.updated_at, 'patch')).draft.updated_at;
    const check = async inputs => {
      if (inputs) revision = expectOK(await save(url + '/manual-inputs', { inputs }, revision, 'patch')).draft.updated_at;
      const result = expectOK(await save(url + '/validate', {}, revision));
      revision = result.draft.updated_at;
      return result.issues.flatMap(i => i.evidence.manual_keys || [i.rule_id]);
    };
    expect(await check()).toContain('planned_vehicle_total');
    const stored = expectOK(await get(url)).manual_inputs;
    expect(stored.find(i => i.key === 'planned_vehicle_total').value_numeric).toBeNull();
    expect(await check([{ key: 'planned_vehicle_total', value_numeric: 1 }])).toEqual([]);
    const ok = await require('../src/services/budgetWorkflow').loadBudgetDraft(detail.draft);
    expect(ok.values.manual_inputs.other_notes.value_text).toContain(reason);
    expect(ok.values.facts.three_public_vehicle_purchase).toBe(150000);
    const bad = {
      three_public_vehicle_total_reason: reason.replace('1辆', '2辆'),
      operation_explanation: '本部门未安排机关运行经费。',
      glossary: '名词解释：本部门本年财政拨款收入预算合计为9999万元。',
      budget_change_reason: '（待填）',
      prior_source: '2024年部门预算｜试验机构｜乙测试局2024年收入预算表第7页'
    };
    const rejected = await check(Object.entries(bad).map(([key, value_text]) => ({ key, value_text })));
    expect(rejected).toEqual(expect.arrayContaining(Object.keys(bad)));
    expect((await save(url + '/preview', {}, revision)).body.code).toBe('FATAL_VALIDATION');
  });
});
