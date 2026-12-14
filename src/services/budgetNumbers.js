const XLSX = require('xlsx');
const { AppError } = require('../errors');

const fail = (code, message, details) => { throw new AppError({ statusCode: 422, code, message, details }); };
const clean = value => String(value ?? '').normalize('NFKC').replace(/\s/g, '');
const sum = numbers => numbers.reduce((a, b) => a + b, 0);
const requireEqual = (a, b, where) => {
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a !== b) {
    fail('BUDGET_NOT_BALANCED', where + ' 不相符：' + (a / 100) + ' 元和 ' + (b / 100) + ' 元。请核对原表。');
  }
};
const asNumber = (value, where) => {
  if (value == null || String(value).trim() === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const text = String(value).normalize('NFKC').trim();
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text)) {
    fail('INVALID_AMOUNT', where + ' 金额不是有效数字，请勿使用横杠、错误值或未确认的文字替代。');
  }
  return Number(text.replace(/,/g, ''));
};

const toFen = (value, unit, where) => {
  if (!Number.isFinite(value) || !['元', '万元'].includes(unit)) {
    fail('INVALID_AMOUNT', where + ' 金额或单位未知。');
  }
  const exact = value * (unit === '万元' ? 1000000 : 100);
  const fen = Math.round(exact);
  if (!Number.isSafeInteger(fen) || Math.abs(exact - fen) > Math.max(1e-6, Math.abs(exact) * Number.EPSILON * 4)) {
    fail('INVALID_PRECISION', where + ' 无法按指定单位精确折算到分，请检查金额和单位。');
  }
  return fen;
};

// The input system writes zero (sometimes a stale nonzero) into formula caches.
// Only the arithmetic actually used by the source format is supported. Never
// execute Excel functions or follow external/cross-sheet references.
const references = (raw, at) => {
  const expr = raw.toUpperCase().replace(/^\s*=/, '').replace(/[\s$]/g, '');
  const match = /^SUM\(([^()]+)\)$/.exec(expr);
  const terms = match ? match[1].split(',') : expr.split('+');
  const refs = [];
  for (const term of terms) {
    if (/^[+-]?\d+(?:\.\d+)?$/.test(term)) {
      refs.push(Number(term));
      continue;
    }
    if (!/^[A-Z]{1,3}[1-9]\d{0,6}(:[A-Z]{1,3}[1-9]\d{0,6})?$/.test(term)
      || (!match && term.includes(':'))) fail('UNSUPPORTED_FORMULA', at + ' 公式不受支持，请在原系统重新导出。');
    const { s, e } = XLSX.utils.decode_range(term);
    if (e.r < s.r || e.c < s.c || e.c > 255 || e.r > 9999
      || refs.length + (e.c - s.c + 1) * (e.r - s.r + 1) > 10000) {
      fail('UNSUPPORTED_FORMULA', at + ' 公式范围超出预算公开表支持范围。');
    }
    for (let r = s.r; r <= e.r; ++r) {
      for (let c = s.c; c <= e.c; ++c) refs.push(XLSX.utils.encode_cell({ r, c }));
    }
  }
  return { refs, sumFunction: !!match };
};

const table = (sheet, meta, registry) => {
  const { name } = meta;
  const raw = new Map();
  const deps = new Map();
  const visiting = new Set();
  const evaluated = new Map();
  const addresses = Object.keys(sheet).filter(c => /^[A-Z]+\d+$/.test(c));
  const rows = [...new Set(addresses.map(a => Number(a.match(/\d+$/)[0])))].sort((a, b) => a - b);
  const text = a => clean(sheet[a]?.v);
  const loc = a => name.trim() + ' ' + a;
  const tag = (a, purpose) => {
    const evidence = { sheet_name: name, cell_address: a };
    fail('MISSING_VALUE', loc(a) + ' ' + purpose + ' 缺少有效金额，请补齐原始数据（确为零请明确填 0）。', { evidence });
  };
  const number = a => {
    if (evaluated.has(a)) return evaluated.get(a);
    const cell = sheet[a];
    if (!cell) return null;
    if (cell.t === 'e' || cell.t === 'b') fail('INVALID_AMOUNT', loc(a) + ' 不是有效金额。');
    const formula = cell.f;
    raw.set(a, formula ? '=' + formula + ' [缓存 ' + (cell.v ?? '空') + ']' : String(cell.v ?? ''));
    let value;
    if (formula) {
      if (visiting.has(a) || visiting.size > 80) fail('UNSUPPORTED_FORMULA', loc(a) + ' 公式循环或层次过深。');
      visiting.add(a);
      const { refs, sumFunction } = references(formula, loc(a));
      deps.set(a, refs.filter(ref => typeof ref === 'string'));
      const values = refs.map(ref => typeof ref === 'string' ? number(ref) : ref);
      const known = values.filter(v => v !== null);
      if (!sumFunction && known.length !== refs.length) tag(a, '公式引用');
      value = known.length ? sum(known) : null;
      visiting.delete(a);
    } else value = asNumber(cell.v, loc(a));
    evaluated.set(a, value);
    if (value === null) {
      if (formula) delete sheet[a]; // SUM over entirely empty lines is not evidence for zero.
    } else {
      delete cell.f;
      delete cell.w;
      cell.t = 'n';
      cell.v = value;
    }
    return value;
  };

  const fen = (a, purpose = '', unit = meta.unit) => {
    const value = number(a);
    if (value === null) tag(a, purpose);
    return toFen(value, unit, loc(a));
  };
  const row = (col, pattern) => {
    const hits = rows.filter(r => pattern.test(text(col + r)));
    if (hits.length !== 1) fail('MISSING_ANCHOR', name + ' 不能唯一定位 ' + col + ' 列的 ' + pattern.source + ' 行。');
    return hits[0];
  };
  const headers = (expected) => {
    for (const [a, pattern] of Object.entries(expected)) {
      if (!pattern.test(text(a))) fail('MISSING_ANCHOR', loc(a) + ' 表头与公开表列定义不符，请核对列顺序。');
    }
  };
  const proof = (addresses, unit = meta.unit) => {
    const out = new Set();
    const collect = a => {
      if (out.has(a) || number(a) == null) return;
      out.add(a);
      (deps.get(a) || []).forEach(collect);
    };
    addresses.forEach(collect);
    return [...out].map(a => {
      const id = name + '::' + a;
      if (!registry.has(id)) registry.set(id, {
        sheet_name: name, cell_address: a,
        anchor: meta.role + ' / ' + unit + ' → 元' + (deps.has(a) ? ' / 重算' : ''),
        raw_value: raw.get(a), normalized_value: String(fen(a, '', unit) / 100),
        value_type: deps.has(a) ? 'formula' : 'number', number_format: sheet[a]?.z || null
      });
      return registry.get(id);
    });
  };
  for (const a of addresses) if (sheet[a]?.f) number(a);
  return { sheet, meta, loc, rows, row, text, headers, fen, number, proof, isFormula: a => deps.has(a) };
};

module.exports = { table, asNumber, sum, requireEqual, clean, fail, toFen };
