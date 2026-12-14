'use strict';
const crypto = require('node:crypto');
const {readBook,identify,cell,normalize,fen,wan,fail} = require('./finalSource');

const FINAL_MAPPING = [
  '收入支出决算总表','收入决算表','支出决算表','财政拨款收入支出决算总表',
  '一般公共预算财政拨款支出决算表','一般公共预算财政拨款基本支出决算表',
  '财政拨款“三公”经费支出决算表','政府性基金预算财政拨款收入支出决算表',
  '国有资本经营预算财政拨款收入支出决算表'
];
const FINAL_TABLE_CODES = FINAL_MAPPING.map((_,i) => 'T' + (i+1));
const seq = (a,b) => Array.from({length:b-a+1}, (_,i) => a+i);
const coords = (sheet, row, cols) => [...cols].map(c => sheet + '!' + c + row);
const range = (sheet, col, a, b) => seq(a,b).map(r => sheet + '!' + col + r);
function column(n) {
  return n > 26 ? column(Math.floor((n-1)/26)) + column((n-1)%26+1) : String.fromCharCode(64+n);
}
function context(book, out) {
  const get = ref => cell(book,ref);
  function check(ref, pattern) {
    const text = normalize(get(ref));
    if (!(typeof pattern === 'string' ? text === normalize(pattern) : pattern.test(text)))
      fail('HEADER','源表标签或列次不符，不能按位置套取。', ref);
  }
  function find(sheet, col, re) {
    const matches = seq(1,book[sheet].last).filter(r => re.test(normalize(get(sheet+'!'+col+r))));
    if (matches.length !== 1) fail('HEADER','未找到唯一对应项目，不能按邻近行猜测。', sheet+'!'+col);
    return matches[0];
  }
  const issue = (code,message,ref,level='error') => out.issues.push({code:'FINAL_'+code,message,ref,level});
  const memo = new Map();
  function money(ref) {
    if (memo.has(ref)) return memo.get(ref);
    const raw = get(ref);
    const n = fen(raw,out.amountUnit,ref);
    memo.set(ref,n);
    out.provenance.cells[ref] = {raw,fen:n == null ? null : String(n),state:n === null ? (raw ? 'not-applicable' : 'blank') : n === 0n ? 'zero' : 'value'};
    return n;
  }
  function bind(key,ref,count=false) {
    if (count) {
      const raw = get(ref);
      if (raw && !/^(?:\d+(?:\.0+)?|—|一)$/.test(raw)) fail('COUNT','统计数量必须为非负整数。',ref);
      const value = /^\d/.test(raw) ? raw.split('.')[0] : null;
      out.facts[key] = value;
      out.provenance.cells[ref] = {raw,count:value,state:value === null ? (raw ? 'not-applicable' : 'blank') : BigInt(value) === 0n ? 'zero' : 'value'};
    } else out.facts[key] = wan(money(ref));
    out.provenance.facts[key] = ref;
  }
  const show = ref => wan(money(ref)) ?? '';
  // Blank cells are NOT written back as zero. When balancing optional columns
  // they contribute nothing; mandatory totals and missing nonzero sides fail.
  function balance(total, parts, label, exact=false) {
    const refs = [total,...parts];
    const numbers = refs.map(money);
    const delta = (numbers[0] ?? 0n) - numbers.slice(1).reduce((a,b) => a+(b??0n),0n);
    if (!delta) return;
    // Each independently rounded 0.01 万元 display may contribute <= 50 yuan.
    const limit = !exact && out.amountUnit === '万元' ? BigInt(numbers.filter(n => n !== null && n !== 0n).length) * 5000n : 0n;
    const rounding = numbers[0] !== null && numbers.slice(1).some(n => n !== null) && (delta < 0n ? -delta : delta) <= limit;
    issue(rounding ? 'ROUNDING' : 'BALANCE',label + (rounding ? '：原表万元尾差，保留原值。' : '：合计与明细或对应表不一致。'), refs.join('、'), rounding ? 'warning' : 'error');
  }
  function table(number,headers,rows,refs,state='present') {
    const code = 'T'+number;
    const title = (number === 7 && out.year <= 2023 ? '一般公共预算' : '') + FINAL_MAPPING[number-1];
    if (rows.some(r => r.length !== headers.length)) throw new Error('决算表结构不一致：'+code);
    out.tables.push({code,title,headers,rows,note:'',state});
    out.provenance.tables[code] = refs;
  }
  return {book,out,get,check,find,issue,money,bind,show,balance,table};
}

