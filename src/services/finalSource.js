'use strict';

// Read only the designated final-account sheets. Never import the personnel,
// contact, free-text comments, hidden dictionaries or project lists into a draft.
const { AppError } = require('../errors');
const deps = { paths: [require.resolve('exceljs')] };
const JSZip = require(require.resolve('jszip', deps));
const { SaxesParser } = require(require.resolve('saxes', deps));

function fail(code, message, ref = '') {
  throw new AppError({ statusCode: 422, code: 'FINAL_' + code, message, details: { ref } });
}

const titles = {
  FMDM: '封面代码', Z01: '收入支出决算总表', Z01_1: '财政拨款收入支出决算总表',
  Z03: '收入决算表', Z04: '支出决算表', Z07: '一般公共预算财政拨款收入支出决算表',
  Z08_1: '一般公共预算财政拨款基本支出决算明细表',
  Z09: '政府性基金预算财政拨款收入支出决算表',
  Z11: '国有资本经营预算财政拨款收入支出决算表',
  F03: '机构运行信息表', CS02: '主要指标变动情况表'
};
const normalize = value => String(value ?? '').replace(/[\s\u3000]/g, '').replace(/\(/g, '（').replace(/\)/g, '）');

// Limit both declared and inflated bytes before parsing. Some genuine exports
// use data descriptors: the zero lengths in local headers are NOT corruption.
async function openBook(bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 20 * 1024 ** 2 ||
      bytes.readUInt16LE(0) !== 0x4b50) fail('FORMAT', '请上传原始决算 XLSX 工作簿。');
  const zip = await JSZip.loadAsync(bytes);
  const files = Object.values(zip.files).filter(f => !f.dir);
  if (files.length > 500 || files.reduce((s, f) => s + f._data.uncompressedSize, 0) > 64 * 1024 ** 2)
    fail('SIZE', '工作簿解压后过大，请按单个报表主体分别上传。');
  // CRC verification applies to all members, not only sheets in the publication.
  await JSZip.loadAsync(bytes, { checkCRC32: true });
  const xml = async (name, start, text, end) => {
    const p = new SaxesParser();
    const local = s => s.split(':').pop();
    p.on('doctype', () => fail('FORMAT', '决算工作簿格式不受支持。'));
    p.on('opentag', t => start(local(t.name), t.attributes));
    if (text) p.on('text', text);
    if (end) p.on('closetag', t => end(local(t.name)));
    const part = zip.file(name);
    if (!part) fail('FORMAT', '决算工作簿缺少必要组件。');
    p.write(await part.async('string')).close();
  };
  const shared = [];
  if (zip.file('xl/sharedStrings.xml')) {
    let current, inT = false;
    await xml('xl/sharedStrings.xml', name => {
      if (name === 'si') current = '';
      if (name === 't') inT = true;
    }, s => { if (inT) current += s; }, name => {
      if (name === 'si') shared.push(current);
      if (name === 't') inT = false;
    });
  }
  const paths = new Map(), selected = new Map();
  await xml('xl/_rels/workbook.xml.rels', (name, a) => {
    if (name === 'Relationship' && /\/worksheet$/.test(a.Type) && !a.TargetMode)
      paths.set(a.Id, a.Target.startsWith('/') ? a.Target.slice(1) : 'xl/' + a.Target);
  });
  await xml('xl/workbook.xml', (name, a) => {
    if (name !== 'sheet') return;
    const named = normalize(a.name);
    const code = named.match(/^[A-Z]+\d*(?:_\d+)?/)?.[0];
    if (!Object.hasOwn(titles, code)) {
      if (Object.values(titles).includes(named.replace(/^[A-Z0-9_]+/, '')))
        fail('SHEET', '决算表号与表名不一致。', a.name);
      return;
    }
    if (selected.has(code) || named !== code + titles[code] || a.state && a.state !== 'visible')
      fail('SHEET', '决算表名、可见性或重复表号异常。', code);
    selected.set(code, paths.get(a['r:id']));
  });
  const sheets = {};
  for (const code of Object.keys(titles)) {
    if (!selected.has(code) && ['Z09','Z11'].includes(code)) continue;
    const path = selected.get(code);
    if (!path || !/^xl\/worksheets\/[^/]+\.xml$/.test(path)) fail('SHEET', '缺少决算表：' + titles[code], code);
    const values = new Map();
    let ref, type, token, data, formula, last = 0;
    await xml(path, (name, a) => {
      if (name === 'c') {
        ref = a.r; type = a.t || 'n'; data = ''; formula = false;
        if (!/^[A-Z]{1,3}[1-9]\d{0,3}$/.test(ref) || values.has(ref))
          fail('CELL', '单元格坐标超出范围或重复。', code + '!' + ref);
      }
      if (name === 'v' || name === 't') token = name;
      if (name === 'f') formula = true;
    }, s => { if (ref && token) data += s; }, name => {
      if (name === token) token = null;
      if (name !== 'c') return;
      if (type === 's') {
        if (!/^\d+$/.test(data) || shared[+data] == null) fail('CELL', '无效的共享字符串。', code + '!' + ref);
        data = shared[+data];
      }
      if (data !== '' || formula) {
        last = Math.max(last, Number(ref.match(/\d+/)[0]));
        values.set(ref, {data, invalid: formula || !['inlineStr','s','str','n'].includes(type)});
      }
      ref = null;
    });
    sheets[code] = { last, values };
  }
  return sheets;
}

