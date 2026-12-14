'use strict';

const fs = require('node:fs/promises');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {pathToFileURL} = require('node:url');
const execFile = require('node:util').promisify(require('node:child_process').execFile);
const ExcelJS = require('exceljs');
const {AppError} = require('../errors');
const disclosure = require('./finalDisclosure');
const {numbered,display,hundredths,bad} = disclosure;

const sha = (...values) => values.reduce((h,b)=>h.update(b),crypto.createHash('sha256')).digest('hex');
const templateHash=sha(readFileSync(__filename),readFileSync(require.resolve('./finalDisclosure')));
function describeFinal(canonical,supplements) {
  const model=disclosure.describeFinal(canonical,supplements);
  return {...model,digest:sha(templateHash,model.digest)};
}
const widths=[
  [33,14,33,14],
  [6,6,6,26,13,13,13,13,13,13,13],
  [6,6,6,30,14,14,14,14,14,14],
  [30,15,30,15,15,15,15],
  [6,6,6,33,14,14,14],
  [6,6,38,14,14,14],
  Array(12).fill(11.6),
  [6,6,6,30,14,14,14,14,14,14],
  [6,6,6,30,14,14,14,14,14,14]
];
const measure = s => [...s].reduce((n,v)=>n+(/[0-9,.% :-]/.test(v)?0.6:/[A-Za-z]/.test(v)?0.78:1),0);
// Explicit line breaks are measured before composition. Calc is used only
// to typeset literal text, never to evaluate formulas or open source files.
function wrap(value,limit) {
  const out=[];
  for (const s of value.split(/\r?\n/)) {
    let line='';
    for (const token of s.match(/[-+]?\d[\d,]*(?:\.\d+)?(?:万元|%|年度?|辆|人次|个)?|./gu)||[]) {
      if (line && measure(line+token)>limit && !/^[、，。；：？！）”》]/.test(token)) {
        out.push(line);line='';
      }
      if (measure(token)>limit+1) bad('连续数值过长，无法完整排版。');
      line+=token;
    }
    out.push(line);
  }
  return out;
}
const font = 'Noto Serif CJK SC';
const side={style:'thin',color:{argb:'FF323232'}};
const border={left:side,right:side,bottom:side,top:side};
const sum = ns=>ns.reduce((s,x)=>s+x,0);
const normalize = s=>String(s).normalize('NFKC').replace(/[\s\u200b\u00ad]/gu,'').replace(/[“”]/gu,'"').replace(/[‘’]/gu,"'");

