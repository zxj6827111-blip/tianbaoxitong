export type Field = {
  key: string; label: string; type: 'money' | 'count' | 'text';
  group?: 'basic' | 'prior' | 'procurement' | 'assets' | 'performance' | 'project';
  placeholder?: string; source_prefix?: string; required?: boolean;
  required_when_positive?: string; required_when_changed?: string;
};
export type Issue = {
  message: string;
  evidence?: {
    missing_keys?: { key: string }[]; item_key?: string; manual_keys?: string[];
    line_item_keys?: string[]; keys?: string[]; key?: string;
  }
};
export type Values = Record<string, string>;
export const isPrior = (f: Field) => f.group === 'prior' || f.key === 'prior_source' || f.key.startsWith('prev_');

export const isRequired = (f: Field, values: Values, facts: Record<string, number>) => {
  if (f.key === 'performance_notes' && facts.budget_expenditure_project > 0
    && values.performance_project_count?.trim() && Number(values.performance_project_count) === 0) return true;
  if (f.required_when_positive) return Number(values[f.required_when_positive]) > 0;
  if (f.required_when_changed) {
    const previous = values['prev_' + f.required_when_changed]?.trim();
    const current = facts[f.required_when_changed];
    return !!previous && Number.isFinite(Number(previous)) && Number.isFinite(current)
      && Math.round(Number(previous) * 100) !== Math.round(current * 100);
  }
  return f.required !== false;
};

export function issueKeys(issue: Issue) {
  const e = issue.evidence;
  return [...new Set([...(e?.missing_keys || []).map(k => k.key), e?.item_key, ...(e?.manual_keys || []),
    ...(e?.line_item_keys || []), ...(e?.keys || []), e?.key].filter((k): k is string => !!k))];
}

export const packManualInputs = (fields: Field[], values: Values) => fields.map(f => {
  const value = values[f.key]?.trim() || '';
  return f.type === 'text' ? { key: f.key, value_text: value } : { key: f.key, value_numeric: value || null };
});

// Keep zero distinct from a missing value, including values returned as
// PostgreSQL decimal strings. Never coerce an empty text field to Number('').
export function numberErrors(fields: Field[], values: Values): Issue[] {
  return fields.flatMap(f => {
    const value = values[f.key]?.trim();
    if (f.type === 'text' || !value) return [];
    const count = f.type === 'count';
    const pattern = count ? /^\d{1,9}(?:\.0{1,2})?$/ : /^\d{1,13}(?:\.\d{1,2})?$/;
    return pattern.test(value) ? [] : [{
      message: f.label + (count ? '请填写不超过 9 位的非负整数。' : '请按元填写非负数，最多保留两位小数，不加千分位或单位。'),
      evidence: { manual_keys: [f.key] }
    }];
  });
}

export type Preview = {
  preview_id: string; url: string; preflight: { page_count: number; blank_pages: number[] };
  pdf_sha256: string; excel_sha256: string; source_sha256: string; snapshot_sha256: string; template_sha256: string;
};

export async function checkPreview(batch: Omit<Preview, 'url'>, sourceHash: string, blob: Blob) {
  const hex = /^[0-9a-f]{64}$/i;
  if (!batch.preview_id || batch.source_sha256 !== sourceHash || !batch.preflight?.page_count
    || batch.preflight.blank_pages?.length || !blob.size ||
    ![batch.pdf_sha256, batch.excel_sha256, batch.snapshot_sha256, batch.template_sha256].every(s => hex.test(s))) return false;
  // The server additionally validates both digests before sending the bytes
  // and again under the draft lock. Browser crypto requires localhost/HTTPS.
  if (!globalThis.crypto?.subtle) return true;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('') === batch.pdf_sha256;
}

export function matchesFrozenReceipt(preview: Preview, result: {
  report_version_id: string; receipt: { latest_report_version?: { id: string } };
  provenance?: { preview_id?: string; source_sha256?: string; template_sha256?: string; draftSnapshotHash?: string };
}) {
  return !!result.report_version_id && result.receipt?.latest_report_version?.id === result.report_version_id
    && result.provenance?.preview_id === preview.preview_id && result.provenance.source_sha256 === preview.source_sha256
    && result.provenance.template_sha256 === preview.template_sha256 && result.provenance.draftSnapshotHash === preview.snapshot_sha256;
}

export function printIssues(details?: {
  sparsePages?: { page: number; heading?: string }[]; blankPages?: number[];
  findings?: { code: string; heading?: string; table?: number; page?: number; sheet?: number }[];
}): Issue[] {
  const sections: Record<string, string> = {
    主要职能: 'main_functions', 机构设置: 'organizational_structure', 名词解释: 'glossary',
    预算编制说明: 'budget_change_reason', 项目经费情况说明: 'project_title'
  };
  const issues: Issue[] = (details?.sparsePages || []).map(({ page, heading }) => ({
    message: 'PDF 第 ' + page + ' 页“' + (heading || '正文') + '”内容过少，请核对是否漏填或显示不完整。',
    evidence: { key: sections[heading || ''] }
  }));
  for (const page of details?.blankPages || []) issues.push({ message: 'PDF 第 ' + page + ' 页为空白，未导出。请核对版式。' });
  for (const f of details?.findings || []) {
    if (f.code === 'SPARSE_PAGES' || f.code === 'BLANK_PAGES') continue;
    const location = f.page ? '第 ' + f.page + ' 页' : f.table ? '预算表 ' + f.table
      : f.heading ? '“' + f.heading + '”' : f.sheet ? '第 ' + f.sheet + ' 张工作表' : '';
    issues.push({ message: 'PDF ' + location + ' 未通过版式或内容核对，请核实章节、表格及金额是否完整。',
      evidence: { key: sections[f.heading || ''] } });
  }
  return issues;
}
