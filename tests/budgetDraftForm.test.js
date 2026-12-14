const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ts = require('typescript');
// Use the app's TypeScript compiler; no browser or live API in pure form tests.
const source = fs.readFileSync(path.join(__dirname, '../ui/src/components/workbench/budgetDraftForm.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020
} });
const form = {};
require('node:vm').runInNewContext(outputText, { exports: form, crypto: crypto.webcrypto });

describe('budget form controls', () => {
  it('keeps unknown money and counts null and preserves real zeros on save', () => {
    const fields = [{ key: 'procurement_total', type: 'money' }, { key: 'asset_vehicle_total', type: 'count' }];
    expect(form.packManualInputs(fields, { asset_vehicle_total: ' ' }).map(f => f.value_numeric)).toEqual([null, null]);
    expect(form.packManualInputs(fields, { procurement_total: '0', asset_vehicle_total: '0.00' })
      .map(f => f.value_numeric)).toEqual(['0', '0.00']);
    expect(form.numberErrors(fields, { procurement_total: '3,000', asset_vehicle_total: '0.5' })).toHaveLength(2);
    expect(form.numberErrors(fields, { procurement_total: '3.02', asset_vehicle_total: '5.00' })).toHaveLength(0);
    expect(form.isPrior(fields[0])).toBe(false);
    expect(form.isPrior({key: 'prev_operation_fund', group: 'prior'})).toBe(true);
  });
  it('reflects conditional totals, year-on-year changes and unreported performance', () => {
    const reason = { key: 'travel_reason', required_when_changed: 'travel' };
    expect(form.isRequired(reason, { prev_travel: '' }, { travel: 25 })).toBe(false);
    expect(form.isRequired(reason, { prev_travel: '0' }, { travel: 25 })).toBe(true);
    expect(form.isRequired(reason, { prev_travel: '25.00' }, { travel: 25 })).toBe(false);
    const part = { key: 'part', required_when_positive: 'total' };
    expect(form.isRequired(part, { total: '5' }, {})).toBe(true);
    expect(form.isRequired(part, { total: '0' }, {})).toBe(false);
    expect(form.isRequired({ key: 'performance_notes', required: false },
      { performance_project_count: '0' }, { budget_expenditure_project: 12 })).toBe(true);
  });
  it('links every field implicated by a cross-check, plus the page of a short explanation', () => {
    expect(form.issueKeys({evidence: { missing_keys: [{key: 'one'}], manual_keys: ['one','two'], keys: ['three'] }}))
      .toEqual(['one','two','three']);
    const [error] = form.printIssues({ sparsePages: [{ page: 5, heading: '名词解释' }] });
    expect(form.issueKeys(error)).toEqual(['glossary']);
    expect(error.message).toMatch(/第 5 页/);
  });
  it('requires the previewed bytes and matching formal version receipt', async () => {
    const sha = text => crypto.createHash('sha256').update(text).digest('hex');
    const batch = { source_sha256: sha('source'), snapshot_sha256: sha('snapshot'), template_sha256: sha('template'),
      pdf_sha256: sha('pdf'), excel_sha256: sha('excel'), preview_id:'preview', preflight: { page_count: 19, blank_pages: [] } };
    expect(await form.checkPreview(batch, sha('source'), new Blob(['pdf']))).toBe(true);
    expect(await form.checkPreview(batch, sha('source'), new Blob(['altered']))).toBe(false);
    expect(await form.checkPreview(batch, sha('other'), new Blob(['pdf']))).toBe(false);
    const receipt = { report_version_id: '4', receipt: { latest_report_version: { id: '4' } },
      provenance: { preview_id:'preview', draftSnapshotHash: sha('snapshot'), source_sha256: sha('source'), template_sha256: sha('template') } };
    expect(form.matchesFrozenReceipt(batch, receipt)).toBe(true);
    expect(form.matchesFrozenReceipt(batch, { ...receipt, report_version_id: '5' })).toBe(false);
    expect(form.matchesFrozenReceipt(batch, { ...receipt, provenance: { ...receipt.provenance, preview_id:'other' } })).toBe(false);
  });
});
