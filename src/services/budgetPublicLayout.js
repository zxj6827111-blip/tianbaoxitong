// Putuo district templates. Reviewed editions: 2024/25 district publications
// (both kinds of issuer) and both 2026 district Excel exemplars. In 2023 even
// the unit template has chapters 7 and 8; never silently retitle a newer one.
const { AppError } = require('../errors');
const editions = new Map([[2024, false], [2025, true], [2026, true]]);
const layoutRevision = 'putuo-budget-r2.3';

function edition(year) {
  if (!editions.has(Number(year))) {
    throw new AppError({ statusCode: 422, code: 'BUDGET_TEMPLATE_UNAVAILABLE',
      message: year + ' 年尚无已核对的普陀区预算公开模板。可保存草稿或作为上年依据，不能套用其他年度模板导出。' });
  }
  return { datedTableNine: editions.get(Number(year)) };
}

function assertDistrict({ year, caliber, unitName, departmentName }) {
  edition(year);
  const putuo = v => /^(?:上海市)?普陀区/.test(String(v || '').replace(/\s/g, ''));
  const name = caliber === 'department' ? departmentName : unitName;
  // Some district schools do not carry the district in their names; for a
  // unit its verified supervising department is also legitimate evidence.
  if (putuo(name) || (caliber === 'unit' && putuo(departmentName)
    && !/^(?:上海市)?[\u4e00-\u9fa5]{1,4}区/.test(String(name || '').replace(/\s/g, '')))) return;
  throw new AppError({ statusCode: 422, code: 'BUDGET_TEMPLATE_UNAVAILABLE',
    message: '当前仅核对了上海市普陀区区级预算公开模板，无法确认该主体所属区，请核实编制主体和主管部门。' });
}

function issuerTitle(name, caliber) {
  if (caliber === 'unit' && /[（(]本[部级][）)]$/.test(name)) return name;
  return name + (caliber === 'department' ? '（部门）' : '（单位）');
}

const tableNine = (year, role) => (edition(year).datedTableNine ? year + '年' : '')
  + role + '“三公”经费和机关运行经费预算表';

const disclosureHeadings = year => ['一、' + year + '年“三公”经费预算情况说明', '二、机关运行经费预算',
  '三、政府采购预算情况', '四、绩效目标设置情况', '五、国有资产占有使用情况'];
const projectHeadings = ['一、项目概述', '二、立项依据', '三、实施主体', '四、实施方案', '五、实施周期', '六、年度预算安排', '七、绩效目标'];

module.exports = { disclosureHeadings, projectHeadings, layoutRevision, edition, assertDistrict, issuerTitle, tableNine };