function layout(model,{preview,testOnly}) {
  const {cover,overview,tables,notes,glossary}=model.preview;
  const book=new ExcelJS.Workbook(), pages=[];
  const mark=testOnly||model.marked?'测试样稿　不得发布':preview?'预览稿　不得发布':'';
  const name=cover.name, doc=name+' '+cover.title;
  const parts=['第一部分　'+name+'概况','第二部分　'+doc+'表','第三部分　'+doc+'情况说明','第四部分　名词解释'];
  const newPage=(kind,columns=[45,45])=>{
    if (pages.length>=180) bad('决算报告超过180页，请核对原表和补录篇幅。');
    const landscape=sum(columns)>100;
    const sheet=book.addWorksheet('第'+(pages.length+1)+'页',{pageSetup:{
      paperSize:9,orientation:landscape?'landscape':'portrait',fitToPage:true,fitToWidth:1,fitToHeight:1,
      horizontalCentered:true,verticalCentered:false,showGridLines:false,showRowColHeaders:false,
      margins:{top:.62,bottom:.55,left:.5,right:.5,header:.2,footer:.2}
    }});
    const plan={kind,landscape,expected:[],boxes:[],num:pages.length+1};
    pages.push(plan);
    sheet.columns=columns.map(width=>({width:width*0.775}));
    let height=0, index=0;
    const add=(h,entries=[])=>{
      const row=sheet.getRow(++index);row.height=h;height+=h;
      let col=1;

      for(const entry of entries){
        const {text='',span=1,size=13,bold=false,align='left',boxed=false,red=false}=entry;
        if(span>1)sheet.mergeCells(index,col,index,col+span-1);
        const cell=sheet.getCell(index,col);
        cell.value=text;
        cell.font={name:boxed?'Noto Sans CJK SC':font,size,bold,color:{argb:red?'FF8F2323':'FF000000'}};
        cell.alignment={vertical:'middle',horizontal:align,wrapText:text.includes('\n')};
        if (boxed) {
          cell.border=border;
          if(bold)cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFF1F1F1'}};
        }
        if (text.trim()) {
          plan.expected.push(text);
          plan.boxes.push({text,top:height-h,bottom:height,
            start:sum(columns.slice(0,col-1))-sum(columns)/2,stop:sum(columns.slice(0,col-1+span))-sum(columns)/2});
        }
        col+=span;
      }

    };
    const full=(text,h=25,opts={})=>add(h,[{text,span:columns.length,...opts}]);
    const max=landscape?455:694;
    const left=()=>max-height;
    const end=()=>{
      if(left() < -1) bad('页面超出可打印范围。',{page:plan.num});
      if(left()>1) add(Math.min(380,left()));
      if(left()>1) add(left());
      full('— '+plan.num+' —',22,{size:10,align:'center'});
      sheet.pageSetup.printArea='A1:'+sheet.getColumn(columns.length).letter+index;
    };
    full(mark,16,{size:10,align:'right',bold:true,red:true});
    return {add,full,left,end};
  };
  const front=newPage('cover');
  front.add(155);
  const coverLines=wrap(name,15);
  if(coverLines.length===2) {
    // Prefer a full administrative division, not a split inside 受理服务 etc.
    const split=name.match(/^(.{5,14}?(?:区人民政府|街道|区))(.{4,15})$/u);
    if(split)coverLines.splice(0,2,split[1],split[2]);
  }
  for(const line of coverLines) front.full(line,53,{size:26,bold:true,align:'center'});
  front.add(20);
  front.full(cover.title,50,{size:24,bold:true,align:'center'});
  front.end();

  const TOC=newPage('contents');
  TOC.full('目　录',42,{size:18,bold:true,align:'center'});
  for (const [i,entries] of [overview,tables,notes,[]].entries()) {
    const title = ['第一部分　概况','第二部分　'+cover.title+'表','第三部分　'+cover.title+'情况说明',parts[3]][i];
    TOC.full(title,26,{size:13,bold:true});
    for (const [j,entry] of entries.entries()) TOC.full('　　'+(i===1?numbered(j,entry.title):entry.title),21,{size:12});
  }
  TOC.end();

  function narrative(kind,title,sections) {
    let page = newPage(kind);
    const continuation=()=>{
      page.end();page=newPage(kind);
      page.full(doc+'（续）',28,{size:10,align:'right'});
    };
    const start=title.endsWith('情况说明') && measure(title)>24 ? [name,cover.title+'情况说明'] : [title];
    if(start.length===2)start[0]='第三部分　'+start[0];
    for (const line of start.flatMap(t=>wrap(t,25))) page.full(line,33,{size:17,bold:true,align:'center'});
    page.add(10);
    const blocks=[];
    for(const s of sections) {
      if(s.title)blocks.push({content:s.title,heading:true});
      for (const p of s.paragraphs) for(const piece of p.split(/\n/)) if(piece.trim()) blocks.push({content:piece.trim(),sub:/^（[一二三四五六七八九十]+）/.test(piece)});
    }
    const prepared=blocks.map(({content,heading,sub})=>{
      const lines=wrap((heading?'':'　　')+content,heading?29:31);
      return {heading,sub,lines,h:heading?30:25};
    });
    // Never leave a heading, including a subsection inside a numbered
    // disclosure, alone at the bottom. Keep the first paragraph whole when
    // it fits on a fresh page; for unusually long paragraphs keep two lines.
    for(const [index,{heading,sub,lines,h}] of prepared.entries()) {
      let minimum=h*Math.min(2,lines.length);
      if(heading || sub){
        minimum=h*lines.length;
        let cursor=index+1;
        while(prepared[cursor]?.sub){
          minimum+=prepared[cursor].lines.length*prepared[cursor].h;
          cursor++;
        }
        const next=prepared[cursor];
        if(next && !next.heading) {
          const paragraphHeight=next.lines.length*next.h;
          minimum+=paragraphHeight+minimum<=620?paragraphHeight:next.h*2;
        }
      }
      if(page.left()<minimum)continuation();
      for(const [i,line] of lines.entries()) {
        if(page.left()<h || (lines.length-i===2 && page.left()<2*h && i>1)) continuation();
        page.full(line,h,{size:heading?14:13,bold:Boolean(heading||sub)});
      }
    }
    page.end();
  }
  narrative('overview',parts[0],overview);
  for (const [i,t] of tables.entries()) {
    const columns=widths[i], wide=sum(columns)>100;
    if (t.headers.length!==columns.length || !t.rows.length) bad('原表缺失或列数错误，无法生成预览。',{code:t.code});
    const header=(page,continuation)=>{
      if(!i && !continuation)for(const s of (measure(parts[1])>24?[...wrap('第二部分　'+name,26),cover.title+'表']:[parts[1]])) page.full(s,29,{align:'center',size:16,bold:true});
      page.full(t.title+(continuation?'（续）':''),30,{align:'center',size:15,bold:true});
      page.full('编制'+(cover.caliber==='department'?'部门':'单位')+'：'+name+'　　'+cover.year+'年度　　单位：万元',23,{size:10,align:'right'});
      const heads = pairs=>pairs.map(([text,span])=>({text,span,size:9,bold:true,align:'center',boxed:true}));
      if(i===0 || i===3)page.add(20,heads([['收入',2],['支出',columns.length-2]]));
      else if(i===6)page.add(34,heads(['合计','因公出国（境）费','公务用车购置及\n运行维护费小计','公务用车购置费','公务用车运行维护费','公务接待费'].map(k=>[k,2])));
      else page.add(20,heads([[i===5?'经济分类科目编码':'功能分类科目编码',i===5?2:3],['项目及金额',columns.length-(i===5?2:3)]])
        .map((x,j)=>j?x:{...x,size:i===5?7:8}));
      const headers=t.headers.map((s,j)=>i===6 ? j%2?'决算数':'预算数':s);
      const labels=headers.map((s,j)=>wrap(s,Math.max(2,Math.floor(columns[j]*.49))));
      page.add(Math.max(...labels.map(v=>v.length))*14+6,heads(labels.map(v=>[v.join('\n'),1])));
    };
    const rows=t.rows.map(row=>{
      const cells=row.map((s,j)=>{
        const isName = i===0||i===3 ? j===0||j===2 : i===6?false:j===(i===5?2:3);
        const code = i!==0&&i!==3&&i!==6&&j<(i===5?2:3);
        const n=code||isName||!s.trim()?null:hundredths(s);
        if(n==null && !isName && !code && s.trim())bad('金额不是万元两位小数。',{table:t.code,column:j+1});
        const size = n==null ? 9 : Math.min(9,Math.floor(columns[j]*4.75/measure(display(n))));
        if (size<7) bad('金额超过版面可容纳宽度。',{table:t.code,column:j+1});
        const text=isName?wrap(s,Math.floor(columns[j]*.49)).join('\n'):n!=null ? display(n) : s;
        return {text,size,align:code?'center':isName?'left':'right',boxed:true,bold:/^(合计|总计|本年[收支][入出]合计|人员经费合计|公用经费合计)$/.test(s)};
      });
      return {cells,h:Math.max(...cells.map(c=>c.text.split('\n').length))*14+6};
    });
    const notes=t.note ? wrap(t.note,wide?66:43):[];
    let remaining=sum(rows.map(r=>r.h))+notes.length*19;
    let page=newPage(t.code,columns);
    header(page,false);
    for(const [j,r] of rows.entries()){
      const tail=rows.length-j<=3;
      if (page.left()<r.h || (tail && page.left()<remaining && remaining<250)) {
        page.end();page=newPage(t.code,columns);header(page,true);
      }
      if(page.left()<r.h) bad('科目名称过长，不能完整显示。',{code:t.code,row:j+1});
      page.add(r.h,r.cells);
      remaining-=r.h;
    }
    for(const line of notes)page.full(line,19,{size:10});
    page.end();
  }
  narrative('notes',parts[2],notes);
  narrative('glossary',parts[3],[{paragraphs:glossary}]);
  return {book,pages,mark};
}

