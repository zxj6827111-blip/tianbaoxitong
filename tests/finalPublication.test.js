'use strict';
const { describeFinal, layout, renderFinalPdf } = require('../src/services/finalPdf');
const { display, hundredths, ratio } = require('../src/services/finalDisclosure');
const { mockFinalSupplements } = require('./support/finalSynthetic');

function fixture() {
  const one=['201','','','一般公共服务支出','10.00','10.00',''];
  const rows=[
    [['本年收入合计','10.00','本年支出合计','10.00']],
    [['','','','合计','10.00','10.00','','','','','']],
    [['','','','合计','10.00','10.00','','','','']],
    [['本年收入合计','10.00','本年支出合计','10.00','10.00','','']],
    [['','','','合计','10.00','10.00',''],one,
      ['201','01','','人大事务','10.00','10.00',''],['201','01','01','行政运行','10.00','10.00','']],
    [['','','合计','10.00','10.00','0.00']],
    [Array(12).fill('')],[],[]
  ];
  return {year:2023,unitName:'行政单位（本级）',caliber:'unit',scope:'headquarters',amountUnit:'元',
    facts:{income:'10.00',expense:'10.00',totalIncome:'10.00',totalExpense:'10.00',
      fiscalTotalIncome:'10.00',fiscalTotalExpense:'10.00',generalExpense:'10.00',
      generalBasic:'10.00',generalBudget:'20.00',personnel:'10.00',operations:'0.00'},
    generalClasses:[{name:'一般公共服务支出',actual:'10.00',budget:'20.00'}],
    tables:rows.map((r,i)=>({code:'T'+(i+1),rows:r,state:r.length?'present':'undeclared',
      headers:Array(r[0]?.length||10).fill('列名')}))};
}
test('Fixed-point display, negative amounts, divisors and true half-up percentages',()=>{
  expect(display(hundredths('-12,345.67'))).toBe('-12,345.67');
  expect(hundredths('12,34.56')).toBeNull();
  expect(hundredths('0.005')).toBeNull();
  expect(hundredths('')).toBeNull();
  expect(ratio(1,32)).toBe('3.13%');
  expect(ratio(-1,32)).toBe('-3.13%');
  expect(ratio(1,0)).toBe('');
});
test('Missing supplemental values never publish, blanks are not inferred zeros',async()=>{
  const c=fixture(), m=describeFinal(c,{});
  expect(m.issues.map(x=>x.field)).toEqual(expect.arrayContaining(['confirm_T8','confirm_T9','confirmThreeZero','T5_2010101_budget','previousTotalIncome']));
  expect(m.preview.tables[7].note).toBe('');
  await expect(renderFinalPdf(c,{})).rejects.toMatchObject({code:'FINAL_PUBLICATION_INVALID'});
});
test('Year-specific cover, all nine tables and eleven disclosures, no zero-denominator rate',async()=>{
  const c=fixture(), s=mockFinalSupplements(c);
  const m=describeFinal(c,s);
  expect(m.issues).toEqual([]);
  expect(m.preview.tables).toHaveLength(9);
  expect(m.preview.notes).toHaveLength(11);
  expect(m.preview.tables[6].title).toMatch(/^一般公共预算/);
  expect(m.preview.notes[6].paragraphs.join('')).not.toMatch(/完成年初预算的|NaN|Infinity/);
  expect(m.preview.notes[4].paragraphs.join('')).toContain('完成年初预算的50.00%');
  expect(describeFinal({...c,year:2022},s).preview.cover.title).toBe('2022年度单位决算');
  expect(describeFinal({...c,year:2024},s).preview.tables[6].title).toMatch(/^财政拨款/);
  expect(describeFinal({...c,year:2026},s).issues.some(x=>x.code==='FINAL_YEAR')).toBe(true);
  expect(describeFinal(c,{...s,functions:'机构职责说明'}).digest).not.toBe(m.digest);
  await expect(renderFinalPdf(c,s)).rejects.toThrow('测试填报');
});
test('Block contradictory data or unresolved table claims',()=>{
  const c=fixture(), s=mockFinalSupplements(c);
  function codes(patch){return describeFinal(c,{...s,...patch}).issues.map(x=>x.code);}
  expect(codes({T5_2010101_budget:'0',T5_unspent:'20',T5_unspentNote:'另列支出'})).toContain('FINAL_SUM');
  expect(codes({functions:'待填写'})).toContain('FINAL_TEXT');
  expect(codes({vehicleCount:'3'})).toContain('FINAL_SUM');
  expect(codes({averageScore:'101'})).toContain('FINAL_NUMBER');
  expect(codes({confirm_T9:'未经核实'})).toContain('FINAL_TEXT');
  expect(codes({rating1:'2'})).toContain('FINAL_SUM');
  c.facts.fundExpense='12.00';
  expect(codes({})).toContain('FINAL_MISSING_DETAIL');
  c.tables[6].rows[0][1]='3.00';
  expect(codes({})).toContain('FINAL_TOTAL');
});
test('Long narratives retain text sequence and keep each title with the first paragraph',()=>{
  const c=fixture(), s=mockFinalSupplements(c);
  s.functions='机构职责说明；'.repeat(112);
  s.structure='机构设置情况；'.repeat(112);
  const m=describeFinal(c,s);
  const pages=layout(m,{testOnly:true}).pages;
  const paragraphs=pages.filter(p=>p.kind==='notes'||p.kind==='overview');
  for(const section of [...m.preview.overview,...m.preview.notes]) {
    const p=paragraphs.find(page=>page.expected.includes(section.title));
    expect(p).toBeDefined();
    const body=section.paragraphs.find(line=>!/^（[一二三四]）/.test(line));
    expect(p.expected.join('').replace(/\s/g,'')).toContain(body.slice(0,10).replace(/\s/g,''));
  }
  for(const page of pages)expect(page.expected[0]).toContain('不得发布');
});

