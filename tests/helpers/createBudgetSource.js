const X = require('xlsx');
const { getBudgetSheetNames } = require('../../src/services/budgetSource');
const titles = [
  '财务收支预算总表', '收入预算总表', '支出预算总表', '财政拨款收支预算总表',
  '一般公共预算支出功能分类预算表', '政府性基金预算支出功能分类预算表',
  '国有资本经营预算支出功能分类预算表', '一般公共预算基本支出部门预算经济分类预算表', '“三公”经费和机关运行经费预算表'
];
const calc = f => ({ t: 'n', v: 98765, f });
const create = (edit = () => {}, caliber = 'unit') => {
  const role = caliber === 'unit' ? '单位' : '部门';
  const data = titles.map((name, i) => ({
    A2: '2025年' + role + name, A4: '编制' + role + '：试验机构', G4: i === 8 ? '单位：万元' : '单位：元'
  }));
  Object.assign(data[0], {
    A6: '本年收入', C6: '本年支出', B7: '预算数', D7: '预算数', E9: '人员经费', F9: '公用经费', G8: '项目支出',
    A10: '一、财政拨款收入', B10: 120, A11: '1、一般公共预算资金', B11: 100, A12: '2、政府性基金', B12: 15,
    A13: '3、国有资本经营预算', B13: 5, A14: '二、事业收入', B14: 0, A15: '三、事业单位经营收入', B15: 0,
    A16: '四、其他收入', B16: 0, C10: '一、其他支出', D10: calc('SUM(E10:G10)'), E10: 65, F10: 15, G10: 40,
    A17: '收入总计', B17: 120, C17: '支出总计', D17: calc('SUM(E17,F17,G17)'), E17: 65, F17: 15, G17: 40
  });
  for (const i of [1, 2, 4, 5, 6]) {
    const [basic, project] = ({ 1: [120, 0], 2: [80, 40], 4: [80, 20], 5: [0, 15], 6: [0, 5] })[i];
    Object.assign(data[i], {
      E7: '合计', F7: i === 1 ? '财政拨款收入' : '基本支出', G7: i === 1 ? '事业收入' : '项目支出',
      H7: '事业单位经营收入', I7: '其他收入', A9: '229', D9: '其他支出',
      A10: '229', B10: '60', D10: '某款', A11: '229', B11: '60', C11: '02', D11: '某项', A12: '合计'
    });
    for (let r = 9; r <= 12; r++) {
      data[i]['F' + r] = basic;
      data[i]['G' + r] = project;
      data[i]['E' + r] = calc('F' + r + '+G' + r);
      if (i === 1) data[i]['H' + r] = data[i]['I' + r] = 0;
    }
  }
  Object.assign(data[3], {
    B7: '预算数', D7: '合计', E7: '一般公共预算', F7: '政府性基金预算', G7: '国有资本经营预算',
    A9: '一、一般公共预算资金', B9: 100, A10: '二、政府性基金', B10: 15, A11: '三、国有资本经营预算', B11: 5,
    C9: '一、其他支出', D9: calc('SUM(E9:G9)'), E9: '100', F9: 15, G9: 5,
    A12: '收入总计', B12: calc('SUM(B9:B11)'), C12: '支出总计', D12: calc('SUM(E12:G12)'),
    E12: calc('$E$9'), F12: calc('F9'), G12: calc('G9')
  });
  Object.assign(data[7], {
    D7: '合计', E7: '人员经费', F7: '公用经费', A9: '301', C9: '经济分类', D9: 80, E9: 65, F9: 15,
    A10: '301', B10: '01', C10: '基本工资', D10: 80, E10: 65, F10: 15, A11: '合计', D11: 80, E11: 65, F11: 15
  });
  Object.assign(data[8], {
    A7: '合计', B7: '因公出国(境)费', C7: '公务接待费', D7: '公务用车购置及运行费',
    D8: '小计', E8: '购置费', F8: '运行费', A9: calc('SUM(B9:D9)'), B9: 0, C9: 0, D9: calc('SUM(E9,F9)'),
    E9: 0, F9: 0, G6: '2023年机关运行经费预算数', G9: calc('SUM(G10:H10)'), G10: 9, H6: '机关运行经费预算数', H10: 12.34
  });
  const wb = X.utils.book_new();
  const names = getBudgetSheetNames(caliber);
  edit(data, names);
  names.forEach((n, i) => {
    const s = { '!ref': 'A1:I17' };
    for (const [a, v] of Object.entries(data[i])) s[a] = typeof v === 'object' ? v : { t: typeof v === 'string' ? 's' : 'n', v };
    X.utils.book_append_sheet(wb, s, n);
  });
  return X.write(wb, { type: 'buffer', bookType: 'xlsx' });
};

module.exports = { create, calc };