async function preflightFinalPdf(bytes,pages) {
  if (!bytes.subarray(0,5).equals(Buffer.from('%PDF-')) || !bytes.subarray(-2048).includes('%%EOF')) bad('未生成有效决算 PDF。');
  const {PDFParse}=require('pdf-parse');
  const p=new PDFParse({data:Uint8Array.from(bytes)});
  try {
    const doc=await p.load();
    if (doc.numPages!==pages.length) bad('生成的报告缺页或发生意外分页。',{expected:pages.length,actual:doc.numPages});
    for (const [i,plan] of pages.entries()) {
      const page=await doc.getPage(i+1), v=page.getViewport({scale:1});
      const detail={page:i+1,part:plan.kind};
      if (Math.abs(v.width-(plan.landscape?842:595))>2 || Math.abs(v.height-(plan.landscape?595:842))>2) bad('决算报告纸张大小或方向错误。',detail);
      const text=await page.getTextContent(), pieces=text.items.filter(x=>x.str?.trim());
      for (const x of pieces) {
        const [a,b]=v.convertToViewportPoint(x.transform[4],x.transform[5]);
        if (a<8 || b-x.height<5 || a+x.width>v.width-8 || b>v.height-5 || x.height<5.5) bad('文字越界或打印字号过小。',detail);
      }
      // Calc paints simple and rich text in separate passes. Sorting the
      // whole page by paint order corrupts rows; a bag of words loses swaps.
      // Rebuild each cell using the planned coordinates (A4, 0.62 in top,
      // centred print area), calibrated to the rendered footer baseline.
      const top=0.62*72, last=plan.boxes.at(-1);
      const positioned=pieces.map(x=>{
        const [l,b]=v.convertToViewportPoint(x.transform[4],x.transform[5]);
        return {x:l+x.width/2,y:b-x.height*.36,str:x.str};
      });
      if(!positioned.length)bad('报告含空白页。',detail);
      const scale=(Math.max(...positioned.map(q=>q.y))-top)/((last.top+last.bottom)/2);
      if(scale<0.85 || scale>1.03)bad('页内缩放异常。',detail);
      const actual=plan.boxes.map(()=>[]);
      for(const q of positioned){
        const y=(q.y-top)/scale, x=(q.x-v.width/2)/(5.425*scale);
        const j=plan.boxes.findIndex(box=>y>=box.top && y<box.bottom && x>=box.start && x<box.stop);
        if(j<0)bad('文字超出预定单元格范围。',{...detail,x,y});
        actual[j].push(q);
      }
      for(const [j,box] of plan.boxes.entries()){
        const got=normalize(actual[j].sort((a,b)=>Math.abs(a.y-b.y)>3?a.y-b.y:a.x-b.x).map(q=>q.str).join(''));
        const expected=normalize(box.text);
        if (!got || /�|#{3}|#REF!|#DIV\/0!|#VALUE!/.test(got) || got!==expected) {
          bad('决算逐格回读与原表、说明或页码不一致。',{...detail,position:j+1,expectedLength:expected.length,actualLength:got.length});
        }
      }
    }
  } finally {await p.destroy();}
}

