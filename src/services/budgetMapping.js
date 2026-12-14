// Published budget fields by typed source table. The old list of aliases
// allowed 1.x draft annexes and a departmental 3.20 lead-unit subtotal to
// masquerade as an aggregate. Only the nine-table contract is valid here;
// extraction and crosschecks live in budgetTables.js, not row-label guesses.
const { getBudgetSheetNames } = require('./budgetSource');

const mappingFor = caliber => {
  const names = getBudgetSheetNames(caliber);
  const fields = (index, keys) => keys.map(key => ({
    key, caliber, sheet: names[index], schema: 'shanghai-budget-nine'
  }));
  const prefix = caliber === 'unit' ? '2.' : '3.';
  const manualSheets = caliber === 'unit'
    ? ['11单位职能（单位）', '12单位机构设置（单位）', '13名词解释（单位）']
    : ['11部门主要职能（部门）', '12部门机构设置（部门）', '13名词解释（部门）'];
  return Object.freeze([
    ...fields(0, [
      'budget_revenue_total', 'budget_revenue_fiscal', 'budget_revenue_business',
      'budget_revenue_operation', 'budget_revenue_other', 'budget_expenditure_total'
    ]),
    ...fields(2, ['budget_expenditure_basic', 'budget_expenditure_project']),
    ...fields(3, [
      'fiscal_grant_revenue_total', 'fiscal_grant_expenditure_total', 'fiscal_grant_expenditure_general',
      'fiscal_grant_expenditure_gov_fund', 'fiscal_grant_expenditure_capital'
    ]),
    ...fields(8, [
      'three_public_total', 'three_public_outbound', 'three_public_reception', 'three_public_vehicle_total',
      'three_public_vehicle_purchase', 'three_public_vehicle_operation', 'operation_fund'
    ]),
    ...['main_functions', 'organizational_structure', 'glossary'].map((key, i) => ({
      key, caliber, type: 'text', sheet: prefix + manualSheets[i], schema: 'shanghai-budget-nine'
    })),
    { ...fields(0, ['unit_full_name'])[0], type: 'text' }
  ].map(Object.freeze));
};

module.exports = {
  BUDGET_MAPPING: mappingFor('unit'),
  BUDGET_MAPPING_DEPARTMENT: mappingFor('department')
};
