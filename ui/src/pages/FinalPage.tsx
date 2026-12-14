import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, ChevronRight, FileCheck2, FileSpreadsheet, Download, Search } from 'lucide-react';
import { finalApi as api } from '../services/finalApi';

type Subject = { unitName: string; departmentName: string; caliber: 'unit' | 'department' };
type Target = { department_id: string; department_name: string; unit_id: string | null; unit_name: string | null };
type Draft = { id: string; subject: Subject; file_name: string; source_sha: string; revision: number; edited_at: string; version_id?: string };
type Grant = { user_id: string; department_id: string; department_name: string; email: string; display_name: string; granted: boolean };
type Home = { options: Target[]; drafts: Draft[]; can_grant: boolean };
type Field = { key: string; group: string; label: string; type: 'amount' | 'integer' | 'percent' | 'text'; required: boolean; maxLength?: number; confirmation?: string };
type Issue = { level: 'error' | 'warning'; code: string; field?: string; message: string; ref?: string };
type Table = { code: string; title: string; note?: string; headers: string[]; rows: string[][]; refs?: (string | null)[][] };
type Version = { id: string; revision: number; year: string; pdf_sha: string; confirmed_at: string };
type Detail = Draft & {
  year: number | null; scope: 'department' | 'unit' | 'headquarters'; amountUnit: string;
  evidence: { source: string; sha256: string }[]; snapshot: string;
  supplements: Record<string, string>; pending: boolean; ready: boolean; issues: Issue[];
  tables: Table[]; fields: Field[]; versions: Version[];
};
type Preview = { id: string; pdf_sha: string; ready: boolean; url: string };
type Task = (label: string, run: () => Promise<void>) => void;
const role = (s: Subject) => s.caliber === 'department' ? '部门汇总' : '单位';
const endpoint = (id: string) => '/drafts/' + id;
const stamp = (d: Detail) => ({ revision: d.revision, snapshot: d.snapshot });
const card = 'rounded-2xl bg-white p-5 sm:p-6 border border-slate-200 shadow-sm space-y-4';
const primary = 'inline-flex gap-2 items-center justify-center px-4 py-2.5 bg-teal-800 text-white hover:bg-teal-900 rounded-lg text-sm font-medium disabled:opacity-40';
const secondary = 'inline-flex gap-2 items-center justify-center px-4 py-2.5 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 text-sm disabled:opacity-40';
const control = 'w-full text-sm bg-white px-3 py-2.5 border rounded-lg border-slate-300 focus:ring-2 focus:ring-teal-600';
const title = 'text-base font-semibold text-slate-900';
const date = (s: string) => new Date(s).toLocaleString('zh-CN', { hour12: false });

function GrantPanel({ task }: { task: Task }) {
  const [people, setPeople] = useState<Grant[]>([]);
  const [q, setQuery] = useState('');
  const refresh = async () => setPeople(await api<Grant[]>('/grants'));
  const change = (g: Grant) => task('更新部门授权', async () => {
    if (!window.confirm((g.granted ? '撤销' : '授予') + g.email + ' 的「' + g.department_name + '」部门决算汇总填报权限？')) return;
    await api('/grants', 'PUT', { user_id: g.user_id, department_id: g.department_id, enabled: !g.granted });
    await refresh();
  });
  return <details className={card} onToggle={e => { if (e.currentTarget.open) task('查询授权', refresh); }}>
    <summary className={title + ' cursor-pointer'}>部门决算授权 · 管理员</summary>
    <p className="text-sm text-slate-600">仅能授权已绑定该部门且可创建决算的填报员，不授予下属单位或预算权限。账号换部门、权限或角色调整后需复核授权。</p>
    <input className={control} aria-label="查找填报员" placeholder="姓名、账号或部门" value={q} onChange={e => setQuery(e.target.value)} />
    <div className="max-h-72 overflow-auto divide-y divide-slate-100">
      {!people.length && <p>没有符合条件的填报员。</p>}
      {people.filter(g => [g.display_name,g.department_name,g.email].join(' ').includes(q.trim())).map(g =>
        <div key={g.user_id} className="flex gap-3 items-center justify-between py-2 text-sm">
          <div>{g.display_name} · {g.email}<div className="text-slate-500">{g.department_name}</div></div>
          <button className={secondary} onClick={() => change(g)}>{g.granted ? '撤销授权' : '授予部门决算'}</button>
        </div>)}
    </div>
  </details>;
}

