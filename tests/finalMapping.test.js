'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const JSZip = require(require.resolve('jszip', {paths:[require.resolve('exceljs')]}));
const {parseFinalWorkbook} = require('../src/services/finalMapping');
const {fen,wan,evidenceTitleMatches} = require('../src/services/finalSource');

describe('final: monetary precision and document type', ()=>{
  test('handles signed declared decimals and scientific notation without binary rounding',()=>{
    expect(fen('1.2345678945E8','元')).toBe(12345678945n);
    expect(fen('321.09','万元')).toBe(321090000n);
    expect(fen('9007199254740993.01','元')).toBe(900719925474099301n);
    expect(wan(fen('312250','元'))).toBe('31.23');
    expect(wan(fen('-312250','元'))).toBe('-31.23');
    expect(wan(fen('0','元'))).toBe('0.00');
    expect(wan(fen('','元'))).toBeNull();
    expect(wan(fen('一','元'))).toBeNull();
    expect(()=>fen('0.001','元')).toThrow(/精度/);
    expect(()=>fen('暂估','万元')).toThrow(/格式/);
  });
  test('only an unambiguous decision report title can corroborate a registered year',()=>{
    const check=(source,year=2023)=>evidenceTitleMatches({source,year,unitName:'甲服务中心',scope:'unit'});
    expect(check('甲服务中心2023年单位决算.pdf，第6、11页')).toBe(true);
    expect(check('2024年8月5日发布：《甲服务中心２０２３年度单位决算报告》')).toBe(true);
    expect(check('《2023年度甲服务中心单位决算》更新于2025年6月')).toBe(true);
    expect(check('甲服务中心2023年单位决算.pdf，第6、11页',2024)).toBe(false);
    expect(check('甲服务中心2023年部门决算')).toBe(false);
    expect(check('甲服务中心2023年单位预算')).toBe(false);
    expect(check('乙甲服务中心2023年单位决算')).toBe(false);
    expect(check('甲服务中心单位决算.pdf，发布于2023年8月')).toBe(false);
    expect(check('甲服务中心2022年单位决算、甲服务中心2023年单位决算')).toBe(false);
  });
  test('rejects non-source material',async()=>{
    await expect(parseFinalWorkbook(Buffer.from('incorrect file'))).rejects.toMatchObject({code:'FINAL_FORMAT'});
  });
});

