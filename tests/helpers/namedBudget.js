const { create } = require('./createBudgetSource');

// Same 1,100 万元 control total as the old two-sheet fixture. Supply all
// allocation and detail tables, including issued scope, year and currency.
function namedBudget(name, caliber = 'unit') {
  const amounts = { 120: 1100, 100: 900, 80: 700, 65: 600, 40: 400, 20: 200, 15: 100, 5: 100 };
  return create(data => data.forEach((s, i) => {
    s.A2 = s.A2.replace('2025', '2024');
    s.A4 = s.A4.replace('试验机构', name);
    if (i === 8) return;
    s.G4 = '单位：万元';
    for (const key of Object.keys(s)) {
      if (typeof s[key] === 'number' || s[key] === '100') s[key] = amounts[s[key]] ?? s[key];
    }
  }), caliber);
}
module.exports = { namedBudget };