async function readBook(bytes) {
  try {
    return await openBook(bytes);
  } catch (e) {
    if (e instanceof AppError) throw e;
    fail('FORMAT', '无法读取决算工作簿，文件不完整、校验失败或并非原始 XLSX。');
  }
}

function cell(sheets, ref) {
  const [code, addr] = ref.split('!');
  const c = sheets[code]?.values.get(addr);
  if (c?.invalid) fail('CELL', '取数位置为公式或错误值，请使用原始导出文件。', ref);
  return c?.data.trim() ?? '';
}

// Convert the ORIGINAL XML decimal (including scientific notation) directly to
// integer fen. Never round a JS Number or balance on published rounded strings.
function fen(raw, unit, ref = '') {
  if (raw === '' || /^(?:—|一|–|-)$/.test(raw)) return null;
  const m = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d{1,2}))?$/.exec(raw);
  if (!m || raw.length > 40) fail('NUMBER', '金额格式不正确。', ref);
  const tail = m[3] || '';
  const exp = (unit === '元' ? 2 : 6) + Number(m[4] || 0) - tail.length;
  const integer = BigInt(m[2] + tail) * (m[1] === '-' ? -1n : 1n);
  const power = 10n ** BigInt(Math.abs(exp));
  if (exp < 0 && integer % power !== 0n) fail('PRECISION', '源金额精度超过人民币分。', ref);
  return exp < 0 ? integer / power : integer * power;
}

function wan(cents) {
  if (cents == null) return null;
  const v = ((cents < 0n ? -cents : cents) + 5000n) / 10000n;
  return (cents < 0n && v ? '-' : '') + (v / 100n) + '.' + String(v % 100n).padStart(2, '0');
}

