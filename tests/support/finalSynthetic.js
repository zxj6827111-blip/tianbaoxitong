'use strict';

// Test-only values, deliberately conspicuous. Never imported by a route.
function mockFinalSupplements(canonical) {
  const {describeFinal}=require('../../src/services/finalDisclosure');
  const input={};
  const fields=describeFinal(canonical,{}).fields;
  for (const f of fields) {
    input[f.key]=f.confirmation || (f.type==='text' ? '仅供测试，非公开材料。' : '0');
  }
  // Test-only, coherent hypothetical opening balances. These values must
  // not be treated as independently verified previous-year totals.
  const {hundredths}=require('../../src/services/finalDisclosure');
  const n=k=>hundredths(canonical.facts[k]);
  const u=v=>(v/100).toFixed(2);
  const fiscal=['previousGeneralIncome','previousFundIncome','previousCapitalIncome']
    .map(n).filter(v=>v!=null).reduce((a,b)=>a+b,0);
  const prior=n('previousExpense')??1000;
  const priorGeneral=Math.min(prior,n('previousGeneralIncome')??prior);
  const priorFiscal=Math.max(fiscal,priorGeneral);
  if ('previousTotalIncome' in input)input.previousTotalIncome=u(Math.max(n('previousIncome')??0,priorFiscal,prior));
  if ('previousFiscalTotalIncome' in input)input.previousFiscalTotalIncome=u(priorFiscal);
  if ('previousGeneralExpense' in input)input.previousGeneralExpense=u(priorGeneral);
  for(const [key,source] of Object.entries({previousTotalIncome:'表一',previousFiscalTotalIncome:'表四',previousGeneralExpense:'表五',officeExpense:'机关运行经费台账',previousOffice:'机关运行经费台账'})) {
    if (key+'Evidence' in input)input[key+'Evidence']='仅供测试'+(canonical.year-(key==='officeExpense'?0:1))+'年'+source+'：'+input[key]+'万元';
  }
  const seen=new Set();
  for (const f of fields.filter(x=>x.key.startsWith('T5_') && x.key.endsWith('_budget'))) {
    if(!seen.has(f.classCode) && f.classBudget) input[f.key]=f.classBudget.replace(/,/g,'');
    seen.add(f.classCode);
  }
  const values={T8:canonical.facts.fundBudget,T9:canonical.facts.capitalBudget};
  for(const [k,n] of Object.entries(values)){
    const first=Object.keys(input).find(s=>s.startsWith(k+'_') && s.endsWith('_budget'));
    if(first && n)input[first]=n;
  }
  return input;
}
module.exports={mockFinalSupplements};