function ImportPanel({ home, open, task }: { home: Home; open: (id: string) => Promise<void>; task: Task }) {
  const [department, setDepartment] = useState(!home.options.some(x => x.unit_id));
  const [q, setQuery] = useState('');
  const [chosen, setChosen] = useState('');
  const [file, setFile] = useState<File>();
  const matching = home.options.filter(x => !x.unit_id === department &&
    [x.department_name, x.unit_name].join(' ').includes(q.trim()));
  const selected = matching.find(x => (x.unit_id || x.department_id) === chosen);
  const submit = () => task('核对决算原件', async () => {
    if (!file || !selected) return;
    const form = new FormData();
    form.set('caliber', department ? 'department' : 'unit');
    form.set('department_id', selected.department_id);
    if (selected.unit_id) form.set('unit_id', selected.unit_id);
    form.set('file', file);
    const data = await api<{ id: string }>('/drafts', 'POST', form);
    await open(data.id);
  });
  return <div className="grid lg:grid-cols-5 gap-5">
    <section className="lg:col-span-2 space-y-5">
      <div className={card}>
        <FileSpreadsheet className="text-teal-700" size={30} />
        <h2 className="text-xl font-semibold">导入决算原表</h2>
        <p className="text-sm leading-6 text-slate-600">使用一体化系统导出的完整工作簿。年度和金额单位以原表或核实过的佐证为准，不按文件名推测。</p>
        <div className="grid grid-cols-2 gap-2">
          {[false, true].map(d => <button key={String(d)} className={department === d ? primary : secondary}
            aria-pressed={department === d} disabled={!home.options.some(x => !x.unit_id === d)}
            onClick={() => { setDepartment(d); setChosen(''); setQuery(''); }}>{d ? '部门汇总' : '单位（含本级）'}</button>)}
        </div>
        {home.options.length ? <>
          <label className="relative block"><Search className="absolute left-3 top-3 text-slate-500" size={16}/>
            <input aria-label="搜索填报主体" className={control + ' pl-9'} placeholder="按单位或部门名称筛选" value={q} onChange={e => { setQuery(e.target.value); setChosen(''); }} /></label>
          <select aria-label="填报主体" className={control} value={chosen} onChange={e => setChosen(e.target.value)}>
            <option value="">请选择{department ? '部门' : '单位'}（{matching.length}）</option>
            {matching.map(o => <option key={o.unit_id || o.department_id} value={o.unit_id || o.department_id}>
              {o.unit_name ? o.unit_name + ' · ' : ''}{o.department_name}</option>)}
          </select>
          <label className="block bg-slate-50 p-4 border border-dashed border-slate-300 rounded-xl text-sm">
            <span className="block font-medium mb-2">原始 Excel · 单个 .xlsx，最大 20 MB</span>
            <input type="file" accept=".xlsx" className="block max-w-full file:bg-white file:border file:border-slate-300 file:px-2 file:py-1 file:rounded file:mr-2" onChange={e => setFile(e.target.files?.[0])} />
          </label>
          <button className={primary + ' w-full'} disabled={!file || !selected} onClick={submit}>导入并核对<ChevronRight size={16}/></button>
        </> : <p className="text-amber-800">未获填报主体授权，请联系管理员。</p>}
      </div>
      {home.can_grant && <GrantPanel task={task} />}
    </section>
    <section className="lg:col-span-3">
      <div className={card}>
        <h2 className={title}>我的决算草稿与已确认文件</h2>
        {!home.drafts.length && <p className="text-sm text-slate-500">暂无决算草稿。相同原件再次导入时会打开已有记录，保留已保存的补录内容。</p>}
        <div className="divide-y divide-slate-100">
          {home.drafts.map(d => <button key={d.id} type="button" className="block w-full text-left py-4 px-2 hover:bg-teal-50 rounded-lg"
            onClick={() => task('打开决算', () => open(d.id))}>
            <span className="flex gap-3 items-center justify-between"><span className="text-sm font-semibold">{d.subject.unitName} · {role(d.subject)}</span>
              <span className="text-teal-700 text-xs shrink-0">{d.version_id ? '已确认' : '继续填报'} ›</span></span>
            <span className="block text-xs text-slate-600 break-all mt-2">{d.file_name}</span>
            <span className="block text-xs text-slate-500 mt-1">{date(d.edited_at)} · 修订 {d.revision} · {d.source_sha.slice(0, 12)}</span>
          </button>)}
        </div>
      </div>
    </section>
  </div>;
}

