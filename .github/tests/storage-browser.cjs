const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
const path=require('node:path');
const {chromium}=require('playwright');

const root=path.resolve(__dirname,'../..');
const mainKey='smartScheduleDataV1';
const beforeKey='smartScheduleDataBackupV1';
const markerKey='smartScheduleHasDataEverV1';
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css','.svg':'image/svg+xml','.webmanifest':'application/manifest+json'};
const server=http.createServer(async(req,res)=>{
  try{
    const name=path.basename(new URL(req.url,'http://localhost').pathname);
    if(!name||name.startsWith('.'))throw new Error('not an app asset');
    const file=await fs.readFile(path.resolve(root,name));
    res.setHeader('Content-Type',mime[path.extname(name)]||'application/octet-stream');
    res.end(file);
  }catch{res.writeHead(404).end();}
});
const gotoApp=async(page,url)=>{
  await page.goto(url);
  await page.waitForFunction(()=>Boolean(document.querySelector('#todayLabel')?.textContent.trim() && document.querySelector('#todayTasks')?.children.length));
};
const waitIdle=page=>page.waitForFunction(()=>!!navigator.serviceWorker?.controller);
async function add(page,title,{dialogExpected=false}={}){
  await page.locator('#addTaskBtn').click();
  await page.locator('#title').fill(title);
  await page.locator('#taskDialog').getByRole('button',{name:'保存',exact:true}).click();
  await page.locator('#taskDialog').waitFor({state:dialogExpected?'visible':'hidden'});
}
async function info(page){
  return page.evaluate(({mainKey,beforeKey})=>({
    main:JSON.parse(localStorage.getItem(mainKey)),
    before:JSON.parse(localStorage.getItem(beforeKey))
  }),{mainKey,beforeKey});
}
(async()=>{
  await new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',resolve).on('error',reject));
  let browser;
  try{
    browser=await chromium.launch(process.env.SS_CHROME_PATH?{executablePath:process.env.SS_CHROME_PATH}:{channel:'chrome'});
    const ctx=await browser.newContext({timezoneId:'Asia/Tokyo'});
    const errors=[];
    ctx.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
    const url='http://127.0.0.1:'+server.address().port+'/smart-schedule-v3.html';
    const a=await ctx.newPage();
    await gotoApp(a,url); await waitIdle(a);
    await add(a,'検証：最後の1件');
    const b=await ctx.newPage();
    await gotoApp(b,url); await waitIdle(b);
    await a.getByRole('button',{name:'タスク一覧',exact:true}).click();
    await a.locator('#view-tasks').getByRole('button',{name:'編集',exact:true}).click();
    a.once('dialog',d=>d.accept());
    await a.locator('#deleteTaskBtn').click();
    await a.locator('#taskDialog').waitFor({state:'hidden'});
    await b.locator('#dataSafetyBanner').filter({hasText:'別の画面'}).waitFor({state:'visible'});
    b.once('dialog',async d=>{assert.match(d.message(),/別の画面/);await d.accept();});
    await add(b,'検証：この変更は上書きしない',{dialogExpected:true});
    assert.deepEqual((await info(a)).main.tasks,[]);
    assert.equal((await info(a)).before.tasks[0].title,'検証：最後の1件');
    await a.reload(); await waitIdle(a);
    assert.deepEqual((await info(a)).main.tasks,[]);
    await b.reload(); await waitIdle(b);
    await add(b,'検証：再読込してから保存');
    assert.equal((await info(b)).main.tasks[0].title,'検証：再読込してから保存');
    await b.getByRole('button',{name:'使い方',exact:true}).click();
    await b.getByText('更新：2026年12月20日 ／ app-v71',{exact:true}).waitFor();
    await ctx.setOffline(true);
    await b.reload(); await waitIdle(b);
    assert.equal((await info(b)).main.tasks[0].title,'検証：再読込してから保存');
    assert.equal(await b.locator('script[src="./app-v71.js"]').count(),1);
    await ctx.close();

    const recovery=await browser.newContext();
    recovery.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
    await recovery.addInitScript(({mainKey,beforeKey,markerKey,origin})=>{
      if(location.origin!==origin||sessionStorage.getItem('seeded'))return;
      sessionStorage.setItem('seeded','yes');
      localStorage.setItem(mainKey,'{broken');
      localStorage.setItem(markerKey,'1');
      localStorage.setItem(beforeKey,JSON.stringify({tasks:[{id:'dummy',title:'検証：復旧'}],memoNotes:[]}));
    },{mainKey,beforeKey,markerKey,origin:new URL(url).origin});
    const r=await recovery.newPage(); await gotoApp(r,url);
    await r.locator('#dataSafetyBanner').filter({hasText:'自動復旧しました'}).waitFor();
    assert.equal((await info(r)).main.tasks[0].title,'検証：復旧');
    await r.getByRole('button',{name:'設定',exact:true}).click();
    const importJson=async(raw,message)=>{
      const result=r.waitForEvent('dialog',{timeout:5000});
      const selecting=r.locator('#importInput').setInputFiles({name:'dummy.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))});
      const modal=await result;
      const actual=modal.message();
      await modal.accept();
      await selecting;
      assert.match(actual,message);
      await r.locator('#importInput').setInputFiles([]);
    };
    await importJson({tasks:[],memoNotes:[]},/0件のファイルでは/);
    assert.equal((await info(r)).main.tasks[0].title,'検証：復旧');
    await importJson({tasks:[{id:'imported',title:'検証：旧形式のJSON'}],memoNotes:[]},/バックアップを読み込みました/);
    assert.equal((await info(r)).main.tasks[0].title,'検証：旧形式のJSON');
    assert.deepEqual(errors,[]);
    console.log('Browser checks passed: last-item deletion, stale-tab block, reload and save, offline v71, legacy snapshot recovery and JSON import.');
    await recovery.close();
  }finally{
    await browser?.close();
    await new Promise(resolve=>server.close(resolve));
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