test('Prior-year flows are lower bounds, not invented totals, with one independent rounding unit',()=>{
  const c=fixture();
  Object.assign(c.facts,{previousIncome:'10.00',previousExpense:'8.00',
    previousGeneralIncome:'5.36',previousFundIncome:'3.66',previousCapitalIncome:null});
  const s=mockFinalSupplements(c);
  const check=patch=>describeFinal(c,{...s,...patch}).issues.map(x=>x.code);
  expect(check({})).toEqual([]);
  expect(check({previousTotalIncome:'0',previousTotalIncomeEvidence:'2022年表一：0万元'})).toContain('FINAL_PRIOR_BOUND');
  expect(check({previousFiscalTotalIncome:'0',previousFiscalTotalIncomeEvidence:'2022年表四：0万元'})).toContain('FINAL_PRIOR_BOUND');
  expect(check({previousFiscalTotalIncome:'9.01',previousFiscalTotalIncomeEvidence:'2022年表四：9.01万元'})).toEqual([]);
  expect(check({previousFiscalTotalIncome:'9.00',previousFiscalTotalIncomeEvidence:'2022年表四：9万元'})).toContain('FINAL_PRIOR_BOUND');
  expect(check({previousTotalIncome:'12',previousTotalIncomeEvidence:'2022年表一：12.00万元'})).toEqual([]);
  expect(check({previousTotalIncomeEvidence:'2021年表一：10万元'})).toContain('FINAL_EVIDENCE');
  expect(check({previousTotalIncomeEvidence:'2022年表四：10万元'})).toContain('FINAL_EVIDENCE');
  expect(check({previousTotalIncomeEvidence:'2022年表一：8万元'})).toContain('FINAL_EVIDENCE');
  expect(check({previousGeneralExpense:'9.00',previousGeneralExpenseEvidence:'2022年表五：9万元'})).toContain('FINAL_RANGE');
  c.facts.previousGeneralIncome='0.01'; c.facts.previousFundIncome=null;
  expect(check({previousFiscalTotalIncome:'0',previousFiscalTotalIncomeEvidence:'2022年表四：0万元'})).toContain('FINAL_PRIOR_BOUND');
});
test('T6 operating expense is a ceiling, not a default, with internal-only source references',()=>{
  const c=fixture();
  c.facts.operations='6.00'; c.facts.personnel='4.00';
  c.tables[5].rows[0]=['','','合计','10.00','4.00','6.00'];
  const s=mockFinalSupplements(c);
  const result=(x,v='2023年机关运行经费台账：'+x+'万元')=>describeFinal(c,{...s,officeExpense:x,officeExpenseEvidence:v});
  expect(result('2').issues).toEqual([]);
  expect(result('2','2023年F03：2万元').digest).not.toBe(result('2').digest);
  expect(result('6').issues).toEqual([]);
  expect(result('2').preview.notes[10].paragraphs.join('')).toContain('机关运行经费支出2.00万元');
  expect(JSON.stringify(result('2').preview)).not.toContain('机关运行经费台账');
  expect(result('6.01').issues.map(x=>x.code)).toContain('FINAL_OFFICE_BOUND');
  expect(result('99999999').issues.map(x=>x.code)).toContain('FINAL_OFFICE_BOUND');
  expect(result('1','').issues.map(x=>x.code)).toContain('FINAL_REQUIRED');
  expect(result('1','2023年表一：1万元').issues.map(x=>x.code)).toContain('FINAL_EVIDENCE');
  c.tables[5].rows[0][5]='5.00';
  expect(result('1').issues.map(x=>x.code)).toContain('FINAL_TOTAL');
  c.tables[5].rows[0][5]='6.00'; c.facts.officeExpense='3.00';
  expect(result('1').issues.map(x=>x.code)).toContain('FINAL_UNKNOWN');
});
test('Outreach groups require at least one trip each; joining another organisation is allowed',()=>{
  const c=fixture(), s=mockFinalSupplements(c);
  const report=(g,p)=>describeFinal(c,{...s,abroadGroups:g,abroadPeople:p}).issues.map(x=>x.code);
  expect(report('99','0')).toContain('FINAL_RANGE');
  expect(report('2','1')).toContain('FINAL_RANGE');
  expect(report('0','0')).toEqual([]);
  expect(report('0','1')).toEqual([]);
  expect(report('2','3')).toEqual([]);
});
