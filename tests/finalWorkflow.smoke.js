// Opt-in. Run only in a fresh test database after migrations and building UI
// with VITE_API_BASE_URL=/. Source names are deliberately NOT sent to the API.
// The supplements below are simulations; every resulting page is watermarked.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { chromium } = require('playwright');
const database = new URL(process.env.TEST_DATABASE_URL);
assert.equal(process.env.NODE_ENV, 'test');
assert.equal(process.env.ISOLATED_FINAL_SMOKE, 'yes');
assert.equal(process.env.FINAL_ENABLED, 'true');
assert.ok(!process.env.DATABASE_URL && !process.env.APP_DATABASE_URL);
assert.ok(['localhost','127.0.0.1'].includes(database.hostname) && database.pathname.endsWith('_test'));
process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
process.env.REQUEST_LOG = 'off';
const db = require('../src/db');
const { parseFinalWorkbook } = require('../src/services/finalMapping');
const { mockFinalSupplements } = require('./support/finalSynthetic');
const { hashPassword } = require('../src/auth/password');
const x = process.env.X_FINAL_DIR;
const proof = process.env.FINAL_EVIDENCE_PATH;
const evidence = JSON.parse(fs.readFileSync(proof, 'utf8'));
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const tag = crypto.randomUUID().slice(0,8);
const one = async (q, v) => (await db.query(q,v)).rows[0];
const users = new Map();
const subjects = new Map();
const diagnostics = [];
const tmp = process.env.FINAL_TEST_OUTPUT;
if (tmp) {
  assert.ok(path.isAbsolute(tmp));
  fs.mkdirSync(tmp, { recursive:true, mode:0o700 });
}

async function account(row) {
  const { departmentName, unitName, caliber } = row;
  const add = async (key, fn) => {
    if (!subjects.has(key)) subjects.set(key, (await fn()).id);
    return subjects.get(key);
  };
  const dept = await add('d'+departmentName, () => one('INSERT INTO org_department(code,name) VALUES ($1,$2) RETURNING id',
    [tag+subjects.size, departmentName]));
  const unit = caliber==='unit' ? await add('u'+unitName, () =>
    one('INSERT INTO org_unit(department_id,code,name) VALUES ($1,$2,$3) RETURNING id', [dept,tag+subjects.size,unitName])) : null;
  if (users.has(unit || dept)) return users.get(unit || dept);
  const email = tag+users.size+'@example.invalid';
  const password = crypto.randomUUID();
  const { id } = await one(`INSERT INTO users(email,password_hash,department_id,unit_id,can_create_budget,can_create_final)
    VALUES ($1,$2,$3,$4,false,true) RETURNING id`, [email, await hashPassword(password), dept, unit]);
  await db.query("INSERT INTO user_roles(user_id,role_id) SELECT $1,id FROM roles WHERE name='reporter'", [id]);
  if (!unit) await db.query('INSERT INTO final_department_grant(user_id,department_id) VALUES ($1,$2)', [id,dept]);
  const result = { id, email, password, subject: unit || dept };
  users.set(result.subject,result);
  return result;
}