function totals(ctx) {
  const {check,get,out,bind,balance,money,issue,table,show} = ctx;
  const labels = {
    Z01:{C2:'年初预算数',D2:'全年预算数',E2:'决算数',J2:'决算数',O2:'决算数',A4:/一般公共预算财政拨款收入$/,A5:/政府性基金预算财政拨款收入$/,A6:/国有资本经营预算财政拨款收入$/,
      A7:/上级补助收入$/,A8:/事业收入$/,A9:/经营收入$/,A10:/附属单位上缴收入$/,A11:/其他收入$/,A30:'本年收入合计',F30:'本年支出合计',
      A31:/使用非财政拨款结余/,A32:'年初结转和结余',F31:'结余分配',F32:'年末结转和结余',A34:'总计',F34:'总计',K4:/基本支出$/,K7:/项目支出$/},
    Z01_1:{C2:'年初预算数',E2:'决算数',H2:'年初预算数',P2:'决算数',P3:'小计',Q3:'一般公共预算财政拨款',
      R3:'政府性基金预算财政拨款',S3:'国有资本经营预算财政拨款',I3:'一般公共预算财政拨款',J3:'政府性基金预算财政拨款',K3:'国有资本经营预算财政拨款',
      A5:/一般公共预算财政拨款$/,A6:/政府性基金预算财政拨款$/,A7:/国有资本经营预算财政拨款$/,A31:'本年收入合计',F31:'本年支出合计',
      A32:'年初财政拨款结转和结余',F32:'年末财政拨款结转和结余',A36:'总计',F36:'总计'}
  };
  for (const [s,items] of Object.entries(labels)) for (const [addr,label] of Object.entries(items)) check(s+'!'+addr,label);
  for (const [key,ref] of Object.entries({
    income:'Z01!E30',expense:'Z01!O30',totalIncome:'Z01!E34',totalExpense:'Z01!O34',basic:'Z01!O4',project:'Z01!O7',
    incomeBudget:'Z01!C30',expenseBudget:'Z01!M30',fiscalIncome:'Z01_1!E31',fiscalExpense:'Z01_1!P31',
    fiscalTotalIncome:'Z01_1!E36',fiscalTotalExpense:'Z01_1!P36',generalIncome:'Z01_1!E5',generalExpense:'Z01_1!Q31',
    generalBudget:'Z01_1!I31',generalBasic:'Z07!L6',generalProject:'Z07!O6',personnel:'Z07!M6',operations:'Z07!N6',
    fundIncome:'Z01_1!E6',fundExpense:'Z01_1!R31',fundBudget:'Z01_1!J31',capitalIncome:'Z01_1!E7',capitalExpense:'Z01_1!S31',capitalBudget:'Z01_1!K31'
  })) bind(key,ref);
  for (const k of ['income','expense','totalIncome','totalExpense','fiscalIncome','fiscalExpense','fiscalTotalIncome','fiscalTotalExpense'])
    if (out.facts[k] === null) issue('MISSING','必要决算总额为空，不能按零处理。',out.provenance.facts[k]);
  const t1 = [], t4 = [];
  for (let i=4;i<=34;i++) {
    if (i === 33) continue;
    const a = i <= 11 || i >= 30;
    if (i < 30) {
      check('Z01!F'+i,/^[一二三四五六七八九十]+、.+支出$/);
      check('Z01_1!F'+(i+1),get('Z01!F'+i));
      const [name,budget,actual] = ['F','I','Q'].map(c => 'Z01_1!'+c+(i+1));
      if (money(budget) != null || money(actual) != null)
        out.generalClasses.push({name:get(name).replace(/^.+?、/,''),budget:wan(money(budget)),actual:wan(money(actual)),refs:{name,budget,actual}});
    }
    t1.push([a?'Z01!A'+i:null,a?'Z01!E'+i:null,'Z01!F'+i,'Z01!'+(i>=30?'O':'J')+i]);
  }
  for (let i=5;i<=36;i++) {
    const a = i <= 7 || i >= 31, b = i < 33 || i === 36;
    if (b) balance('Z01_1!P'+i,coords('Z01_1',i,'QRS'),'财政拨款分项');
    t4.push([a?'Z01_1!A'+i:null,a?'Z01_1!E'+i:null,b?'Z01_1!F'+i:null,...coords('Z01_1',i,'PQRS').map(k=>b?k:null)]);
  }
  const rows = refs => refs.map(row => row.map((ref,i) => !ref ? '' : i===0 || i===2 ? get(ref) : show(ref)));
  table(1,['收入项目','决算数','支出项目','决算数'],rows(t1),t1);
  table(4,['收入项目','决算数','支出项目','合计','一般公共预算财政拨款','政府性基金预算财政拨款','国有资本经营预算财政拨款'],rows(t4),t4);
  balance('Z01!E30',range('Z01','E',4,11),'收入总表本年收入');
  balance('Z01!O30',range('Z01','J',4,29),'支出总表功能分类');
  balance('Z01!O30', [4,7,9,10,11].map(r=>'Z01!O'+r),'支出总表支出性质');
  balance('Z01!E34',range('Z01','E',30,32),'收入总计');
  balance('Z01!O34',range('Z01','O',30,32),'支出总计');
  balance('Z01!E34',['Z01!O34'],'收支总计',true);
  balance('Z01_1!E31',range('Z01_1','E',5,7),'财政拨款本年收入');
  balance('Z01_1!E32',range('Z01_1','E',33,35),'财政拨款年初结转');
  balance('Z01_1!E36',range('Z01_1','E',31,32),'财政拨款收入总计');
  balance('Z01_1!E36',['Z01_1!P36'],'财政拨款收支总计',true);
  check('Z01_1!AD2','决算数');
  for (const [i,c] of [...'PQRS'].entries()) {
    const alt = ['AD','AE','AF','AG'][i];
    check('Z01_1!'+alt+'3',get('Z01_1!'+c+'3'));
    for (const r of [31,32,36]) balance('Z01_1!'+c+r,['Z01_1!'+alt+r],'财政拨款支出两个分类面',true);
    balance('Z01_1!'+c+31,range('Z01_1',c,5,30),'财政拨款支出分类');
    balance('Z01_1!'+c+36,range('Z01_1',c,31,32),'财政拨款各项支出总计');
  }
  for (const c of 'IJK') balance('Z01_1!'+c+31,range('Z01_1',c,5,30),'财政拨款年初预算分类');
  for (let i=0;i<3;i++) {
    balance('Z01_1!E'+(5+i),['Z01!E'+(4+i)],'财政拨款收入对应',true);
    balance('Z01_1!'+'QRS'[i]+36,['Z01_1!E'+(5+i),'Z01_1!E'+(33+i)],'财政拨款结转衔接');
  }
}