function TableViewer({ tables }: { tables: Table[] }) {
  const [index, setIndex] = useState(0);
  const current = tables[index];
  return <details className={card + ' min-w-0'}>
    <summary className={title + ' cursor-pointer'}>核对自动取数 · {tables.length} 张公开表</summary>
    <p className="text-sm text-slate-600">以下为原表转换后的公开数据，金额统一为万元。鼠标悬停可查看对应的原表位置。原件有误请更正后重新导入，补录不会改写原表。</p>
    <select className={control} aria-label="选择决算表" value={index} onChange={e => setIndex(Number(e.target.value))}>
      {tables.map((t, i) => <option key={t.code} value={i}>{i + 1} · {t.title}</option>)}
    </select>
    {current && <><div className="max-h-96 overflow-auto border border-slate-200 rounded-lg">
      <table className="min-w-full whitespace-nowrap text-sm text-right tabular-nums">
        <thead className="sticky top-0 bg-slate-100"><tr>{current.headers.map((v,i) => <th className="p-2" key={i}>{v}</th>)}</tr></thead>
        <tbody>{current.rows.map((row,i) => <tr key={i} className="border-t border-slate-100">{row.map((v,j) => <td key={j} className="p-2" title={String(current.refs?.[i]?.[j] ?? '')}>{v}</td>)}</tr>)}</tbody>
      </table></div>{current.note && <p className="text-sm">{current.note}</p>}</>}
  </details>;
}

