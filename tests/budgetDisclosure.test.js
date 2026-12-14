const { checkFields } = require('../src/services/budgetDisclosure');

const department = {
  year: 2025, caliber: 'department', unit_name: '上海市普陀区甲街道办事处',
  source_identity: { name: '上海市普陀区甲街道办事处' }
};
const unit = {
  year: 2024, caliber: 'unit', unit_name: '上海市普陀区甲街道经济发展服务中心',
  source_identity: { name: '上海市普陀区甲街道经济发展服务中心' }
};
const inspect = (key, text, { draft = department, planned = 1, purchase = 150000, operation = 1000800.40 } = {}) => {
  const fields = [{ key, label: key, type: 'text', required: true }];
  const facts = { operation_fund: operation, three_public_vehicle_purchase: purchase };
  const values = { [key]: { value_text: text }, planned_vehicle_total: { value_numeric: planned } };
  const issues = [];
  checkFields(draft, fields, facts, values, [], code => issues.push(code));
  return issues;
};
const reason = 'three_public_vehicle_total_reason';
const reference = '2025年新增1辆公务用车购置，但与2024年购置的车辆类型不同。';

describe('Budget narrative boundaries', () => {
  it.each([
    [reason, reference],
    ['three_public_vehicle_purchase_reason', '新增１辆公务用车购置。'],
    ['budget_change_reason', '因新增两项街道便民服务改革工作，扩大服务覆盖面。'],
    ['project_overview', '整合两个社区的托育服务，形成一个便民服务中心。'],
    ['project_plan', '形成一套社区托育方案。'],
    ['project_performance_goal', '服务覆盖12个社区，满意度达到95%。'],
    ['glossary', '大型设备：指单价100万元（含）以上的设备。'],
    ['operation_explanation', '本部门下属事业单位未安排机关运行经费。'],
    ['operation_explanation', '2024年本部门未安排机关运行经费。'],
    ['operation_explanation', '本部门未安排机关运行经费购置设备。']
  ])('allows non-contradictory %s: %s', (key, text) => expect(inspect(key, text)).toEqual([]));

  it.each([
    [reason, reference.replace('1辆', '2辆')],
    [reason, reference.replace('2025年', '2024年')],
    [reason, reference, { planned: null }],
    [reason, reference, { purchase: 0 }],
    [reason, reference + '另购置了2辆公务用车。'],
    [reason, reference + '购置费为999万元。'],
    [reason, reference + '实际编报绩效项目5个。'],
    ['three_public_outbound_reason', reference],
    ['three_public_vehicle_operation_reason', reference],
    ['state_owned_assets', '现有车辆1辆，其中其他用车3辆。'],
    ['performance_notes', '绩效项目共1项，纳入5项。'],
    ['project_overview', '本年编报十个绩效项目。'],
    ['glossary', '名词解释：本部门本年财政拨款收入预算合计为9999万元。'],
    ['main_functions', '本部门当年预算收入为八百万元。']
  ])('blocks unsupported %s: %s', (key, text, options = {}) =>
    expect(inspect(key, text, options)).toContain('STRUCTURED_VALUES_ONLY'));

  it.each(['（待填）','【待填】。','（0）','原因：０。'])('rejects placeholder %s', value =>
    expect(inspect('budget_change_reason', value)).toContain('BUDGET.RZ004'));
  it.each(['本部门未安排机关运行经费。', '2025年本部门无机关运行经费预算。', '本部门本年机关运行经费为零。'])
    ('rejects an explicit denial of positive operating funds: %s', value => {
      expect(inspect('operation_explanation', value)).toContain('OPERATION_CONFLICT');
      expect(inspect('operation_explanation', value, { operation: 0 })).toEqual([]);
    });
  it('distinguishes a competing budget title from an approval authority', () => {
    const probe = where => inspect('prior_source', '2023年单位预算｜' + unit.unit_name + '｜' + where, { draft: unit });
    for (const bad of ['乙测试局2023年收入预算表第7页', '上海市普陀区乙测试局2023年单位预算.pdf第7页']) {
      expect(probe(bad)).toContain('PRIOR_SOURCE');
    }
    for (const good of ['甲街道经济发展服务中心2023年收入预算表第7页', '普陀区财政局批复附件第7页',
      '上海市普陀区财政局2023年预算批复第7页', '区财政局出具的预算批复附件第7页']) {
      expect(probe(good)).toEqual([]);
    }
  });
});