const functionHead = ['类','款','项','科目名称'];
const functional = [
  ['Z03',2,'EFGHJKL',['本年收入合计','财政拨款收入','上级补助收入','事业收入','经营收入','附属单位上缴收入','其他收入']],
  ['Z04',3,'EFGHIJ',['本年支出合计','基本支出','项目支出','上缴上级支出','经营支出','对附属单位补助支出']],
  ['Z07',5,'KLO',['合计','基本支出','项目支出']],
  ['Z09',8,'EHKLOP',['年初结转和结余','本年收入','本年支出合计','基本支出','项目支出','年末结转和结余']],
  ['Z11',9,'EHKLOP',['年初结转和结余','本年收入','本年支出合计','基本支出','项目支出','年末结转和结余']]
];
// Older exports may consist entirely of 7-digit items. The vetted vocabulary
// below contains only names (2022 published income statement pp. 9–11); no
// historical amounts or organisation-specific branches. Never backfill other
// years with this edition, or mistake a partially missing hierarchy for flat.
const parentLabels = {
  2022:{
    sha256:'e57f482770d886e21f32f73d28f19da4fd0aaab12ad586511b2d0184edd04acb',
    names:{
      208:'社会保障和就业支出',20802:'民政管理事务',20805:'行政事业单位养老支出',20807:'就业补助',
      20808:'抚恤',20810:'社会福利',20811:'残疾人事业',20819:'最低生活保障',20820:'临时救助',
      20821:'特困人员救助供养',20825:'其他生活救助',20899:'其他社会保障和就业支出',
      210:'卫生健康支出',21004:'公共卫生',21011:'行政事业单位医疗',
      221:'住房保障支出',22102:'住房改革支出',229:'其他支出',22960:'彩票公益金安排的支出'
    }
  }
};
function fillParents(ctx,sheet,cols,rows,refs,branch,codes) {
  if (!codes.size || [...codes.keys()].some(c=>c.length!==7)) return;
  const {out,money,issue,balance,get} = ctx;
  const names = parentLabels[out.year];
  const inserted = new Set();
  const detailRows=rows.splice(1), detailRefs=refs.splice(1);
  for (let i=0;i<detailRows.length;i++) {
    const row=detailRows[i];
    const item=row.slice(0,3).join('');
    for (const prefix of [item.slice(0,3),item.slice(0,5)]) {
      if (inserted.has(prefix) || !names?.names[prefix]) continue;
      inserted.add(prefix);
      const caption=names.names[prefix], dictionary='dictionary:'+out.year+':'+prefix;
      out.provenance.derived[dictionary]={name:caption,sha256:names.sha256,pages:'9–11'};
      const derivedRefs=[dictionary,prefix.length===5?dictionary:null,null,dictionary];
      const sub=[prefix.slice(0,3),prefix.slice(3),'',caption];
      for (const c of cols) {
        const parts=branch.get(prefix).map(r=>sheet+'!'+c+r);
        const ns=parts.map(money).filter(x=>x!==null);
        const total=ns.length ? ns.reduce((sum,x)=>sum+x,0n) : null;
        const ref='sum:'+sheet+':'+prefix+':'+c;
        out.provenance.derived[ref]={parts,fen:total==null?null:String(total)};
        let display=wan(total);
        if (prefix.length===3 && ((sheet==='Z04' && c==='E') || (sheet==='Z07' && c==='K'))) {
          const line=seq(4,29).find(r=>normalize(get('Z01!F'+r)).replace(/^.+?、/,'')===caption);
          if (!line) issue('CLASSIFICATION','缺少对应的功能类总额。',prefix);
          else {
            const summary=sheet==='Z04' ? 'Z01!J'+line : 'Z01_1!Q'+(line+1);
            balance(summary,parts,'项级汇总与对应类级决算表');
            if (money(summary)!==null) {
              display=wan(money(summary));
              out.provenance.derived[ref].summary=summary;
            }
          }
        }
        sub.push(display??'');derivedRefs.push(ref);
      }
      rows.push(sub);refs.push(derivedRefs);
    }
    rows.push(row);refs.push(detailRefs[i]);
  }
}
function readFunctions(ctx, sheet, n, cols, names) {
  const {book,check,issue,balance,get,show,money,table,out} = ctx;
  const headers = [...functionHead,...names];
  const pos = ['Z07','Z09','Z11'].indexOf(sheet);
  const ledger = pos < 0 ? [] : ['E'+(33+pos),'E'+(5+pos),'QRS'[pos]+31,'QRS'[pos]+32].map(addr=>'Z01_1!'+addr);
  if (!book[sheet]) {
    const values = ledger.map(money);
    if (values.some(v => v != null && v !== 0n)) issue('MISSING','存在收支或结余，但缺少相应财政拨款明细表。',sheet);
    table(n,headers,[],[],values.every(v=>v===0n)?'explicit-zero':'undeclared');
    return new Map();
  }
  const verify = {A2:'支出功能分类科目代码',D2:'科目名称',A5:'类',B5:'款',C5:'项',D6:'合计'};
  if (pos<0) {
    [...cols].forEach((c,i) => {verify[c+'1']=names[i];});
  } else Object.assign(verify,{E1:'年初结转和结余',H1:'本年收入',K1:'本年支出',P1:'年末结转和结余',K2:'合计',L2:'基本支出',M3:'人员经费',N3:'公用经费',O2:'项目支出'});
  for (const [p,label] of Object.entries(verify)) check(sheet+'!'+p,label);
  const codes = new Map(), rows=[], refs=[], leaves=[];
  const addr = (col,r) => sheet+'!'+col+r;
  for (let r=6;r<=book[sheet].last;r++) {
    const code = get(addr('A',r)), name = get(addr('D',r));
    if (r>6 && !code && !name && [...cols].every(c => !get(addr(c,r)))) continue;
    if (r>6 && (!/^\d{3}(?:\d\d){0,2}$/.test(code) || !name || codes.has(code) || get(addr('B',r)) || get(addr('C',r))))
      fail('CLASSIFICATION','功能科目代码缺失、重复或格式不受支持。',addr('A',r));
    if (r>6) codes.set(code,r);
    const source = coords(sheet,r,cols);
    if (pos<0) balance(source[0],source.slice(1),'收支明细横向勾稽');
    else {
      balance(addr('K',r),coords(sheet,r,'LO'),'财政拨款支出构成');
      balance(addr('L',r),coords(sheet,r,'MN'),'财政拨款基本支出构成');
      const delta = ['E','H','K','P'].map(c => money(addr(c,r)) ?? 0n);
      if (delta[0]+delta[1] !== delta[2]+delta[3]) {
        const d=delta[0]+delta[1]-delta[2]-delta[3];
        const rounding = out.amountUnit==='万元' && d >= -20000n && d <= 20000n;
        issue(rounding?'ROUNDING':'BALANCE','期初加收入与支出加期末不一致。',addr('K',r),rounding?'warning':'error');
      }
    }
    if (r > 6 && code.length===7) leaves.push(r);
    // Some years contain rows for opening balances only. Retain these in
    // provenance and reconciliations, but not as fictitious spending rows.
    if (n===5 && r>6 && source.every(ref => money(ref)==null)) continue;
    refs.push([code?addr('A',r):null,code.length>=5?addr('A',r):null,code.length>=7?addr('A',r):null,addr('D',r),...source]);
    rows.push([code.slice(0,3),code.slice(3,5),code.slice(5,7),name,...source.map(show)]);
  }
  out.provenance.leaves[sheet] = leaves;
  const branch = new Map();
  for (const [code,r] of codes) {
    if (code.length!==7) continue;
    for (const prefix of [code.slice(0,3),code.slice(0,5)]) {
      if (!branch.has(prefix)) branch.set(prefix,[]);
      branch.get(prefix).push(r);
    }
  }
  for (const [code,r] of codes) {
    if (code.length===7) continue;
    const children=branch.get(code) || [];
    if (!children.length) fail('CLASSIFICATION','功能分类只有上级科目，未找到项级明细。',addr('A',r));
    for (const c of cols) balance(addr(c,r),children.map(rr=>addr(c,rr)),'类款与项级金额');
  }
  for (const c of cols) balance(addr(c,6),leaves.map(r=>addr(c,r)),'项级合计（不累计类款小计）');
  if (pos>=0) [...'EHKP'].forEach((c,i)=> balance(addr(c,6),[ledger[i]],'财政拨款明细与总表',true));
  else {
    const actual = n===2 ? 'Z01!E30' : 'Z01!O30';
    if (money(addr('E',6))===null) issue('MISSING','决算明细合计未填。',addr('E',6));
    balance(addr('E',6),[actual],'收支明细与总表',true);
    if (n===2) balance(addr('F',6),['Z01_1!E31'],'财政拨款收入与总表',true);
    if (n===3) {balance(addr('F',6),['Z01!O4'],'基本支出与总表',true);balance(addr('G',6),['Z01!O7'],'项目支出与总表',true);}
  }
  fillParents(ctx,sheet,cols,rows,refs,branch,codes);
  table(n,headers,rows,refs);
  return codes;
}

