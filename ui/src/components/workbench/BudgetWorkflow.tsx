import React, { useEffect, useState } from 'react';
import { apiClient } from '../../utils/apiClient';
import { BudgetTablesViewer } from './BudgetTablesViewer';

import { checkPreview, isPrior, isRequired, issueKeys, matchesFrozenReceipt, numberErrors, packManualInputs, printIssues } from './budgetDraftForm';
import type { Field, Issue, Preview } from './budgetDraftForm';
type Item = { item_key: string; item_label: string; amount_current_wanyuan: number; reason_text: string };
type Source = { id: string; year: number; file_name: string; file_hash: string; amounts: Record<string, number> };
type Manual = { key: string; value_text?: string; value_numeric?: string | number | null; evidence?: { source?: string } };
type Version = { id: string; version_no: number; generated_at: string; pdf_sha256: string; excel_sha256: string };
type Detail = {
  draft: { id: string; year: number; caliber: 'unit' | 'department'; unit_name: string; file_name: string;
    file_hash: string; updated_at: string; source_identity: { warnings: Issue[] } };
  budget: { fields: Field[]; line_items: Item[]; previous_sources: Source[]; versions: Version[];
    facts: Record<string, number>; labels: Record<string, string> };
  manual_inputs: Manual[];
};

const primary = 'rounded-lg bg-teal-800 text-white px-4 py-2 text-sm hover:bg-teal-900 disabled:opacity-50';
const secondary = 'rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm hover:bg-slate-100 disabled:opacity-50';
const panel = 'rounded-xl border border-slate-200 bg-white p-5 space-y-4';
const input = 'mt-1 block w-full rounded-md border border-slate-300 p-2 text-sm text-slate-900 focus:ring-2 focus:ring-teal-600';
const amount = (v: number) => v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const groups = [
  ['basic', '主要职能、机构设置和编制说明', '核对从本年原表带入的文字。收入、支出、同比增减和“三公”分项由系统计算，只补实际原因。'],
  ['procurement', '政府采购预算情况', '请按政府采购预算表填写。货物、工程、服务之和须等于总额；确认无采购时，总额填 0，分类可以留空。'],
  ['performance', '绩效目标设置情况', '按绩效目标申报表填写。存在项目支出但未编报绩效目标时，须说明原因。'],
  ['assets', '国有资产占有使用情况', '存量与本年购置分开填写。各类车辆之和须等于合计；合计为 0 时可不填分类。设备数不含车辆。'],
  ['project', '部门项目经费情况说明', '填写选定公开项目的立项依据、责任主体、实施安排和绩效目标。年度财政资金金额单列，勿重复写入用途。']
] as const;

function focusKey(key: string) {
  const target = document.getElementById(key);
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: 'center' });
}

