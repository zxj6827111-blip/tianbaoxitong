// Fixtures only. Never used by data ingestion or the client. No claim that
// unpaired comparators, supplementary disclosures or prose are real filings.
function getBudgetTestInputs(detail, prevSource = null) {
  const { fields, facts } = detail.budget;
  const numbers = {
    procurement_total: 0,
    performance_unit_count: facts.budget_expenditure_project > 0 ? 1 : 0,
    performance_project_count: facts.budget_expenditure_project > 0 ? 1 : 0,
    performance_amount: facts.budget_expenditure_project,
    operation_agency_count: 1, operation_public_count: 0,
    asset_vehicle_total: 0, planned_vehicle_total: facts.three_public_vehicle_purchase > 0 ? 1 : 0,
    asset_equipment_count: 0, planned_equipment_count: 0,
    planned_vehicle_other: facts.three_public_vehicle_purchase > 0 ? 1 : null,
    project_amount: facts.fiscal_grant_expenditure_project ?? facts.budget_expenditure_project
  };
  return fields.map(f => {
    const key = f.key;
    if (key.startsWith('prev_')) return { key, value_numeric: (prevSource?.amounts || facts)[key.slice(5)] };
    if (f.type !== 'text') {
      const value_numeric = numbers[key] ?? (numbers[f.required_when_positive] > 0 ? 0 : null);
      return { key, value_numeric };
    }
    if (key === 'prior_source') return { key, value_text: prevSource
      ? prevSource.year + '年预算 ' + prevSource.file_name + ' SHA256=' + prevSource.file_hash
      : f.source_prefix + '合成测试预算表第1页（模拟验证，非真实同比）' };
    if (key.endsWith('_source')) return { key, value_text: '模拟验收台账第1页，非真实客户数据' };
    const existing = detail.manual_inputs?.find(i => i.key === key)?.value_text;
    return { key, value_text: (['main_functions','organizational_structure','glossary'].includes(key) && existing)
      || (f.required || f.required_when_changed ? '模拟验收说明，仅供验证报告格式，不作为实际披露依据。' : '') };
  });
}

module.exports = { getBudgetTestInputs };