// Each economic classification is validated by name before assigning a code;
// the workbook has column captions, not economic codes. Never relabel a new
// non-zero caption by positional coincidence.
const economics = {
  '301':['工资福利支出','01基本工资 02津贴补贴 03奖金 06伙食补助费 07绩效工资 08机关事业单位基本养老保险缴费 09职业年金缴费 10职工基本医疗保险缴费 11公务员医疗补助缴费 12其他社会保障缴费 13住房公积金 14医疗费 99其他工资福利支出'],
  '302':['商品和服务支出','01办公费 02印刷费 03咨询费 04手续费 05水费 06电费 07邮电费 08取暖费 09物业管理费 11差旅费 12因公出国（境）费用 13维修（护）费 14租赁费 15会议费 16培训费 17公务接待费 18专用材料费 24被装购置费 25专用燃料费 26劳务费 27委托业务费 28工会经费 29福利费 31公务用车运行维护费 39其他交通费用 40税金及附加费用 99其他商品和服务支出'],
  '303':['对个人和家庭的补助','01离休费 02退休费 03退职（役）费 04抚恤金 05生活补助 06救济费 07医疗费补助 08助学金 09奖励金 10个人农业生产补贴 11代缴社会保险费 99其他对个人和家庭的补助'],
  '310':['资本性支出','01房屋建筑物购建 02办公设备购置 03专用设备购置 05基础设施建设 06大型修缮 07信息网络及软件购置更新 08物资储备 09土地补偿 10安置补助 11地上附着物和青苗补偿 12拆迁补偿 13公务用车购置 19其他交通工具购置 21文物和陈列品购置 22无形资产购置 99其他资本性支出']
};
function crossChecks(ctx, codeMaps) {
  const {check,balance,get,issue,money} = ctx;
  const byCode=new Map();
  codeMaps.forEach((codes,i)=>{
    const sheet=functional[i][0];
    for (const [code,r] of codes) {
      const ref=sheet+'!D'+r;
      const item=byCode.get(code) || {name:get(ref),refs:{}};
      if (normalize(item.name)!==normalize(get(ref))) issue('CLASSIFICATION','同一功能科目编码的名称跨表不一致。',ref);
      item.refs[sheet]=r;
      byCode.set(code,item);
    }
  });
  for (const [code,{name,refs}] of byCode) {
    if (code.length===3) {
      const ref=seq(4,29).find(r=>normalize(get('Z01!F'+r)).replace(/^.+?、/,'')===normalize(name));
      if (!ref) {issue('CLASSIFICATION','类级功能科目与总表名称不一致。',code);continue;}
      if (refs.Z04) balance('Z01!J'+ref,['Z04!E'+refs.Z04],'按类核对支出总表',true);
      for (const [sheet,c] of [['Z07','Q'],['Z09','R'],['Z11','S']]) {
        if (refs[sheet]) balance('Z01_1!'+c+(ref+1),[sheet+'!K'+refs[sheet]],'按类核对财政拨款支出',true);
      }
    } else if (code.length===7) {
      const types=['Z07','Z09','Z11'].filter(s=>refs[s]);
      const income=types.map(s=>s+'!H'+refs[s]);
      if (refs.Z03) balance('Z03!F'+refs.Z03,income,'按项核对财政拨款收入');
      else if (income.some(k=>money(k))) issue('MISSING','拨款收入项在收入决算表缺失。',income.join('、'));
      if (!refs.Z04 && types.some(s=>money(s+'!K'+refs[s]))) issue('MISSING','拨款支出项在支出决算表缺失。',code);
    }
  }
  const begin=ctx.find('CS02','A',/^[0-9]+[.．]年初预算数$/);
  const annual=ctx.find('CS02','A',/^[0-9]+[.．]全年预算数$/);
  for (const [r,income,expense] of [[begin,'C30','M30'],[annual,'D30','N30']]) {
    check('CS02!A'+(r+1),'本年收入合计');check('CS02!A'+(r+2),'本年支出合计');
    balance('CS02!C'+(r+1),['Z01!'+income],'本年收入预算与总表',true);
    balance('CS02!C'+(r+2),['Z01!'+expense],'本年支出预算与总表',true);
  }
}
function basic(ctx, general) {
  const {out,book,get,check,balance,issue,table,show,money} = ctx;
  const s='Z08_1!', rows=[],refs=[], people=[], operating=[];
  check(s+'E1','合计');check(s+'D6','合计');check(s+'A2','支出功能分类科目代码');
  const leafRows = [], seen = new Set();
  for (let r=7;r<=book.Z08_1.last;r++) {
    const code = get(s+'A'+r);
    if (!/^\d{3}(?:\d\d){0,2}$/.test(code) || seen.has(code)) fail('CLASSIFICATION','基本支出功能分类重复或缺失。',s+'A'+r);
    seen.add(code);
    if (code.length !== 7) continue;
    leafRows.push(r);
    const target=general.get(code);
    if (target) check(s+'D'+r,get('Z07!D'+target));
    if (!target) issue('CLASSIFICATION','一般公共预算基本支出功能项在主表中缺失。',s+'A'+r);
    else balance(s+'E'+r,['Z07!L'+target],'基本支出项级对应',true);
  }
  out.provenance.leaves.Z08_1 = leafRows;
  balance(s+'E6',leafRows.map(r=>s+'E'+r),'基本支出功能项合计');
  balance(s+'E6',['Z07!L6'],'基本支出明细与主表',true);
  rows.push(['','','合计',show(s+'E6'),show('Z07!M6'),show('Z07!N6')]);
  refs.push([null,null,s+'D6',s+'E6','Z07!M6','Z07!N6']);
  const found = new Set();
  for (let i=6;i<=160;i++) {
    const c=column(i), label=normalize(get(s+c+1));
    if (!label) continue;
    const total = s+c+6;
    const entry = Object.entries(economics).find(([,v]) => v[0]===label);
    if (!entry) {
      if (money(total)) issue('ECONOMIC','存在公开模板以外的基本支出大类，须补充科目映射。',total);
      continue;
    }
    const [group,[,labels]] = entry;
    if (found.has(group)) fail('HEADER','重复的经济分类。',total);
    found.add(group);
    const personnel = ['301','303'].includes(group);
    (personnel ? people : operating).push(total);
    const lines=labels.split(' '), items=[];
    check(s+c+2,'小计');
    for (let j=0;j<=lines.length;j++) {
      const key = column(i+j);
      const ref=s+key+6, caption=s+key+(j?2:1);
      if (j) {
        check(caption,lines[j-1].slice(2));
        items.push(ref);
      }
      const value=show(ref);
      rows.push([group,j?lines[j-1].slice(0,2):'',get(caption),value,personnel?value:'',personnel?'':value]);
      refs.push([s+c+1,caption,caption,ref,personnel?ref:null,personnel?null:ref]);
      balance(ref,leafRows.map(r=>s+key+r),'基本支出经济项与功能明细');
    }
    balance(total,items,'经济分类分项合计');
  }
  if (found.size!==4) fail('HEADER','基本支出经济分类不完整。',s+'F1');
  balance('Z07!M6',people,'人员经费构成');
  balance('Z07!N6',operating,'公用经费构成');
  table(6,['类','款','科目名称','合计','人员经费','公用经费'],rows,refs);
}