async function run(browser, origin, file) {
  const bytes = fs.readFileSync(path.join(x,file));
  const hash = sha(bytes);
  const raw = await parseFinalWorkbook(bytes, { evidence:evidence[hash] });
  const label = raw.scope+'-'+raw.year;
  assert.ok(raw.year && raw.amountUnit && !raw.confirmations.length);
  assert.equal(raw.tables.length,9);
  const actor = await account(raw);
  const page = await browser.newPage({ viewport:{width:1360,height:940},acceptDownloads:true });
  page.setDefaultTimeout(25000);
  await page.route('**/*', route => {
    const url = route.request().url();
    if (url.startsWith(origin+'/') || url.startsWith('blob:') || url.startsWith('data:')) return route.continue();
    return route.abort();
  });
  page.on('pageerror', e => diagnostics.push(e.message));
  page.on('response', async r => {
    if (r.status()>=400 && r.url().includes('/api/final')) diagnostics.push([r.status(),r.url(),(await r.text().catch(()=>'')).slice(0,450)]);
  });
  const button = name => page.getByRole('button',{name,exact:true});
  const wait = (method, pattern) => page.waitForResponse(r => r.request().method()===method && pattern.test(new URL(r.url()).pathname), {timeout:160000});
  const getData = async promise => {
    const r = await promise;
    if (!r.ok()) throw Error(r.status()+' '+(await r.text()).slice(0,750));
    return r.json();
  };
  const preview = async () => {
    const built = wait('POST', /\/preview$/);
    const opened = wait('GET', /\/preview\/[0-9a-f-]+$/);
    opened.catch(()=>{});
    await button('预览 PDF').click();
    const snapshot = await getData(built);
    const pdf = await (await opened).body();
    assert.equal(sha(pdf),snapshot.pdf_sha);
    await page.getByTitle('决算报告 PDF 预览').waitFor();
    return snapshot;
  };
  const fill = async (changes) => {
    await page.locator('details:has([data-field])').evaluateAll(els => els.forEach(d=>{d.open=true;}));
    for (const [key,value] of Object.entries(changes)) await page.locator('[data-field="'+key+'"]').fill(String(value));
  };
  const read = () => wait('GET', /\/api\/final\/drafts\/[0-9a-f-]+$/);
  try {
    console.log('START', label);
    await page.goto(origin+'/login');
    await page.locator('#username').fill(actor.email);
    await page.locator('#password').fill(actor.password);
    await button('登录').click();
    await page.getByRole('link',{name:'决算填报'}).click();
    if (raw.scope === 'unit') delete process.env.FINAL_EVIDENCE_PATH;
    await page.getByLabel('填报主体',{exact:true}).selectOption(actor.subject);
    await page.locator('input[type=file]').setInputFiles({
      name:'错名（2099）.xlsx', mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer:bytes
    });
    const imported = read();
    await button('导入并核对').click();
    let detail = await getData(imported);
    if (raw.scope === 'unit') {
      assert.equal(detail.pending,true);
      assert.equal(await button('预览 PDF').count(),0);
      process.env.FINAL_EVIDENCE_PATH=proof;
      const verified = read();
      await button('重新核对佐证').click();
      detail = await getData(verified);
    }
    assert.equal(detail.year,raw.year);
    assert.equal(detail.scope,raw.scope);
    assert.equal(detail.ready,false);
    assert.equal(detail.source_sha,hash);
    assert.equal(detail.tables.length,9);
    assert.deepEqual(detail.supplements,{});
    if (raw.scope==='unit') {
      assert.equal((await preview()).ready,false);
      assert.equal(await button('确认并导出 PDF').count(),0);
    }
    const values = mockFinalSupplements(raw);
    await fill(values);
    const saved = read();
    await button('保存并核对').click();
    const complete = await getData(saved);
    assert.equal(complete.ready,true,JSON.stringify(complete.issues.filter(i=>i.level==='error').slice(0,6)));
    assert.ok(Object.values(complete.supplements).includes('0'));
    await button('我的决算').click();
    await page.reload();
    const reopened = read();
    await page.getByRole('button').filter({hasText:hash.slice(0,12)}).click();
    const persisted = await getData(reopened);
    assert.deepEqual(persisted.supplements,complete.supplements);
    const snapshot = await preview();
    assert.equal(snapshot.ready,true);
    await page.getByRole('checkbox',{name:/已核对主体/}).check();
    const confirmed = wait('POST', /\/confirm$/);
    const download = page.waitForEvent('download');
    await button('确认并导出 PDF').click();
    const version = await getData(confirmed);
    const pdf = fs.readFileSync(await (await download).path());
    assert.equal(sha(pdf),snapshot.pdf_sha);
    assert.equal(sha(pdf),version.pdf_sha);
    const again = page.waitForEvent('download');
    await button('下载 PDF').click();
    assert.deepEqual(fs.readFileSync(await (await again).path()),pdf);
    if (tmp) {
      fs.writeFileSync(path.join(tmp,label+'-TEST.pdf'),pdf,{mode:0o600});
      await page.screenshot({ path:path.join(tmp,label+'.png') });
    }
    const proofRow = { label, source:hash, amountUnit:raw.amountUnit, fields:detail.fields.length, sha256:sha(pdf),
      bytes:pdf.length, draft:detail.id, version:version.id, owner:actor.id };
    console.log('PASSED', JSON.stringify(proofRow));
    return proofRow;
  } catch (e) {
    if (tmp) await page.screenshot({path:path.join(tmp,label+'-error.png')}).catch(()=>{});
    throw e;
  } finally {
    process.env.FINAL_EVIDENCE_PATH=proof;
    await page.close();
  }
}

async function main() {
  assert.ok((await one('SELECT current_database() AS n')).n.endsWith('_test'));
  const app = express();
  const server = app.listen(0,'127.0.0.1');
  await require('node:events').once(server,'listening');
  let browser;
  try {
    const origin='http://127.0.0.1:'+server.address().port;
    process.env.CORS_ORIGINS=origin;
    const backend=require('../src/app');
    const dist=path.resolve(__dirname,'../ui/dist');
    app.use((req,res,next) => req.path.startsWith('/api/') ? backend(req,res) : next());
    app.use(express.static(dist));
    app.get('*',(req,res)=>res.sendFile(path.join(dist,'index.html')));
    browser=await chromium.launch({ headless:true, executablePath:process.env.CHROME_PATH || undefined });
    const results=[];
    for (const file of fs.readdirSync(x).filter(f=>f.endsWith('.xlsx')).sort()) {
      results.push(await run(browser,origin,file));
    }
    assert.deepEqual(results.map(r=>r.label).sort(), ['department-2023','department-2024','headquarters-2022','unit-2023']);
    assert.deepEqual(diagnostics,[]);
    if (tmp) fs.writeFileSync(path.join(tmp,'test-results.json'),JSON.stringify(results,null,2));
  } finally {
    await browser?.close();
    server.close();
  }
}
main().catch(e=>{ console.error(e,diagnostics); process.exitCode=1; }).finally(()=>db.pool.end());