// Optional independent expectations stay outside git, next to the operator's
// pinned evidence. Never derive expected values from the parser under test.
const sampleDir = process.env.FINAL_SAMPLE_DIR;
const manifest = sampleDir ? JSON.parse(fs.readFileSync(process.env.FINAL_EXPECTATIONS_PATH, 'utf8')) : null;
const fixtures = sampleDir ? manifest.fixtures : [['private fixtures not mounted']];
if (sampleDir && (!Array.isArray(fixtures) || fixtures.length !== 4)) throw new Error('Expected four pinned local cases');
(sampleDir ? describe : describe.skip)('final: pinned originals and in-memory failure injection',()=>{
  const byHash=new Map();
  let register;
  beforeAll(()=>{
    register=JSON.parse(fs.readFileSync(process.env.FINAL_EVIDENCE_PATH,'utf8'));
    for (const entry of fs.readdirSync(sampleDir).filter(s=>/\.xlsx$/i.test(s) && !s.startsWith('~'))) {
      const bytes=fs.readFileSync(path.join(sampleDir,entry));
      const hash=crypto.createHash('sha256').update(bytes).digest('hex');
      if (fixtures.some(x=>x[0]===hash)) byHash.set(hash,bytes);
    }
    expect(byHash.size).toBe(4);
  });
  const bytes=i=>byHash.get(fixtures[i][0]);
  const verify=i=>({evidence:register[fixtures[i][0]]});
  const parsed=i=>parseFinalWorkbook(bytes(i),verify(i));
  test.each(fixtures)('pins %s',async(hash,scope,year,unit,income,expense,leafCount)=>{
    const result=await parseFinalWorkbook(byHash.get(hash),{evidence:register[hash]});
    expect(result).toMatchObject({sha256:hash,scope,year,amountUnit:unit,confirmations:[],facts:{income,expense}});
    expect(result.issues.filter(x=>x.level==='error')).toEqual([]);
    expect(['Z03','Z04','Z07','Z08_1'].map(k=>result.provenance.leaves[k].length)).toEqual(leafCount);
    expect(result.tables.map(t=>t.code)).toEqual(['T1','T2','T3','T4','T5','T6','T7','T8','T9']);
    for (const table of result.tables) {
      expect(table.rows.every(r=>r.length===table.headers.length)).toBe(true);
      expect(result.provenance.tables[table.code].length).toBe(table.rows.length);
    }
    expect(JSON.stringify(result)).not.toMatch(/联系电话|财务负责人|电话号码|填表人|统一社会信用代码/);
  });
  test('a filename or manually supplied year and scale cannot authenticate either flat source',async()=>{
    for (const i of [0,3]) {
      const p=await parseFinalWorkbook(bytes(i),{year:2023,amountUnit:'元',confirmYear:true,confirmUnit:true});
      expect(p.confirmations).toEqual(['year','amountUnit']);expect(p.tables).toEqual([]);
    }
    const ev=JSON.parse(JSON.stringify(verify(0)));
    ev.evidence[0].fields.generalBasic = ev.evidence[0].fields.generalBasic==='1.00' ? '2.00' : '1.00';
    await expect(parseFinalWorkbook(bytes(0),ev)).rejects.toMatchObject({code:'FINAL_EVIDENCE'});
    await expect(parseFinalWorkbook(bytes(3),verify(0))).rejects.toMatchObject({code:'FINAL_EVIDENCE'});
    await expect(parseFinalWorkbook(bytes(3),{...verify(3),caliber:'department'})).rejects.toMatchObject({code:'FINAL_IDENTITY'});
    await expect(parseFinalWorkbook(bytes(2),{year:2023})).rejects.toMatchObject({code:'FINAL_YEAR'});
    await expect(parseFinalWorkbook(bytes(2),{amountUnit:'万元'})).rejects.toMatchObject({code:'FINAL_UNIT'});
  });
  test.each([0,3])('rejects a changed manifest year even with unchanged authentic witness %i',async i=>{
    const witness=verify(i).evidence[0];
    const original=await parsed(i);
    expect(original.source.verified).toMatchObject({year:fixtures[i][2],sha256:witness.sha256,
      source:witness.source,basis:'operator-register',pdfBytesVerified:false});
    const parse=patch=>parseFinalWorkbook(bytes(i),{evidence:[{...witness,...patch}]});
    await expect(parse({year:witness.year+1})).rejects.toMatchObject({code:'FINAL_EVIDENCE',statusCode:422});
    await expect(parse({source:witness.source.replace(String(witness.year),String(witness.year+1))}))
      .rejects.toMatchObject({code:'FINAL_EVIDENCE'});
    await expect(parse({source:witness.source.replace(/20\d{2}年度?/, '')+'，发布于'+witness.year+'年8月'}))
      .rejects.toMatchObject({code:'FINAL_EVIDENCE'});
    await expect(parse({source:witness.source+'，收录于2026年12月'})).resolves.toMatchObject({year:witness.year});
  });
  test('keeps manual absence separate from genuine zero, preserves fiscal scope and parent sums',async()=>{
    const [service,agency]=await Promise.all([parsed(0),parsed(3)]);
    expect(service.facts.receiveActual).toBeNull();
    expect(service.tables[7].state).toBe('undeclared');
    expect(service.issues.some(x=>x.code==='FINAL_ROUNDING')).toBe(true);
    expect(service.issues.some(x=>x.code==='FINAL_CONVERTED')).toBe(true);
    expect(agency.facts).toMatchObject(manifest.headquarters);
    for (const key of ['previousFundIncome','previousIncome','previousExpense']) {
      expect(agency.provenance.cells[agency.provenance.facts[key]].fen).toBe(manifest.previousFen[key]);
    }
    expect(agency.tables[7].rows.at(-1)[6]).toBe(manifest.headquarters.fundExpense);
    expect(agency.tables[8].state).toBe('explicit-zero');
    expect(agency.tables[4].rows.some(r=>r[0]==='208' && r[1]==='05' && !r[2] && r[3]==='行政事业单位养老支出')).toBe(true);
    expect(agency.provenance.derived['sum:Z07:20805:K'].parts).toHaveLength(4);
  });
  test('keeps budget periods distinct, reconciling the same department across years to fen',async()=>{
    const prev=await parsed(1), cur=await parsed(2);
    expect(prev.organizationCode).toBe(cur.organizationCode);
    for (const k of ['income','expense','basic','project','threeActual','officeExpense']) {
      const key={threeActual:'Three',officeExpense:'Office'}[k] || k[0].toUpperCase()+k.slice(1);
      expect(prev.provenance.cells[prev.provenance.facts[k]].fen).toBe(cur.provenance.cells[cur.provenance.facts['previous'+key]].fen);
    }
    expect(cur.provenance.facts).toMatchObject({threeBudget:'F03!C4',threeAnnualBudget:'F03!D4',threeActual:'F03!E4',generalBudget:'Z01_1!I31',generalExpense:'Z01_1!Q31'});
    expect(cur.facts).toMatchObject(manifest.current);
    expect(prev.tables[4].rows.some(r=>r.slice(0,3).join('')==='2080199')).toBe(false);
    expect(prev.provenance.leaves.Z07).toContain(36);
  });
  const centsAsYuan = cents => (cents / 100n) + '.' + String(cents % 100n).padStart(2, '0');
  const mutate=async(addr,replacement)=>{
    const zip=await JSZip.loadAsync(bytes(2)), file='xl/worksheets/sheet3.xml';
    const xml=await zip.file(file).async('string');
    const next=xml.replace(new RegExp('(<c r="'+addr+'"[^>]*>).*?(</c>)'),'$1'+replacement+'$2');
    expect(next!==xml).toBe(true);
    return zip.file(file,next).generateAsync({type:'nodebuffer'});
  };
  test('a one-cent change is blocked even if the displayed amount rounds identically',async()=>{
    const result=await parseFinalWorkbook(await mutate('E30','<v>'+centsAsYuan(BigInt(manifest.exactFen)+1n)+'</v>'));
    expect(result.facts.income).toBe(fixtures[2][4]);
    expect(result.issues.some(x=>x.level==='error' && x.ref.includes('Z01!E30'))).toBe(true);
  });
  test('rejects swapped declaration headers and stale formula caches',async()=>{
    await expect(parseFinalWorkbook(await mutate('E2','<is><t>全年预算数</t></is>'))).rejects.toMatchObject({code:'FINAL_HEADER'});
    await expect(parseFinalWorkbook(await mutate('O30','<f>1+2</f><v>'+centsAsYuan(BigInt(manifest.exactFen))+'</v>'))).rejects.toMatchObject({code:'FINAL_CELL'});
  });
  test('rejects truncated originals',async()=>{
    await expect(parseFinalWorkbook(bytes(1).subarray(0,-200))).rejects.toMatchObject({code:'FINAL_FORMAT'});
  });
});