async function renderFinalPdf(canonical,supplements={},opts={}) {
  const model=describeFinal(canonical,supplements);
  if (opts.digest && opts.digest!==model.digest) bad('数据版本已变化，请先刷新。');
  if (!opts.preview && !opts.testOnly && model.marked) bad('检测到测试填报，不能作为客户报告导出。');
  if (!opts.preview && model.issues.some(x=>x.level==='error')) bad('决算数据未通过校验，不得导出。',model.issues);
  if (model.issues.some(x=>['FINAL_YEAR','FINAL_SCOPE','FINAL_INPUT','FINAL_TABLE','FINAL_PLACEHOLDER'].includes(x.code))) bad('原表或报告身份未通过核验。',model.issues);
  const {book,pages}=layout(model,opts);
  const parent=path.resolve(process.env.SOFFICE_TEMP_DIR || os.tmpdir());
  await fs.mkdir(parent,{recursive:true});
  const work=await fs.mkdtemp(path.join(parent,'final-'));
  try {
    const filename=path.join(work,'final.xlsx');
    await book.xlsx.writeFile(filename);
    await execFile(process.env.SOFFICE_PATH||'soffice',[
      '-env:UserInstallation='+pathToFileURL(path.join(work,'profile')).href,
      '--headless','--norestore','--convert-to','pdf:calc_pdf_Export','--outdir',work,filename
    ],{timeout:120000,killSignal:'SIGKILL',env:{...process.env,TEMP:work,TMP:work,TMPDIR:work}});
    const bytes=await fs.readFile(path.join(work,'final.pdf'));
    await preflightFinalPdf(bytes,pages);
    return bytes;
  } catch (err) {
    if (err instanceof AppError)throw err;
    throw new AppError({code:'FINAL_CONVERSION_FAILED',statusCode:500,message:'决算 PDF 生成或核验失败，请检查 LibreOffice、中文字体和 PDF 读取组件。',details:{reason:err.code||err.name}});
  } finally {await fs.rm(work,{recursive:true,force:true});}
}

module.exports={describeFinal,renderFinalPdf,preflightFinalPdf,layout};