function operations(ctx) {
  const {out,check,bind,show,find,balance,table,issue,money} = ctx;
  const s='F03!';
  for (const [addr,label] of Object.entries({C1:'年初预算数',D1:'全年预算数',E1:'统计数',H1:'统计数',A3:/三公.*经费支出$/,A4:/支出合计$/,A5:/因公出国（境）费$/,
    A6:/公务用车购置及运行维护费$/,A7:/公务用车购置费$/,A8:/公务用车运行维护费$/,A9:/公务接待费$/,A10:/国内接待费$/,A11:/外事接待费$/,A12:/国（境）外接待费$/})) check(s+addr,label);
  const three = ['three','abroad','car','buy','run','receive'];
  const names=['合计','因公出国（境）费','公务用车购置及运行维护费小计','公务用车购置费','公务用车运行维护费','公务接待费'];
  const refs=[],headers=[];
  three.forEach((key,i) => {
    for (const [col,suffix] of [['C','Budget'],['D','AnnualBudget'],['E','Actual']]) bind(key+suffix,s+col+(4+i));
    refs.push(...coords('F03',i+4,'DE'));
    headers.push(names[i]+'预算数',names[i]+'决算数');
  });
  for (const c of 'CDE') {
    balance(s+c+4,[5,6,9].map(i=>s+c+i),'三公经费构成');
    balance(s+c+6,[7,8].map(i=>s+c+i),'公务用车购置及运行构成');
  }
  balance(s+'E9',[s+'E10',s+'E12'],'公务接待费构成');
  table(7,headers,[refs.map(show)],[refs]);
  ['domesticAmount','foreignAmount','overseasAmount'].forEach((key,i)=>bind(key,s+'E'+(10+i)));
  const counts=['abroadGroups','abroadPeople','buyCount','carCount','domesticGroups','foreignGroups','domesticPeople','foreignPeople','overseasGroups','overseasPeople'];
  const tests=[/因公出国.*团组数/,/因公出国.*人次数/,/公务用车购置数/,/公务用车保有量/,/国内公务接待批次/,/外事接待批次/,/国内公务接待人次/,/外事接待人次/,/外公务接待批次/,/外公务接待人次/];
  counts.forEach((key,i)=>{check(s+'A'+(14+i),tests[i]);bind(key,s+'E'+(14+i),true);});
  const v=find('F03','F',/(车辆数合计|公务用车)（辆）$/);
  const carLabels=[/副部/,/主要负责|主要领导/,/机要通信/,/应急保障/,/执法执勤/,/特种专业技术/,/离退休干部/,/其他用车/];
  bind('vehicleCount',s+'H'+v,true);
  carLabels.forEach((re,i)=>{check(s+'F'+(v+i+1),re); bind('vehicle'+(i+1),s+'H'+(v+i+1),true);});
  const vs=carLabels.map((_,i)=>out.facts['vehicle'+(i+1)]);
  if (vs.reduce((sum,num)=> sum+BigInt(num??0),0n)!==BigInt(out.facts.vehicleCount??0)) issue('COUNT','资产车辆总数与分项不符。',s+'H'+v);
  if (out.facts.carCount!=null && out.facts.vehicleCount!=null && out.facts.carCount!==out.facts.vehicleCount)
    issue('VEHICLES','财政负担车辆保有量和资产车辆数口径不同，须分别核实。',s+'E17、'+s+'H'+v,'warning');
  bind('equipmentCount',s+'H'+find('F03','F',/单价100万元.*设备（不含车辆）$/),true);
  const p=find('F03','F',/政府采购支出合计$/);
  const pLabels=[/政府采购支出合计$/, /政府采购货物支出$/, /政府采购工程支出$/, /政府采购服务支出$/, /授予中小企业合同金额$/, /授予小微企业合同金额$/];
  ['procureTotal','procureGoods','procureWork','procureService','procureSME','procureMicro'].forEach((key,i)=>{
    check(s+'F'+(p+i),pLabels[i]); bind(key,s+'H'+(p+i));
  });
  balance(s+'H'+p,range('F03','H',p+1,p+3),'政府采购分项');
  for (const [j,k] of [[4,0],[5,4]]) if ((money(s+'H'+(p+j))??0n) > (money(s+'H'+(p+k))??0n))
    issue('PROCUREMENT','采购子项金额大于所属合计。',s+'H'+(p+j));
  const side = normalize(ctx.get(s+'F3')).endsWith('机关运行经费') ? 'F' : 'A';
  bind('officeExpense',s+(side==='F'?'H':'E')+find('F03',side,/、机关运行经费$/));
  check('CS02!C1','本年度');check('CS02!D1','上年度');
  const last = find('CS02','A',/三公.*经费支出$/);
  check('CS02!E1','比上年增减');
  const history = [['Income',5,/本年收入$/,'income'],['Expense',12,/本年支出$/,'expense'],['GeneralIncome',6,/一般公共预算财政拨款$/,'generalIncome'],
    ['FundIncome',7,/政府性基金预算财政拨款$/,'fundIncome'],['CapitalIncome',8,/国有资本经营预算财政拨款$/,'capitalIncome'],
    ['Basic',13,/基本支出$/,'basic'],['Project',16,/项目支出$/,'project'],['Office',last+8,/机关运行经费$/,'officeExpense']];
  const previousTitles = [/三公.*经费支出$/, /因公出国（境）费$/, /购置及运行维护费$/, /购置费$/, /运行维护费$/, /公务接待费$/];
  three.forEach((key,i)=>history.push([key[0].toUpperCase()+key.slice(1),last+i,previousTitles[i],key+'Actual']));
  for (const [suffix,r,re,current] of history) {
    check('CS02!A'+r,re);
    bind('previous'+suffix,'CS02!D'+r);
    if (money('CS02!E'+r)!=null) balance('CS02!C'+r,['CS02!D'+r,'CS02!E'+r],'主要指标年度衔接');
    balance('CS02!C'+r,[out.provenance.facts[current]],'主要指标本年数与原表',true);
  }
}

// options.evidence must come only from a verified server-side evidence register
// indexed by the original source SHA-256; uploader confirmations cannot replace it.
async function parseFinalWorkbook(buffer, options={}) {
  const book = await readBook(buffer);
  const sha256=crypto.createHash('sha256').update(buffer).digest('hex');
  const out = {...identify(book,options,sha256),tables:[],facts:{},issues:[],generalClasses:[],
    provenance:{cells:{},facts:{},tables:{},leaves:{},derived:{}}};
  if (out.confirmations.length) return out;
  const ctx=context(book,out);
  if (out.source.statedUnit && out.source.statedUnit!==out.amountUnit)
    ctx.issue('CONVERTED','源表静态金额标签和同期公示倍率不一致，已按多项金额交叉核准。','CS02!A4','warning');
  totals(ctx);
  const codes = functional.map(args=>readFunctions(ctx,...args));
  crossChecks(ctx,codes);
  basic(ctx,codes[2]);
  operations(ctx);
  out.tables.sort((a,b)=>a.code.localeCompare(b.code));
  return out;
}

module.exports = { FINAL_MAPPING, FINAL_TABLE_CODES, parseFinalWorkbook };