export function BudgetWorkflow({ initial, onBack }: { initial: Detail; onBack: () => void }) {
  const { draft, budget } = initial;
  const canRenderYear = [2024, 2025, 2026].includes(Number(draft.year));
  const [revision, setRevision] = useState(draft.updated_at);
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries([
    ...initial.manual_inputs.map(i => [i.key, i.value_numeric == null ? (i.value_text ?? '')
      : String(i.value_numeric).replace(/\.0+$/, '')]),
    ...budget.line_items.map(i => [i.item_key, i.reason_text])
  ]));
  const editable = new Set([...budget.fields.map(f => f.key), ...budget.line_items.map(i => i.item_key)]);
  const labelFor = (key: string) => budget.fields.find(f => f.key === key)?.label
    || budget.line_items.find(i => i.item_key === key)?.item_label || budget.labels[key];
  const pending = [...budget.fields.filter(f => isRequired(f, values, budget.facts)).map(f => f.key),
    ...budget.line_items.map(i => i.item_key)].filter(k => !values[k]?.trim());
  const [versions, setVersions] = useState(budget.versions);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [errors, setErrors] = useState<Issue[]>(draft.source_identity.warnings);
  const [target, setTarget] = useState('');
  const showIssues = (issues: Issue[]) => {
    setErrors(issues);
    const key = issues.flatMap(issueKeys).find(k => editable.has(k));
    setTarget(key || 'budget-issues');
  };
  useEffect(() => {
    if (!busy && target) { focusKey(target); setTarget(''); }
  }, [busy, target]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [tablesReady, setTablesReady] = useState(false);
  const [tablesOpen, setTablesOpen] = useState(false);
  const onTables = React.useCallback((s: { ready: number; loaded: boolean; total: number }) =>
    setTablesReady(s.loaded && s.total === 9 && s.ready === 9), []);
  useEffect(() => () => { if (preview?.url) URL.revokeObjectURL(preview.url); }, [preview]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const invalidate = () => {
    setPreview(null);
    setConfirmed(false);
    setMessage('');
  };
  const edit = (changes: Record<string, string>) => {
    invalidate();
    setDirty(true);
    setValues(before => ({ ...before, ...changes }));
    setErrors(before => before.filter(e => issueKeys(e).length && !issueKeys(e).some(k => k in changes)));
  };
  const adopt = (s: Source) => {
    if (budget.fields.some(f => isPrior(f) && values[f.key]?.trim())
      && !window.confirm('带入此原件将替换当前上年出处和上年金额。确定替换？')) return;
    const updates = Object.fromEntries(Object.entries(s.amounts).map(([k, v]) => ['prev_' + k, String(v)]));
    edit({ ...updates, prior_source: s.year + '年预算 ' + s.file_name + ' SHA256=' + s.file_hash });
  };
  const execute = async (label: string, task: () => Promise<void>) => {
    if (busy) return;
    setBusy(label);
    try { await task(); }
    catch (error: any) {
      const raw = error?.response?.data;
      const data = raw instanceof Blob ? await raw.text().then(JSON.parse).catch(() => null) : raw;
      if (label === '正式导出') invalidate();
      setMessage('');
      const printing = data?.code === 'PDF_PREFLIGHT_FAILED' ? printIssues(data.details) : [];
      showIssues(data?.issues?.length ? data.issues : printing.length ? printing : [{
        message: data?.message || label + '失败，请核对当前版本后重试。', evidence: data?.details
      }]);
    } finally { setBusy(''); }
  };
  const save = async (previewAfter: boolean) => {
    invalidate();
    setErrors([]);
    let current = revision;
    if (dirty) {
      const invalidNumbers = numberErrors(budget.fields, values);
      if (invalidNumbers.length) { showIssues(invalidNumbers); return; }
      const inputs = packManualInputs(budget.fields, values);
      const manual = await apiClient.updateManualInputs(draft.id, { inputs, if_match_updated_at: current });
      setRevision(current = manual.draft.updated_at);
      const items = budget.line_items.map(i => ({ item_key: i.item_key, reason_text: values[i.item_key]?.trim() || '' }));
      const reasons = await apiClient.updateLineItems(draft.id, { items, if_match_updated_at: current });
      setRevision(current = reasons.draft.updated_at);
      setDirty(false);
    }
    if (!previewAfter) { setMessage('草稿已保存，尚未生成正式文件。'); return; }
    const checked = await apiClient.validateDraft(draft.id, { if_match_updated_at: current });
    setRevision(current = checked.draft.updated_at);
    if (checked.fatal_count) { showIssues(checked.issues); return; }
    const submitted = await apiClient.submitDraft(draft.id, { if_match_updated_at: current });
    setRevision(current = submitted.draft.updated_at);
    const batch = await apiClient.generateReportPreview(draft.id, { if_match_updated_at: current });
    const file = await apiClient.getDraftPreviewPdfBlob(draft.id, batch.preview_id);
    if (!await checkPreview(batch, draft.file_hash, file)) {
      showIssues([{ message: '预览文件与本次校验记录不一致，已停止导出。请重新生成预览。' }]);
      return;
    }
    setTarget('budget-preview');
    setPreview({ ...batch, url: URL.createObjectURL(file) });
  };
  const freeze = async () => {
    if (!preview || !confirmed || dirty) return;
    const result = await apiClient.generateReport(draft.id, {
      preview_id: preview.preview_id, confirm: true, if_match_updated_at: revision
    });
    setRevision(result.draft.updated_at);
    if (!matchesFrozenReceipt(preview, result)) {
      invalidate();
      showIssues([{ message: '正式版回执与所确认的预览不一致。请重新打开草稿核实版本，勿重复导出。' }]);
      return;
    }
    setVersions(before => [{ ...result.receipt.latest_report_version, id: result.report_version_id,
      pdf_sha256: preview.pdf_sha256, excel_sha256: preview.excel_sha256 }, ...before]);
    invalidate();
    setErrors([]);
    setTarget('budget-versions');
    setMessage('正式版本已保存，可分别下载该版本的 PDF 和 Excel。再次修改会另存新版本。');
  };
  const field = (f: Field) => {
    const problem = errors.find(e => issueKeys(e).includes(f.key));
    const required = isRequired(f, values, budget.facts);
    const isNumeric = f.type !== 'text';
    const origin = initial.manual_inputs.find(i => i.key === f.key)?.evidence?.source === 'upload_excel';
    const parent = f.required_when_positive;
    const change = f.required_when_changed;
    const reason = change && values['prev_' + change]?.trim() && Number.isFinite(Number(values['prev_' + change]))
      && Number.isFinite(budget.facts[change])
      ? '上年 ' + amount(Number(values['prev_' + change])) + ' 元，本年 ' + amount(budget.facts[change]) + ' 元'
      : '';
    const hint = required ? (values[f.key]?.trim() ? '必填' : '待填')
      : parent ? (values[parent]?.trim() && Number(values[parent]) === 0 ? '合计为零，可留空' : '合计大于零时必填')
      : change && !reason ? '待核对上年数' : '选填';
    const common = {
      className: input + (problem ? ' border-red-600 bg-red-50' : ''),
      id: f.key, value: values[f.key] ?? '', 'aria-invalid': !!problem, 'aria-required': required,
      'aria-describedby': problem ? 'error-' + f.key : undefined,
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => edit({ [f.key]: e.target.value })
    };
    return <div key={f.key} className={'min-w-0 text-sm ' + (f.key.endsWith('_source') ? 'col-span-full' : '')}>
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <label htmlFor={f.key} className="font-medium text-slate-800">{f.label}</label>
        <span className={pending.includes(f.key) ? 'text-xs font-medium text-amber-800' : 'text-xs text-slate-500'}>{hint}</span>
      </div>
      {reason && <p className="mt-1 text-xs text-slate-600">{reason}</p>}
      {origin && <p className="mt-1 text-xs text-slate-500">初始来源：本年 Excel，请核对现有文字。</p>}
      {isNumeric
        ? <input {...common} inputMode={f.type === 'count' ? 'numeric' : 'decimal'}
            placeholder={f.placeholder || (f.type === 'money' ? '元，最多两位小数' : '非负整数')} />
        : <textarea {...common} placeholder={f.placeholder}
            rows={['main_functions', 'organizational_structure', 'glossary'].includes(f.key) ? 5 : 2} />}
      {f.source_prefix && <button className="mt-1 text-sm text-teal-800 underline" disabled={!!values[f.key]?.trim()}
        onClick={() => { edit({ [f.key]: f.source_prefix! }); focusKey(f.key); }}>填入上年、口径和主体，再补文件名及表号或页码</button>}
      {problem && <p id={'error-' + f.key} className="mt-1 text-sm text-red-800">{problem.message}</p>}
    </div>;
  };

  const blockers = draft.source_identity.warnings;
  return (
    <div className="space-y-5 text-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-teal-800 text-sm">{draft.year} 年 · {draft.caliber === 'department' ? '部门汇总预算' : '单位预算'}</p>
          <h2 className="text-xl font-semibold mt-1">{draft.unit_name}</h2>
          <p className="text-slate-500 text-sm mt-1 break-all">{draft.file_name} · 原件 {draft.file_hash.slice(0, 12)}</p>
        </div>
        <button className={secondary} disabled={!!busy} onClick={() => {
          if (!dirty || window.confirm('仍有未保存的补录，确定离开？')) onBack();
        }}>返回任务列表</button>
      </div>
      <div className="flex flex-wrap items-center gap-3 rounded-xl bg-slate-100 p-3 text-sm">
        <strong>必填待补 {pending.length} 项</strong>
        {pending.length > 0 && <button className="text-teal-800 underline" disabled={!!busy || !!blockers.length}
          onClick={() => focusKey(pending[0])}>去第一处空白</button>}
        <button className="text-teal-800 underline" onClick={() => focusKey('budget-export')}>前往保存与校验</button>
        {errors.length > 0 && <button className="text-red-800 underline"
          onClick={() => focusKey('budget-issues')}>查看 {errors.length} 条提示</button>}
        <span className="ml-auto text-slate-600">{dirty ? '尚未保存' : '正式版须经过校验和预览确认'}</span>
      </div>
      {!canRenderYear && <div role="alert" className="rounded-xl bg-amber-50 p-4 text-amber-900">
        {draft.year} 年暂无已核对的普陀区预算公开模板。可保留草稿和上年原件依据，不能套用其他年度导出。
      </div>}
      {blockers.length > 0 && <div role="alert" className="rounded-xl bg-red-50 text-red-800 p-4">
        <strong>原表矛盾，不能导出。修正原件后重新上传，不会覆盖本草稿。</strong>
        {blockers.map((e, i) => <p key={i}>{e.message}</p>)}
      </div>}
      <section className={panel}>
        <div className="flex items-center justify-between gap-3">
          <h3 className="font-semibold">01  核对本年预算 · 金额单位：元</h3>
          <button className={secondary} onClick={() => setTablesOpen(v => !v)}>{tablesOpen ? '收起' : '查看'}九张源表</button>
        </div>
        <p className="text-sm text-slate-600">以下金额来自本年 Excel，统一折算为元，不在此改写。表内金额有误时请修正原件后重新导入。</p>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-sm">{Object.entries(budget.labels).map(([key, label]) =>
          <div tabIndex={-1} id={key} className="bg-slate-50 rounded-lg p-3 focus:ring-2 focus:ring-amber-500" key={key}><p className="text-slate-500">{label}</p>
            <p className="mt-1 tabular-nums font-semibold">{Number.isFinite(budget.facts[key]) ? amount(budget.facts[key]) : '未核实'}</p></div>)}
        </div>
        <div hidden={!tablesOpen}><BudgetTablesViewer draftId={draft.id} onStatusChange={onTables} /></div>
        {!tablesReady && <p className="text-amber-800 text-sm">九表尚未加载完整，请展开核对。加载失败时请重新打开草稿。</p>}
      </section>
      <fieldset disabled={!!busy || blockers.length > 0} className="space-y-5">
        <section className={panel}>
          <h3 className="font-semibold">02  核对上年预算</h3>
          <p className="text-sm text-slate-600">仅使用 {draft.year - 1} 年同一主体、同一口径的预算。可带入已核验的 Excel；手填时须注明文件和具体位置，不能用执行数。金额按元填，无安排填 0，空白不按零计算。</p>
          {!budget.previous_sources.length && <p className="text-sm text-amber-800">未找到匹配的上年预算原件，请手工核实出处和金额。</p>}
          {budget.previous_sources.map(s => <button key={s.id} className={secondary} onClick={() => adopt(s)}>
            带入 {s.file_name} · {s.file_hash.slice(0, 12)}
          </button>)}
          {budget.fields.filter(f => f.key === 'prior_source').map(field)}
          <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">{budget.fields.filter(f => isPrior(f) && f.key !== 'prior_source').map(field)}</div>
        </section>
        <section className={panel}>
          <h3 className="font-semibold">03  补录本年公开说明</h3>
          <p className="rounded-lg bg-teal-50 p-3 text-sm text-teal-900">原表无法确定的内容请查证后补录。金额以元填写，数量用整数；尚未核实请留空，核实确无安排再填 0。补录依据只留档，不进入公开报告。</p>
          {groups.map(([name, title, help]) => {
            const fields = budget.fields.filter(f => !isPrior(f) && (f.group || 'basic') === name);
            if (!fields.length) return null;
            const missing = fields.filter(f => pending.includes(f.key));
            return <section key={name} className="border-t border-slate-200 pt-5 space-y-3">
              <div className="flex items-baseline justify-between gap-2">
                <h4 className="font-medium text-teal-900">{title}</h4>
                {missing.length > 0 && <button className="shrink-0 text-sm text-teal-800 underline"
                  onClick={() => focusKey(missing[0].key)}>待填 {missing.length} 项</button>}
              </div>
              <p className="text-sm text-slate-600">{help}</p>
              <div className="grid md:grid-cols-2 gap-4">{fields.map(field)}</div>
            </section>;
          })}
          {draft.caliber === 'department' && budget.facts.budget_expenditure_project === 0
            && <p className="text-sm text-slate-600">原表项目支出为 0，部门报告保留项目章节并说明未安排项目支出。</p>}
        </section>
        <section className={panel}>
          <h3 className="font-semibold">04  财政拨款支出用途 · 共 {budget.line_items.length} 项</h3>
          <p className="text-sm text-slate-600">{budget.line_items.length
            ? '科目和金额已从原表带入。逐项补充实际用途，勿重复科目、金额或“主要用于”。'
            : '本年度没有需补录用途的非零财政拨款支出科目。'}</p>
          {budget.line_items.map(i => field({ key: i.item_key, label: i.item_label + ' · ' +
            (Math.abs(i.amount_current_wanyuan) < 0.005 ? amount(i.amount_current_wanyuan * 10000) + ' 元'
              : amount(i.amount_current_wanyuan) + ' 万元'), type: 'text', placeholder: '填写实际用途' }))}
        </section>
      </fieldset>
      <section className={panel}>
        <h3 tabIndex={-1} id="budget-export" className="font-semibold">05  校验与正式导出</h3>
        <div className="flex flex-wrap gap-3 items-center">
          <button className={secondary} disabled={!dirty || !!busy || !!blockers.length} onClick={() => void execute('保存', () => save(false))}>保存草稿</button>
          <button className={primary} disabled={!canRenderYear || !tablesReady || !!busy || !!blockers.length} onClick={() => void execute('校验与预览', () => save(true))}>保存、校验并提交预览</button>
          <span role="status" className="text-sm text-teal-800">{busy ? busy + '中…' : message || (dirty ? '尚未保存' : '')}</span>
        </div>
        {errors.length > 0 && <ul tabIndex={-1} id="budget-issues" className="text-sm rounded-lg bg-amber-50 text-amber-900 p-4 space-y-2" role="alert">
          {errors.map((e, i) => {
            const keys = issueKeys(e).filter(k => labelFor(k));
            return <li key={i} className="space-y-1">
              <p>{i + 1}. {e.message}</p>
              {keys.length > 0 && <div className="flex flex-wrap gap-x-4 gap-y-1">
                {keys.map(k => <button key={k} className="text-left underline" onClick={() => focusKey(k)}>
                  {editable.has(k) ? '填写：' : '核对原表：'}{labelFor(k)}
                </button>)}
              </div>}
            </li>;
          })}
        </ul>}
        {preview && <div className="space-y-3">
          <p id="budget-preview" tabIndex={-1} className="text-sm font-medium text-teal-900">
            校验通过，请核对预览 · {draft.year} 年{draft.caliber === 'department' ? '部门' : '单位'}预算 · {draft.unit_name}
          </p>
          <p className="break-all text-sm text-slate-600">共 {preview.preflight.page_count} 页 · 批次 {preview.preview_id.slice(0, 8)} · PDF {preview.pdf_sha256.slice(0, 12)} · Excel {preview.excel_sha256.slice(0, 12)}</p>
          <p className="text-sm text-amber-800">确认后保存此批次原文件，不重新生成；修改任一项需重新校验和预览。</p>
          <a href={preview.url} target="_blank" rel="noreferrer" className="text-sm text-teal-800 underline">在新窗口核对同一份 PDF 预览</a>
          <iframe title="待确认预算预览" src={preview.url} className="w-full h-[70vh] rounded border" />
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={confirmed} disabled={!!busy} onChange={e => setConfirmed(e.target.checked)} />
            我已核对主体、年度、九表及补录，确认将此批次存为正式版本
          </label>
          <button className={primary} disabled={!confirmed || !!busy || dirty} onClick={() => void execute('正式导出', freeze)}>确认生成正式 PDF 和 Excel</button>
        </div>}
      </section>
      {versions.length > 0 && <section className={panel}>
        <h3 tabIndex={-1} id="budget-versions" className="font-semibold">正式版本 · 原件 {draft.file_hash.slice(0, 12)}</h3>
        {versions.map(v => <div key={v.id} className="flex flex-wrap items-center justify-between gap-3 rounded bg-slate-50 p-3">
          <div><p className="font-semibold">版本 {v.version_no} · {new Date(v.generated_at).toLocaleString('zh-CN')}</p>
            <p className="text-xs text-slate-500">PDF {v.pdf_sha256.slice(0, 12)} · Excel {v.excel_sha256.slice(0, 12)}</p>
          </div>
          <div className="flex gap-3">
            <button className={secondary} disabled={!!busy} onClick={() => void execute('下载 PDF', () => apiClient.downloadPdf(v.id))}>下载正式 PDF</button>
            <button className={secondary} disabled={!!busy} onClick={() => void execute('下载 Excel', () => apiClient.downloadExcel(v.id))}>下载正式 Excel</button>
          </div>
        </div>)}
      </section>}
    </div>
  );
}
