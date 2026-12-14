'use strict';

const crypto = require('node:crypto');
const { AppError } = require('../errors');

// Putuo 2022–2025 public report structures, not the source
// workbook order. Never infer a new year's scope from a neighbouring year.
const sectionNo = ['一','二','三','四','五','六','七','八','九','十','十一'];
const titles = year => [
  '收入支出决算总表','收入决算表','支出决算表','财政拨款收入支出决算总表',
  '一般公共预算财政拨款支出决算表','一般公共预算财政拨款基本支出决算表',
  (year <= 2023 ? '一般公共预算' : '') + '财政拨款“三公”经费支出决算表',
  '政府性基金预算财政拨款收入支出决算表','国有资本经营预算财政拨款收入支出决算表'
];
const glossary = [
  '财政拨款收入：本年度从本级财政部门取得的一般公共预算、政府性基金预算和国有资本经营预算财政拨款。',
  '事业收入：事业单位开展专业业务活动及其辅助活动取得的收入。',
  '经营收入：事业单位在专业业务活动及其辅助活动之外开展非独立核算经营活动取得的收入。',
  '其他收入：除财政拨款收入、上级补助收入、事业收入、经营收入和附属单位上缴收入以外的收入。',
  '年初结转和结余：以前年度结转到本年，按有关规定继续使用的资金。',
  '年末结转和结余：因执行条件变化等原因需延迟到以后年度按规定继续使用的资金。',
  '基本支出：保障机构正常运转、完成日常工作任务发生的人员经费和公用经费支出。',
  '项目支出：为完成特定行政任务或事业发展目标，在基本支出之外发生的支出。',
  '经营支出：事业单位在专业业务活动及其辅助活动之外开展非独立核算经营活动发生的支出。',
  '“三公”经费：使用财政拨款安排的因公出国（境）费、公务用车购置及运行维护费和公务接待费。因公出国（境）费包括国际旅费、境外交通费、住宿费、伙食费等；公务用车购置及运行维护费包括车辆购置及燃料、维修、过路过桥、保险等费用；公务接待费包括按规定开支的各类公务接待费用。',
  '机关运行经费：行政单位和参照公务员法管理的事业单位使用一般公共预算财政拨款安排的基本支出中的日常公用经费。'
].map((s,i) => sectionNo[i]+'、'+s);
const bad = (message,details) => { throw new AppError({code:'FINAL_PUBLICATION_INVALID',statusCode:422,message,details}); };
const empty = value => value == null || String(value).trim() === '';
const gap = '　　　　　';
const compact = v => String(v ?? '').normalize('NFKC').replace(/\s/g,'');
const synthetic = /仅供测试|仅作测试|测试专用|测试占位|测试样稿|模拟数据|模拟填报|演示数据|测试数据|合成测试/;
const invalidText = /待填|待补|待核|暂缺|请填写|请补充|此处填|未填写|占位符|某某|××|x{2,}|#(?:VALUE!|REF!|DIV\/0!|N\/A|NAME\?|NUM!)|#{3}|[�□]|迁移示例|[\x00-\x08\x0b\x0c\x0e-\x1f\u200b-\u200f\u202a-\u202e\ufeff]/i;
// All public amounts are in 万元; use integer hundredths and half-up for
// ratios. Do not compute with binary floating point or treat gaps as zero.
function hundredths(value) {
  if (empty(value)) return null;
  const m = String(value).trim().match(/^(-?)(\d{1,12}|\d{1,3}(?:,\d{3}){1,3})(?:\.(\d{1,2}))?$/);
  if (!m) return null;
  return Number(m[1]+m[2].replace(/,/g,'')+(m[3]||'').padEnd(2,'0'));
}
function display(n) {
  if (n == null) return gap;
  return (n<0?'-':'')+Math.floor(Math.abs(n)/100).toLocaleString('en-US')+'.'+String(Math.abs(n)%100).padStart(2,'0');
}
function ratio(n,d) {
  if (n == null || d == null || d <= 0) return '';
  const v = (BigInt(Math.abs(n))*20000n+BigInt(d))/(2n*BigInt(d));
  return (n < 0 && v ? '-' : '')+String(v/100n)+'.'+String(v%100n).padStart(2,'0')+'%';
}
const money = n => display(n)+'万元';
const share = (n,d) => ratio(n,d) ? '，占'+ratio(n,d) : '';
const period = v => /[。！？]$/.test(v) ? v : v+'。';
const numbered = (i,s) => sectionNo[i]+'、'+s;
const threeLabels = ['“三公”经费','因公出国（境）费','公务用车购置及运行维护费','公务用车购置费','公务用车运行维护费','公务接待费'];
const threeKeys = ['three','abroad','car','buy','run','receive'];
const vehicleTypes = ['副部（省）级及以上领导用车','主要负责人用车','机要通信用车','应急保障用车','执法执勤用车','特种专业技术用车','离退休干部服务用车','其他用车'];
const sumKnown = arr => arr.every(Number.isSafeInteger) ? arr.reduce((a,b)=>a+b,0) : null;
const rowTotal = t => t.rows.find(r => /^(合计|总计)$/.test(compact(r[3])));
const expectedColumnCount = [4,11,10,7,7,6,12,10,10];