function Editor({ detail, task, onDetail, onBack }: {
  detail: Detail; task: Task; onDetail: (d: Detail) => void; onBack: () => Promise<void>;
}) {
  const [changes, setChanges] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<Preview>();
  const [signed, setSigned] = useState(false);
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState('');
  const dirty = Object.keys(changes).length > 0;
  const path = endpoint(detail.id);
  const issues = detail.issues.filter(i => i.level !== 'warning');
  const issuesByKey = new Map(issues.map(i => [i.field, i]));
  const value = (k: string) => changes[k] ?? detail.supplements[k] ?? '';
  const groups = new Map<string, Field[]>();
  detail.fields.forEach(f => {
    if (query && !(f.group + f.label).includes(query.trim())) return;
    if (!groups.has(f.group)) groups.set(f.group, []);
    groups.get(f.group)!.push(f);
  });
  const confirmed = detail.versions.some(v => v.revision === detail.revision);
  const clear = () => { setSigned(false); setPreview(undefined); setNotice(''); };
  const edit = (k: string, v: string) => { clear(); setChanges(old => ({ ...old, [k]: v })); };
  useEffect(() => () => { if (preview?.url) URL.revokeObjectURL(preview.url); }, [preview]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const refresh = async (revision?: number) => {
    const updated = await api<Detail>(path);
    if (revision && updated.revision !== revision) throw new Error('其他页面已修改此草稿，请重新打开后核对。');
    onDetail(updated);
    setChanges({});
    return updated;
  };
  const save = async () => {
    clear();
    let revision = detail.revision;
    if (dirty) revision = (await api<{ revision: number }>(path, 'PATCH', { ...stamp(detail), changes })).revision;
    const updated = await refresh(revision);
    setNotice('已保存并核对 · 修订 ' + updated.revision);
    return updated;
  };
  const prepare = async () => {
    const live = await save();
    const result = await api<Preview>(path + '/preview', 'POST', stamp(live));
    const bytes = await api<Blob>(path + '/preview/' + result.id, 'GET', undefined, true);
    setPreview({ ...result, url: URL.createObjectURL(bytes) });
    requestAnimationFrame(() => document.getElementById('final-preview')?.scrollIntoView());
  };
  const download = async (v: Version) => {
    const bytes = await api<Blob>(path + '/versions/' + v.id, 'GET', undefined, true);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(bytes);
    a.download = detail.subject.unitName + (v.year || detail.year) + '年度' + role(detail.subject) + '决算-修订' + v.revision + '.pdf';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  };
  const confirm = async () => {
    if (!signed || !preview?.ready || dirty) return;
    const version = await api<Version>(path + '/confirm', 'POST', {
      ...stamp(detail), preview_id: preview.id, pdf_sha: preview.pdf_sha, confirm: true
    });
    clear();
    await refresh();
    setNotice('已确认。可随时重新下载下方留存的同一份 PDF。');
    await download(version);
  };
  const locate = (k: string) => {
    setQuery('');
    requestAnimationFrame(() => {
      const ele = document.getElementById('field-' + k);
      const details = ele?.closest('details');
      if (details) details.open = true;
      ele?.focus({ preventScroll: true });
      ele?.scrollIntoView({ block: 'center' });
    });
  };
  const goBack = () => {
    if (!dirty || window.confirm('本次补录尚未保存，确定放弃并返回吗？')) task('读取草稿', onBack);
  };
  const sourceIssues = detail.issues.filter(i => i.code !== 'FINAL_ROUNDING' &&
    (i.level === 'warning' || !detail.fields.some(f => f.key === i.field)));
  const rounding = detail.issues.filter(i => i.code === 'FINAL_ROUNDING');
  return <>
    <button className="inline-flex items-center gap-2 text-sm text-teal-800" onClick={goBack}><ArrowLeft size={16}/>我的决算</button>
    <section className={card}>
      <div className="flex items-center gap-3 flex-wrap">
        <span className="rounded bg-teal-50 px-3 py-1 text-sm font-semibold text-teal-800">{detail.year ?? '年度待核'} · {detail.scope === 'headquarters' ? '本级单位' : role(detail.subject)}</span>
        <h2 className="text-xl font-semibold break-words">{detail.subject.unitName}</h2>
      </div>
      <p className="text-sm text-slate-600 break-all">原件：{detail.file_name} · 原表单位：{detail.amountUnit || '待核'} · 修订 {detail.revision}</p>
      <details className="text-xs text-slate-500 break-all space-y-2"><summary className="cursor-pointer">查看原件指纹及年度佐证</summary>
        <div>Excel SHA-256：{detail.source_sha}</div>
        {detail.evidence.map(e => <div key={e.sha256}>{e.source} · SHA-256：{e.sha256}</div>)}
        {!detail.evidence.length && !detail.pending && <div>年度及金额单位来自原始工作簿。</div>}
      </details>
      {sourceIssues.map((i,j) => <p key={j} className={'text-sm ' + (i.level === 'warning' ? 'text-amber-800' : 'text-red-800')}>{i.message} {i.ref}</p>)}
      {rounding.length > 0 && <details className="text-sm text-amber-800"><summary className="cursor-pointer">原表有 {rounding.length} 处舍入尾差，已保留原值。查看明细</summary>
        {rounding.map((i,j) => <p className="mt-2" key={j}>{i.message} {i.ref}</p>)}
      </details>}
      {detail.pending && <button className={secondary} onClick={() => task('复核佐证', async () => { await refresh(); })}>重新核对佐证</button>}
    </section>
    {!detail.pending && <TableViewer tables={detail.tables} />}
    {detail.versions.length > 0 && <section className={card}>
      <h2 className={title}>已确认文件 · 保存后续修改不影响历史版本</h2>
      {detail.versions.map(v => <div className="flex gap-3 flex-wrap justify-between items-center" key={v.id}>
        <div className="min-w-0"><p className="text-sm">{v.year} 年 · 修订 {v.revision} · {date(v.confirmed_at)}</p>
          <p className="mt-1 text-xs text-slate-500 break-all">SHA-256：{v.pdf_sha}</p></div>
        <button className={secondary} onClick={() => task('下载 PDF', () => download(v))}><Download size={15}/>下载 PDF</button>
      </div>)}
    </section>}
    {!detail.pending && <>
      <div className="sticky top-0 z-10 bg-white rounded-xl border border-slate-200 shadow p-3 flex gap-3 flex-wrap items-center justify-between">
        <div className="text-sm">
          <p className={dirty || issues.length ? 'font-semibold text-amber-800' : 'font-semibold text-teal-800'}>
            {dirty ? '有未保存的补录，请保存并核对' : issues.length ? issues.length + ' 项待核对，不能正式导出' : confirmed ? '该修订已确认' : '自动核对通过，请预览后确认'}
          </p>
          {notice && <p role="status" className="text-xs text-slate-600">{notice}</p>}
        </div>
        <div className="flex gap-2">
          <button className={secondary} onClick={() => task('保存并核对', async () => { await save(); })}>保存并核对</button>
          <button className={primary} onClick={() => task('生成并检查 PDF', prepare)}>预览 PDF</button>
        </div>
      </div>
      <section id="final-preview" className="scroll-mt-24">
        {preview && <div className={card}>
          <div className="flex items-center justify-between gap-3"><h2 className={title}>{preview.ready ? '确认前预览' : '草稿预览 · 不可发布'}</h2>
            <a className="text-teal-800 text-sm underline" href={preview.url} target="_blank" rel="noopener noreferrer">新窗口查看</a></div>
          <iframe src={preview.url} className="w-full h-[65vh] bg-slate-100 rounded-lg" title="决算报告 PDF 预览" />
          {preview.ready && !confirmed && <div className="flex justify-between flex-wrap gap-3 items-center">
            <label className="text-sm"><input type="checkbox" checked={signed} onChange={e => setSigned(e.target.checked)}/> 已核对主体、年度、金额和说明，确认按此预览导出。</label>
            <button className={primary} disabled={!signed || dirty} onClick={() => task('确认并导出', confirm)}>确认并导出 PDF</button>
          </div>}
        </div>}
      </section>
      <section className={card}>
        <h2 className={title}>补录未能从原表取得的信息</h2>
        <p className="text-sm text-slate-600">金额单位为万元。空白不等于 0；确实为零请填 0。标 * 为当前必填项，差异原因等要求以保存后的重新核对为准。</p>
        {!dirty && issues.length > 0 && <details className="rounded-xl bg-amber-50 text-sm text-amber-900 p-3">
          <summary className="cursor-pointer">查看全部核对意见，点击可定位补录项</summary>
          <div className="mt-3 space-y-2 max-h-52 overflow-auto">{issues.map((i,j) => <button key={j} className="block text-left enabled:underline"
            disabled={!detail.fields.some(f => f.key === i.field)} onClick={() => i.field && locate(i.field)}>{i.message}</button>)}</div>
        </details>}
        <input aria-label="查找补录字段" className={control} value={query} placeholder="查找科目、金额或原因" onChange={e => setQuery(e.target.value)} />
        {[...groups].map(([name, fields], index) => {
          const count = fields.filter(f => f.required && !value(f.key).trim()).length;
          return <details key={name} className="group rounded-xl border border-slate-200 p-4" open={index === 0 || !!query}>
            <summary className="cursor-pointer text-sm font-semibold text-slate-800">{name}
              <span className="ml-2 text-xs text-slate-500">{fields.length} 项{count ? ' · 缺 ' + count + ' 项' : ''}</span>
            </summary>
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              {fields.map(f => {
                const issue = !dirty && issuesByKey.get(f.key);
                const input = { className: control + ' mt-2', id: 'field-' + f.key, 'data-field': f.key,
                  value: value(f.key), 'aria-invalid': Boolean(issue), onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => edit(f.key, e.target.value) };
                return <div key={f.key} className={f.type === 'text' ? 'md:col-span-2' : ''}>
                  <label className="text-sm" htmlFor={input.id}>{f.label}{f.required && <span className="text-red-700"> *</span>}</label>
                  {f.type === 'text' ? <textarea {...input} maxLength={f.maxLength || 5000} rows={f.confirmation ? 1 : 3} />
                    : <input {...input} inputMode={f.type === 'integer' ? 'numeric' : 'decimal'} placeholder={f.type === 'amount' ? '万元，最多两位小数' : f.type === 'integer' ? '非负整数' : '0 至 100'} />}
                  {issue && <p className="text-xs text-amber-800 mt-1">{issue.message}</p>}
                </div>;
              })}
            </div>
          </details>;
        })}
      </section>
    </>}
  </>;
}

export default function FinalPage() {
  const [home, setHome] = useState<Home>();
  const [detail, setDetail] = useState<Detail>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const running = React.useRef(false);
  const task: Task = async (label, fn) => {
    if (running.current) return;
    running.current = true;
    setBusy(label);
    setError('');
    try { await fn(); }
    catch (e) { setError(e instanceof Error ? e.message : '操作失败，请稍后重试。'); }
    finally { running.current = false; setBusy(''); }
  };
  const load = async () => { setHome(await api<Home>('/drafts')); setDetail(undefined); };
  const open = async (id: string) => { setDetail(await api<Detail>(endpoint(id))); window.scrollTo(0,0); };
  useEffect(() => { task('读取草稿', load); }, []);
  return <div className="min-h-screen bg-slate-50 text-slate-900">
    <header className="bg-white border-b border-slate-200">
      <div className="mx-auto max-w-6xl flex items-center justify-between gap-3 p-5">
        <h1 className="flex items-center gap-2 font-semibold text-lg"><FileCheck2 className="text-teal-700" />年度决算填报</h1>
        {!detail && <Link className="text-sm text-teal-800" to="/workbench">返回工作台</Link>}
      </div>
    </header>
    <main className="mx-auto max-w-6xl p-4 sm:p-6">
      {busy && <div role="status" className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 p-3 bg-slate-900 text-white rounded-xl shadow-lg text-sm">{busy}…</div>}
      {error && <div role="alert" className="fixed z-50 bottom-4 right-4 left-4 sm:left-auto sm:max-w-lg shadow-lg border rounded-xl p-4 bg-red-50 border-red-200 text-red-900 text-sm">
        {error} <button className="underline ml-3" onClick={() => setError('')}>关闭</button></div>}
      <fieldset className="space-y-5 min-w-0" disabled={!!busy}>
        {detail ? <Editor detail={detail} task={task} onDetail={setDetail} onBack={load} />
          : home ? <ImportPanel home={home} task={task} open={open} />
          : !busy && <button className={secondary} onClick={() => task('读取草稿', load)}>重试</button>}
      </fieldset>
    </main>
  </div>;
}