// The manifest is an operator transcription, not the PDF bytes. Require one
// identifiable report year in its title; issue/upload dates and page numbers
// are never alternate candidates. No fallback to the workbook's filename.
function evidenceTitleMatches({source, unitName, scope, year}) {
  if (typeof source !== 'string' || typeof unitName !== 'string' || !unitName || !Number.isInteger(year)) return false;
  const title = normalize(source.normalize('NFKC'));
  const name = normalize(unitName.normalize('NFKC'));
  const role = scope === 'department' ? '部门' : '单位';
  const titles = [];
  for (const m of title.matchAll(/(?:部门|单位)?决算/g)) {
    if (m[0] !== '决算' && m[0] !== role + '决算') return false;
    const left = title.slice(0,m.index);
    const after = left.match(/(20\d{2})年度?$/);
    const before = left.endsWith(name) ? left.slice(0,-name.length).match(/(20\d{2})年度?$/) : null;
    const explicit = after || before;
    if (!explicit) continue;
    const prefix = left.slice(0,-(name.length + explicit[0].length));
    const expected = before ? explicit[0]+name : name+explicit[0];
    if (!left.endsWith(expected) || (prefix && !/[《【（\[|:：/;,，；、。]$/.test(prefix))) return false;
    titles.push(Number(explicit[1]));
  }
  return titles.length === 1 && titles[0] === year;
}

function identify(sheets, opts, sha256) {
  const meta = new Map(), refs = {};
  for (let r = 1; r <= sheets.FMDM.last; r++) {
    const name = normalize(cell(sheets, 'FMDM!A' + r));
    if (!['单位名称','父节点','代码','单位代码','报表小类','单位预算级次','报表年度','决算年度','金额单位'].includes(name)) continue;
    if (meta.has(name)) fail('IDENTITY', '封面身份字段重复。', 'FMDM!A' + r);
    const ref = 'FMDM!B' + r;
    meta.set(name, cell(sheets, ref)); refs[name] = ref;
  }
  const get = key => meta.get(key) || '';
  const rawName = get('单位名称'), organizationCode = get('代码');
  const [parentCode, parent] = get('父节点').split('|');
  const kind = get('报表小类'), tier = get('单位预算级次');
  if (!rawName || !parent || !/^\d+$/.test(organizationCode) || !/^\d+$/.test(get('单位代码')) ||
      !organizationCode.endsWith(get('单位代码'))) fail('IDENTITY', '封面主体、单位代码或父节点不完整。', 'FMDM');
  const strip = value => normalize(value).replace(/（本级）$|（本部）$/, '');
  let scope;
  if (/^7\|叠加汇总表$/.test(kind) && /^1\|一级预算单位$/.test(tier) && /部门决算汇总/.test(parent)) {
    scope = 'department';
  } else if (/^0\|单户表$/.test(kind) && /^\d+$/.test(parentCode) && organizationCode.startsWith(parentCode) && organizationCode !== parentCode) {
    if (/^1\|一级预算单位$/.test(tier) && strip(parent) === strip(rawName)) scope = 'headquarters';
    else if (/^[2-9]\|/.test(tier) && strip(rawName) !== strip(parent)) scope = 'unit';
  }
  if (!scope) fail('IDENTITY', '无法确定是部门汇总、单位还是本级，不能混用口径。', 'FMDM');
  const caliber = scope === 'department' ? 'department' : 'unit';
  const departmentName = caliber === 'department' ? rawName : parent;
  const unitName = scope === 'headquarters' && !/（本级）$|（本部）$/.test(normalize(rawName)) ? rawName + '（本级）' : rawName;
  if ((opts.caliber && opts.caliber !== caliber) || (opts.scope && opts.scope !== scope) ||
      (opts.unitName && normalize(opts.unitName) !== normalize(unitName) && normalize(opts.unitName) !== normalize(rawName)) ||
      (opts.departmentName && normalize(opts.departmentName) !== normalize(departmentName)))
    fail('IDENTITY', '上传内容与所选部门、单位或口径不一致。', 'FMDM');
  const years = [get('报表年度'),get('决算年度'),...Array.from(parent.matchAll(/(20\d{2})年度/g), m => m[1])].filter(Boolean)
    .map(y => Number(y.replace(/年度?$/, '')));
  if (new Set(years).size > 1 || years.some(y => !Number.isInteger(y) || y < 2000 || y > 2099))
    fail('YEAR', '报表年度缺失或互相矛盾。', 'FMDM');
  let year = years[0] || null;
  const statedUnit = normalize(cell(sheets,'CS02!A4')).match(/单位[：:](万元|元)/)?.[1];
  const unitOnCover = get('金额单位');
  if (unitOnCover && !['元','万元'].includes(unitOnCover)) fail('UNIT', '封面金额单位不受支持。', 'FMDM');
  // The CS02 text "单位：元" can survive conversion to 万元. Do not use
  // scale, file names, modification times or a user checkbox to guess a year.
  let amountUnit = unitOnCover || (year && scope === 'department' ? statedUnit : null);
  const evidence = Array.isArray(opts.evidence) ? opts.evidence : opts.evidence ? [opts.evidence] : [];
  let verified = null;
  if (evidence.length) {
    if (evidence.length !== 1) fail('EVIDENCE', '年度佐证存在多份候选，请先核对。');
    const e = evidence[0];
    const known = {income:'Z01!E30',expense:'Z01!O30',generalExpense:'Z07!K6',generalBasic:'Z07!L6',
      generalProject:'Z07!O6',personnel:'Z07!M6',operations:'Z07!N6',fundExpense:'Z01_1!R31'};
    if (!e || typeof e.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(e.sha256) ||
        e.sha256 === sha256 || !Number.isInteger(e.year) || e.year < 2000 || e.year > 2099 ||
        (year && e.year !== year) || e.scope !== scope || normalize(e.unitName) !== normalize(unitName) ||
        !e.fields || new Set(Object.values(e.fields).filter(v => typeof v === 'string' && /^\d+\.\d{2}$/.test(v) && Number(v) > 0)).size < 3)
      fail('EVIDENCE', '同期佐证的主体、年份或独立指标不充分。');
    if (!evidenceTitleMatches(e))
      fail('EVIDENCE','受信佐证标题须包含与登记一致的主体及唯一决算年度，不能以发布日期代替。');
    const matches = ['万元','元'].filter(u => Object.entries(e.fields).every(([k,v]) => {
      if (!Object.hasOwn(known,k) || typeof v !== 'string') return false;
      try { return wan(fen(cell(sheets,known[k]),u,known[k])) === v; } catch { return false; }
    }));
    if (matches.length !== 1 || unitOnCover && unitOnCover !== matches[0])
      fail('EVIDENCE', '独立佐证的多个指标无法按同一金额单位与原件核对。');
    amountUnit = matches[0]; year = e.year;
    verified = {source:e.source,sha256:e.sha256,fields:Object.keys(e.fields),year,amountUnit,
      basis:'operator-register',pdfBytesVerified:false};
  }
  if (opts.year && year && Number(opts.year) !== year) fail('YEAR','上传内容与所选年度不一致。');
  if (opts.amountUnit && amountUnit && opts.amountUnit !== amountUnit) fail('UNIT','上传内容与所选金额单位不一致。');
  const confirmations = [];
  if (!year) confirmations.push('year');
  if (!amountUnit) confirmations.push('amountUnit');
  return {sha256,organizationCode,unitName,departmentName,scope,caliber,year,amountUnit,confirmations,
    source:{rawName,refs,kind,tier,explicitYear:years[0] || null,statedUnit:statedUnit || null,verified}};
}
module.exports = {readBook,identify,cell,normalize,fen,wan,fail,evidenceTitleMatches};