function describeFinal(canonical, supplements = {}) {
  const {year,caliber,unitName,scope,facts={},confirmations=[],issues:sourceIssues=[]} = canonical;
  const dept = caliber === 'department';
  const fields = [], issues = [];
  let group = '概况';
  const issue = (code,field,message) => issues.push({code,field,message,level:'error'});
  if (![2022,2023,2024,2025].includes(year)) issue('FINAL_YEAR','year','发布模板仅支持已核实的2022、2023、2024和2025年度。');
  if (!unitName || !['department','unit'].includes(caliber) ||
      (dept ? scope !== 'department' : !['unit','headquarters'].includes(scope)) ||
      (dept && /[（(]本[部级][）)]/.test(unitName)) ||
      (scope==='headquarters' && !/[（(]本[部级][）)]/.test(unitName))) {
    issue('FINAL_SCOPE','unitName','需核实部门、单位或本级的完整公开名称与报表口径。');
  }
  if (sourceIssues.some(i=>i.level==='error') || confirmations.length || !['元','万元'].includes(canonical.amountUnit)) {
    issue('FINAL_INPUT','source','请先处理原表错误，确认年度及金额单位。');
  }
  const input = (key,label,type='text',required=true,extra={}) => {
    const f = {key,label,type,group,required,...extra};
    fields.push(f);
    const raw = Object.hasOwn(supplements,key) ? supplements[key] : undefined;
    if (empty(raw)) {
      if (required) issue('FINAL_REQUIRED',key,'请补录：'+label);
      return null;
    }
    const s = String(raw).trim().replace(/\r\n?/g,'\n');
    if (typeof raw !== 'string' && typeof raw !== 'number') {
      issue('FINAL_TYPE',key,label+'格式错误。');
      return null;
    }
    if (type==='text') {
      if (typeof raw !== 'string' || s.length>(extra.maxLength||5000) || invalidText.test(s) ||
          !/[\p{L}]/u.test(s) || (extra.confirmation && s !== extra.confirmation)) {
        issue('FINAL_TEXT',key,label+'不符合填写要求，请核实后补录。');
        return null;
      }
      return s;
    }
    const n = type==='integer' ? (/^\d{1,9}$/.test(s) ? Number(s) : null) : hundredths(s);
    if (n == null || n<0 || (type==='percent' && n>10000)) {
      issue('FINAL_NUMBER',key,label+'应为'+({integer:'非负整数',amount:'非负金额（万元，最多两位小数）',percent:'0至100间的数值（最多两位小数）'})[type]+'。');
      return null;
    }
    return n;
  };
  const text = (key,label,required=true,extra={}) => input(key,label,'text',required,extra) || (required ? gap : '');
  const confirm = (key,label,word) => input(key,label+'（核实后输入“'+word+'”）','text',true,{confirmation:word});
  const raw = key => {
    const n = hundredths(facts[key]);
    if (!empty(facts[key]) && n==null) issue('FINAL_SOURCE_AMOUNT',key,'原表金额格式错误：'+key);
    return n;
  };
  const fact = (key,label) => raw(key) ?? input(key,label+'（万元）','amount');
  // A source reference is a human attestation, not proof of authenticity.
  // It is saved with the revision but never appears in exported paragraphs.
  // Pasting a reference for a different year/table/amount must not validate.
  function attest(key, n, y, label, source, pattern) {
    if (!empty(facts[key])) return;
    const field=key+'Evidence';
    const guide=y+'年'+source+'：'+(n==null?'金额':display(n))+'万元';
    const v=input(field,label+'凭据（内部留档，填写年度、来源和金额。如：'+guide+'）','text',true,{maxLength:250});
    if(!v || n==null)return;
    const clean=compact(v);
    const years=[...clean.matchAll(/(20\d{2})年/g)].map(m=>Number(m[1]));
    const values=[...clean.matchAll(/(?<![\d.,-])(-?[\d,]+(?:\.\d{1,2})?)万元/g)].map(m=>hundredths(m[1]));
    if (years.length!==1 || years[0]!==y || !pattern.test(clean) || values.length!==1 || values[0]!==n) {
      issue('FINAL_EVIDENCE',field,label+'的年度、来源或金额不符。请按“'+guide+'”核实填写。');
    }
  }
  const minimum=(field,label,n,known)=>{
    if (n!=null && known!=null && n<known)issue('FINAL_PRIOR_BOUND',field,label+'不得低于同口径已核实数'+money(known)+'。');
  };
  const count = (key,label) => {
    if (empty(facts[key])) return input(key,label,'integer');
    if (!/^\d{1,9}$/.test(String(facts[key]))) { issue('FINAL_COUNT',key,label+'需核实原表数量。'); return null; }
    return Number(facts[key]);
  };
  const addUp = (field,label,total,parts,tolerance=0) => {
    const sum = sumKnown(parts);
    if (sum!=null && total!=null && Math.abs(sum-total)>tolerance) issue('FINAL_SUM',field,label+'与分项合计不符。');
  };
  const atMost = (key,label,n,max) => {
    if (n!=null && max!=null && n>max) issue('FINAL_RANGE',key,label+'不可大于相应合计。');
  };
  const tables = titles(year).map((title,i)=>{
    const code='T'+(i+1), t=canonical.tables?.[i];
    if (!t || t.code!==code || !Array.isArray(t.headers) || t.headers.length!==expectedColumnCount[i] ||
        !Array.isArray(t.rows) || t.rows.some(r=>!Array.isArray(r) || r.length!==expectedColumnCount[i]) ||
        (!t.rows.length && i < 7)) {
      issue('FINAL_TABLE',code,'缺少完整决算表：'+title);
      return {code,title,headers:[],rows:[],note:''};
    }
    return {code,title,headers:t.headers.map(String),rows:t.rows.map(r=>r.map(x=>String(x??''))),note:t.note||'',state:t.state};
  });
  const name=String(unitName||'');
  if (raw('totalIncome')!==raw('totalExpense') || raw('fiscalTotalIncome')!==raw('fiscalTotalExpense')) {
    issue('FINAL_TOTAL','totalIncome','收入、支出总计或财政拨款收支总计不平衡。');
  }
  if (tables[6].rows.length!==1 || threeKeys.some((key,i)=>['AnnualBudget','Actual'].some((suffix,j)=>
      hundredths(tables[6].rows[0][2*i+j])!==raw(key+suffix)))) {
    issue('FINAL_TOTAL','T7','“三公”经费全年预算或决算与表七不符。');
  }
  const cover = {name,year,caliber,scope,title:year+'年度'+(dept?'部门':year===2022?'单位':'')+'决算'};
  const overview = [
    {title:'一、主要职能',paragraphs:[text('functions','主要职能')]},
    {title:dept?'二、部门决算单位构成':'二、机构设置',paragraphs:[text('structure',dept?'部门决算单位构成（含单位清单）':'机构设置')]}
  ];
  const notes = [];
  const note = (i,paragraphs) => {
    const title=i<9?tables[i].title.replace(/总表$/,'总体情况说明').replace(/表$/,'情况说明'):i===9?'预算绩效管理情况':'其他重要事项说明';
    group=numbered(i,title);
    notes.push({title:group,paragraphs});
    return paragraphs;
  };
  const change = (now,prev,label,key) => {
    const reason=text(key,label+'同比变动原因',now==null || prev==null || now!==prev);
    if (now==null || prev==null) return '上年度为'+money(prev)+'。';
    const diff=now-prev;
    if (!diff) return '与'+(year-1)+'年度持平。';
    return '比'+(year-1)+'年度'+(diff>0?'增加':'减少')+money(Math.abs(diff))+
      (prev>0?'，'+(diff>0?'增长':'下降')+ratio(Math.abs(diff),prev):'，上年基数不为正，不计算增减率')+
      '。主要原因：'+period(reason);
  };
  const completion = (actual,budget,key,label) => {
    const reason=text(key,label+'与年初预算差异原因',actual==null || budget==null || actual!==budget);
    let s='年初预算为'+money(budget)+'，支出决算为'+money(actual);
    if (actual==null || budget==null) return s+'。';
    if (budget>0) s+='，完成年初预算的'+ratio(actual,budget);
    if (actual===budget) return s+'，决算数与年初预算数持平。';
    return s+'。决算数'+(actual>budget?'大于':'小于')+'年初预算数的主要原因：'+period(reason);
  };
  const current = (key,label)=>{
    const n=raw(key);
    if (n==null) issue('FINAL_SOURCE_AMOUNT',key,'缺少原表必备金额：'+label);
    return n;
  };
  const overall=(i,label,key,prevKey)=>{
    const a=note(i,[]), n=current(key,label), last=fact(prevKey,'上年度'+label+'（不是本年发生额）');
    const fiscal=i===3;
    attest(prevKey,last,year-1,'上年度'+label,fiscal?'表四':'表一',
      fiscal ? /表(?:四|0?4)(?!\d)|财政拨款收入支出决算总表/ : /表(?:一|0?1)(?!\d)|(?<!财政拨款)收入支出决算总表/);
    a.push(name+year+'年度'+label+money(n)+'。'+change(n,last,label,key+'Reason'));
    return last;
  };
  const priorTotal=overall(0,'收入支出总计','totalIncome','previousTotalIncome');
  for(const [i,key,label] of [[1,'income','收入'],[2,'expense','支出']]) {
    const a=note(i,[]), total=current(key,label), row=rowTotal(tables[i]);
    const list=[];
    if (!row || hundredths(row[4])!==total) issue('FINAL_TOTAL',key,'本年'+label+'合计与表内合计不符。');
    else {
      for(let j=5;j<row.length;j++){
        const n=hundredths(row[j]);
        if (n!=null && n!==0) list.push(tables[i].headers[j]+money(n)+share(n,total));
      }
    }
    a.push('本年'+label+'合计'+money(total)+(list.length?'，其中：'+list.join('；'):'')+'。');
  }
  const priorFiscal=overall(3,'财政拨款收入支出总计','fiscalTotalIncome','previousFiscalTotalIncome');
  // CS02 reflects prior-year flows, not the prior totals (which can also
  // include carry-in). Only a lower bound is justified. Annual components
  // rounded separately to 0.01 万元 may differ by floor(k/2) units.
  const previousExpense=raw('previousExpense');
  const priorBounds=[raw('previousIncome'),previousExpense].filter(x=>x!=null);
  const components=['previousGeneralIncome','previousFundIncome','previousCapitalIncome']
    .map(raw).filter(x=>x!=null);
  if (components.length) {
    const floor=Math.max(...components,sumKnown(components)-Math.floor(components.length/2));
    minimum('previousFiscalTotalIncome','上年度财政拨款收支总计',priorFiscal,floor);
    priorBounds.push(floor);
  }
  if (priorBounds.length)minimum('previousTotalIncome','上年度收支总计',priorTotal,Math.max(...priorBounds));
  atMost('previousFiscalTotalIncome','上年度财政拨款收支总计',priorFiscal,priorTotal);
  function detail(t, paragraphs, amountColumn, totalBudget) {
    const parents=new Map(), items=[], allocated=[];
    for (const row of t.rows) {
      const [a,b,c,title]=row;
      if (!a) continue;
      if (!b || !c) parents.set(a+b,title);
      else items.push(row);
    }
    const classes=canonical.generalClasses || [];
    for (const [index,row] of items.entries()) {
      const [a,b,c,title]=row, key=t.code+'_'+a+b+c, label=a+b+c+' '+title;
      // Some item-only exports do not carry parent titles. Ask once per
      // code; do not infer a title from an amount or from a different year.
      for (const [code,level] of [[a,'类'],[a+b,'款']]) {
        if (!parents.has(code)) parents.set(code,text(t.code+'_name_'+code,'补充科目 '+code+' 的'+level+'名称',true,{maxLength:64}));
      }
      const actual=hundredths(row[amountColumn]);
      const classBudget = t.code==='T5' ? hundredths(classes.find(x=>compact(x.name).replace(/^[一二三四五六七八九十]+、/,'')===compact(parents.get(a)))?.budget) : null;
      // A class-level budget is not an item-level budget. The exporter
      // can omit items with zero spending, even for a single remaining item.
      const budget = input(key+'_budget',label+' 年初预算（万元）','amount',true,{classCode:a,classBudget:classBudget==null?null:display(classBudget)});
      const use=text(key+'_use',label+' 主要用途');
      if (actual==null) issue('FINAL_ITEM_AMOUNT',key,'决算科目未提供支出数：'+label);
      paragraphs.push((index+1)+'、'+[parents.get(a),'（类）',parents.get(a+b),'（款）',title,'（项）。主要用于：',period(use),
        completion(actual,budget,key+'_reason',label)].join(''));
      allocated.push({a,budget,classBudget,key,category:parents.get(a)});
    }
    if (totalBudget!=null && allocated.length) {
      // Budgets with no actuals are absent from the spending table.
      const extras=[];
      function supplementOmitted(key,category) {
        const extra=input(key+'_unspent',category+'未列支出科目年初预算合计（如有，万元）','amount',false);
        const reason=text(key+'_unspentNote',category+'未列支出科目名称、预算分解及原因',extra!=null && extra>0);
        if (extra>0) paragraphs.push(category+'另有未列支出科目年初预算'+money(extra)+'，支出决算为0.00万元。'+period(reason));
        extras.push(extra||0);
        return extra||0;
      }
      if(t.code==='T5') for(const code of new Set(allocated.map(x=>x.a))) {
        const rows=allocated.filter(x=>x.a===code), {classBudget,category}=rows[0];
        if(classBudget==null)continue;
        const key=t.code+'_'+code;
        const extra=supplementOmitted(key,category+'（类）');
        addUp(key+'_unspent',category+'（类）年初预算'+money(classBudget),classBudget,
          [...rows.map(x=>x.budget),extra],Math.floor((rows.length+(extra?1:0))/2));
      }
      supplementOmitted(t.code,t.code==='T5'?'其他类':'');
      addUp(t.code+'_unspent','年初预算总额（若有仅预算无支出的科目，请补录）',totalBudget,
        [...allocated.map(x=>x.budget),...extras],Math.floor((allocated.length+extras.filter(Boolean).length)/2));
    }
  }
  const five=note(4,[]);
  const general=current('generalExpense','一般公共预算财政拨款支出'), generalBudget=fact('generalBudget','一般公共预算财政拨款支出年初预算');
  const classList=tables[4].rows.filter(r=>r[0] && !r[1] && !r[2] && hundredths(r[4])!=null);
  if(!classList.length) for(const x of canonical.generalClasses || []) {
    if (hundredths(x.actual) || hundredths(x.budget)) classList.push(['','','',x.name,x.actual??'0.00']);
  }
  const priorGeneral=fact('previousGeneralExpense','上年度一般公共预算财政拨款支出');
  attest('previousGeneralExpense',priorGeneral,year-1,'上年度一般公共预算财政拨款支出','表五',/表(?:五|0?5)(?!\d)|一般公共预算财政拨款支出决算表/);
  atMost('previousGeneralExpense','上年度一般公共预算财政拨款支出',priorGeneral,previousExpense);
  atMost('previousGeneralExpense','上年度一般公共预算财政拨款支出',priorGeneral,priorFiscal);
  five.push('（一）一般公共预算财政拨款支出决算总体情况',
    '一般公共预算财政拨款支出'+money(general)+share(general,raw('expense')).replace('占','占本年支出合计的')+'。'+
       change(general,priorGeneral,'一般公共预算财政拨款支出','generalReason'),
    '（二）一般公共预算财政拨款支出决算结构情况',
    classList.length?'一般公共预算财政拨款支出用于以下方面：'+classList.map(r=>r[3]+'（类）'+money(hundredths(r[4]))+share(hundredths(r[4]),general)).join('；')+'。':'本年度无一般公共预算财政拨款支出。',
    '（三）一般公共预算财政拨款支出决算具体情况',
    '一般公共预算财政拨款支出'+completion(general,generalBudget,'generalBudgetReason','一般公共预算财政拨款支出'));
  if (general && !classList.length) issue('FINAL_CLASS','T5','一般公共预算支出缺少功能分类。');
  detail(tables[4],five,4,generalBudget);
  const six=note(5,[]);
  const basic=current('generalBasic','基本支出'), operating=raw('operations');
  const totals6=tables[5].rows.find(r=>compact(r[2])==='合计');
  if(!totals6 || hundredths(totals6[3])!==basic || hundredths(totals6[4])!==raw('personnel') ||
      hundredths(totals6[5])!==operating) issue('FINAL_TOTAL','T6','表六合计行与基本支出、人员经费或公用经费说明不符。');
  addUp('T6','表六一般公共预算基本支出',basic,[raw('personnel'),operating],1);
  six.push('一般公共预算财政拨款基本支出'+money(basic)+'。');
  for (const [key,label,col] of [['personnel','人员经费',4],['operations','公用经费',5]]) {
    const values=tables[5].rows.filter(r=>r[1] && hundredths(r[col])).map(r=>r[2]);
    six.push(label+money(current(key,label))+(values.length?'，主要包括：'+values.join('、'):'')+'。');
  }
  const seven=note(6,[]);
  tables[6].note='注：表内预算数为全年预算数，决算情况说明同时列示年初预算数。';
  const three=threeKeys.map((key,i)=>({key,label:threeLabels[i],actual:raw(key+'Actual'),budget:raw(key+'Budget'),
    prior:raw('previous'+key[0].toUpperCase()+key.slice(1))}));
  const blankThree=three.some(x=>x.budget==null || x.actual==null || x.prior==null);
  const blankOK=blankThree && confirm('confirmThreeZero','核实本年“三公”年初预算、决算及上年数中所有空栏无金额，非缺报','确认空栏无金额');
  if (blankOK) for (const x of three) { x.actual??=0; x.budget??=0; x.prior??=0; }
  if (year<=2023) confirm('confirmThreeScope','核实“三公”经费对应一般公共预算财政拨款口径','确认一般公共预算口径');
  for(const k of ['actual','budget','prior']) {
    addUp('confirmThreeZero','“三公”经费'+({actual:'决算',budget:'年初预算',prior:'上年决算'})[k],three[0][k],[three[1][k],three[2][k],three[5][k]],1);
    addUp('confirmThreeZero','公务用车购置及运行维护费',three[2][k],[three[3][k],three[4][k]],1);
  }
  const whole = three[0];
  seven.push('（一）“三公”经费财政拨款支出决算总体情况',
    '“三公”经费支出'+completion(whole.actual,whole.budget,'threeBudgetReason','“三公”经费')+
    change(whole.actual,whole.prior,'“三公”经费','threeReason'));
  for (const index of [1,2,5]) {
    const x=three[index];
    const percent=ratio(x.actual,x.budget);
    seven.push(x.label+'年初预算为'+money(x.budget)+'，支出决算为'+money(x.actual)+(percent?'，完成年初预算的'+percent:'')+'。'+
      change(x.actual,x.prior,x.label,x.key+'Reason'));
  }
  seven.push('（二）“三公”经费财政拨款支出决算具体情况');
  const countOrBlank = n=>n==null?gap:String(n);
  // Keep keys stable across edits, even when the user confirms blanks.
  const quantity=(key,label)=>countOrBlank(count(key,label));
  const [,,car,buy,run,receive]=three;
  const amountDetails = [1,2,5].map(i=>three[i].label+money(three[i].actual)+share(three[i].actual,whole.actual));
  seven.push(amountDetails.join('；')+'。');
  const abroadGroups=count('abroadGroups','因公出国（境）团组数');
  const abroadPeople=count('abroadPeople','因公出国（境）人次数');
  // F03 excludes participation in another entity's group from 团组数.
  // Thus zero self-organised groups with positive person-trips is possible.
  atMost('abroadGroups','因公出国（境）团组数（每团至少一人次）',abroadGroups,abroadPeople);
  if (abroadPeople===0 && three[1].actual>0) issue('FINAL_COUNT','abroadPeople','因公出国（境）支出为正，请核实实际出访人次。');
  seven.push('1、因公出国（境）团组'+countOrBlank(abroadGroups)+'个，累计'+countOrBlank(abroadPeople)+'人次。'+
    (text('abroadUse','因公出国（境）主要用途',three[1].actual>0)||''));
  seven.push('2、'+car.label+'中，公务用车购置费'+money(buy.actual)+'，购置公务用车'+quantity('buyCount','公务用车购置数（辆）')+'辆；公务用车运行维护费'+money(run.actual)+
    '，开支财政拨款的公务用车保有量为'+quantity('carCount','开支财政拨款的公务用车保有量（辆）')+'辆。'+(text('carUse','公务用车购置及运行维护费主要用途',car.actual>0)||''));
  const domestic=fact('domesticAmount','国内接待费'), foreign=fact('foreignAmount','其中：外事接待费'), overseas=fact('overseasAmount','国（境）外接待费');
  addUp('domesticAmount','公务接待费',receive.actual,[domestic,overseas],1);
  atMost('foreignAmount','外事接待费',foreign,domestic);
  const people=[];
  for (const [k,l] of [['domestic','国内'],['foreign','其中：外事'],['overseas','国（境）外']]) {
    const groups=count(k+'Groups',l+'接待批次'),persons=count(k+'People',l+'接待人次');
    atMost(k+'Groups',l+'接待批次',groups,persons);
    if(k==='foreign') {
      atMost(k+'Groups','外事接待批次',groups,people[0].groups);
      atMost(k+'People','外事接待人次',persons,people[0].persons);
    }
    people.push({groups,persons,s:countOrBlank(groups)+'批次、'+countOrBlank(persons)+'人次'});
  }
  seven.push('3、国内公务接待费'+money(domestic)+'，接待'+people[0].s+'；其中外事接待费'+money(foreign)+'，接待'+people[1].s+'。国（境）外接待费'+money(overseas)+'，接待'+people[2].s+'。'+
    (text('receiveUse','公务接待费主要用途',receive.actual>0)||''));
  for(const [i,key,label] of [[7,'fund','政府性基金预算财政拨款'],[8,'capital','国有资本经营预算财政拨款']]) {
    const a=note(i,[]), t=tables[i], inc=raw(key+'Income'), exp=raw(key+'Expense');
    const noData=t.state==='undeclared' || t.state==='explicit-zero' || t.rows.length===0;
    if (noData) {
      const containsValue=t.rows.some(row=>row.slice(4).some(v=>!empty(v) && hundredths(v)!==0));
      if(inc || exp || containsValue) issue('FINAL_MISSING_DETAIL',t.code,label+'存在金额，禁止生成无数据表。');
      const ok=t.state==='explicit-zero' || confirm('confirm_'+t.code,'核实无'+label+'收支、年初及年末结转结余','确认无收支及结转结余');
      if (ok) {
        t.note='注：'+name+'本年度无'+label+'收支及结转结余，故本表无数据。';
        a.push(name+year+'年度无'+label+'收入和支出。');
      } else {
        t.note=''; a.push(gap);
      }
      if (!t.rows.length) t.rows=[['','','','合计','','','','','','']];
    } else {
      const totals=rowTotal(t);
      const n=inc??hundredths(totals?.[5]), d=exp??hundredths(totals?.[6]);
      if (!totals || n==null || d==null || n!==hundredths(totals[5]) || d!==hundredths(totals[6])) issue('FINAL_TOTAL',t.code,label+'收支合计需要核实。');
      a.push(label+'收入'+money(n)+'，支出'+money(d)+'。');
      detail(t,a,6,raw(key+'Budget'));
    }
  }
  const ten=note(9,[]);
  ten.push(name+year+'年度预算绩效管理制度及工作机制：'+period(text('performance','预算绩效管理制度及工作机制')));
  const results=[];
  let rated;
  for(const [k,l] of [['goals','编报绩效目标'],['tracking','绩效跟踪评价'],['evaluation','绩效自评']]) {
    const n=count(k+'Count',l+'项目数'),b=fact(k+'Amount',l+'项目涉及预算金额');
    if (!n && n!=null && b>0) issue('FINAL_PERFORMANCE',k+'Amount','项目数为零时涉及预算金额必须为零。');
    results.push(l+'项目'+countOrBlank(n)+'个，涉及预算金额'+money(b));
    if (k==='evaluation') rated=n;
  }
  const score=input('averageScore','绩效自评平均得分（满分100分）','percent');
  const ratings=['优','良','合格','不合格'].map((l,i)=>({label:l,n:count('rating'+i,l+'项目数')}));
  addUp('rating0','绩效自评项目数',rated,ratings.map(x=>x.n));
  const found=count('findings','绩效自评发现问题数'),done=count('resolved','已完成整改数'),pending=count('pending','正在整改数');
  addUp('findings','发现问题数',found,[done,pending]);
  if(rated===0 && (score>0 || found>0)) issue('FINAL_PERFORMANCE','averageScore','未开展绩效自评时不得填报非零分值或发现问题。');
  ten.push(results.join('；')+'。平均得分'+display(score)+'分，其中：'+ratings.map(x=>'“'+x.label+'”'+countOrBlank(x.n)+'个').join('、')+
    '。绩效自评发现问题'+countOrBlank(found)+'个，已完成整改'+countOrBlank(done)+'个，正在整改'+countOrBlank(pending)+'个。');
  const eleven=note(10,[]);
  const office=fact('officeExpense','机关运行经费支出'), prevOffice=fact('previousOffice','上年度机关运行经费支出');
  // Administrative and civil-service-equivalent bodies' routine operating
  // expenses are a subset of T6 public expenses. They are NOT all T6 public
  // expenses. Keep F03 locked; an absent cell needs an explicit source.
  const officeSource=/F03|机构运行信息表|机关运行经费(?:支出)?(?:明细|台账|说明|核定|决算|核实)/i;
  attest('officeExpense',office,year,'机关运行经费','机关运行经费台账',officeSource);
  attest('previousOffice',prevOffice,year-1,'上年度机关运行经费','机关运行经费台账',officeSource);
  if (office!=null && operating!=null && office>operating)
    issue('FINAL_OFFICE_BOUND','officeExpense','机关运行经费属于一般公共预算基本支出中的日常公用经费，不得高于表六公用经费'+money(operating)+'。');
  atMost('officeExpense','机关运行经费',office,basic);
  atMost('previousOffice','上年度机关运行经费',prevOffice,raw('previousBasic'));
  atMost('previousOffice','上年度机关运行经费',prevOffice,priorGeneral);
  eleven.push('（一）机关运行经费支出情况','机关运行经费支出'+money(office)+'。'+change(office,prevOffice,'机关运行经费','officeReason'));
  const total=fact('procureTotal','政府采购支出合计'),goods=fact('procureGoods','货物采购'),work=fact('procureWork','工程采购'),service=fact('procureService','服务采购');
  addUp('procureTotal','政府采购支出合计',total,[goods,work,service],1);
  eleven.push('（二）政府采购支出情况','本年度政府采购支出合计'+money(total)+'，其中货物采购'+money(goods)+'、工程采购'+money(work)+'、服务采购'+money(service)+'。');
  if (dept || raw('procureSME')!=null || raw('procureMicro')!=null) {
    const sme=fact('procureSME','授予中小企业合同金额'),micro=fact('procureMicro','其中：授予小微企业合同金额');
    atMost('procureSME','授予中小企业合同金额',sme,total);
    atMost('procureMicro','授予小微企业合同金额',micro,sme);
    eleven.push('政府采购授予中小企业合同金额'+money(sme)+'，其中授予小微企业合同金额'+money(micro)+'。');
  }
  if (dept) eleven.push(text('procureReserved','面向中小企业、小微企业预留预算及各类中标成交情况（非授予合同金额）'));
  eleven.push('（三）国有资产占有使用情况');
  const cars=count('vehicleCount','国有资产公务用车总量（辆）');
  const vehicleSub=vehicleTypes.map((l,i)=>count('vehicle'+(i+1),l+'（辆）'));
  addUp('vehicleCount','国有资产公务用车总量',cars,vehicleSub);
  eleven.push('截至'+year+'年12月31日，'+name+'共有公务用车'+countOrBlank(cars)+'辆，其中：'+vehicleTypes.map((l,i)=>l+countOrBlank(vehicleSub[i])+'辆').join('、')+
    '。单价100万元（含）以上设备（不含车辆）'+quantity('equipmentCount','单价100万元（含）以上设备数（不含车辆）')+'台（套）。');
  // The two counts in F03 have distinct scopes. Never silently overwrite one.
  const funded=facts.carCount ?? supplements.carCount;
  const reconciliation=text('vehicleReconciliation','开支财政拨款车辆保有量与国有资产车辆数差异的口径说明',cars!=null && !empty(funded) && Number(funded)!==cars);
  if (reconciliation) eleven.push(reconciliation);
  const fieldKeys=new Set(fields.map(x=>x.key));
  if (fieldKeys.size!==fields.length) issue('FINAL_DUPLICATE','tables','决算科目编码重复，请核对导入数据。');
  for (const k of Object.keys(supplements)) if (!fieldKeys.has(k)) issue('FINAL_UNKNOWN',k,'存在未授权的补录字段。');
  const preview={cover,overview,tables,notes,glossary};
  const marked=synthetic.test(JSON.stringify([preview,supplements]));
  if(invalidText.test(JSON.stringify(preview))) issue('FINAL_PLACEHOLDER','source','存在未填写标记、乱码或错误单元格。');
  const digest=crypto.createHash('sha256').update(JSON.stringify([canonical.sha256,preview,fields,issues,Object.entries(supplements).sort(([a],[b])=>a.localeCompare(b))])).digest('hex');
  return {preview,fields,issues,digest,marked};
}

module.exports={describeFinal,numbered,display,hundredths,ratio,bad};
