const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'../..');
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css','.svg':'image/svg+xml','.webmanifest':'application/manifest+json'};
const mainKey='smartScheduleDataV1';
const server=http.createServer(async(req,res)=>{
  try{
    const name=path.basename(new URL(req.url,'http://localhost').pathname);
    if(!name||name.startsWith('.'))throw new Error('not an app asset');
    const body=await fs.readFile(path.resolve(root,name));
    res.setHeader('Content-Type',mime[path.extname(name)]||'application/octet-stream');
    res.end(body);
  }catch{res.writeHead(404).end();}
});
const task=(id,title,fields={})=>({
  id,title,notes:'検証用メモ',duration:30,remainingMinutes:30,importance:3,mode:'date',
  startDate:'2026-12-04',recurrence:'none',weekdays:[],completionDates:[],status:'open',...fields
});
(async()=>{
  await new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',resolve).on('error',reject));
  let browser;
  try{
    browser=await chromium.launch(process.env.SS_CHROME_PATH?{executablePath:process.env.SS_CHROME_PATH}:{channel:'chrome'});
    const ctx=await browser.newContext({timezoneId:'Asia/Tokyo'});
    const url='http://127.0.0.1:'+server.address().port+'/smart-schedule-v3.html';
    const tasks=[
      task('late','期限を過ぎた教材',{deadline:'2026-11-30T17:00'}),
      task('first','締切が早い原稿',{deadline:'2026-12-04T08:00'}),
      task('second','締切が遅い原稿',{deadline:'2026-12-04T21:00'}),
      task('range','締切欄が空の期間',{mode:'range',endDate:'2026-12-04'}),
      task('date','締切欄が空の実施日'),
      task('finished','完了済みの教材',{deadline:'2026-12-04T15:00',status:'done',remainingMinutes:0}),
      task('other-week','翌週の教材',{deadline:'2026-12-09T20:00'})
    ];
    await ctx.addInitScript(({origin,key,tasks})=>{
      if(location.origin!==origin||localStorage.getItem(key))return;
      localStorage.setItem(key,JSON.stringify({tasks,memoNotes:[]}));
    },{origin:new URL(url).origin,key:mainKey,tasks});
    const page=await ctx.newPage(),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.clock.setFixedTime(new Date('2026-12-04T12:00:00+09:00'));
    await page.goto(url);
    await page.waitForFunction(()=>Boolean(document.querySelector('#todayLabel')?.textContent.trim()));
    await page.waitForFunction(()=>!!navigator.serviceWorker?.controller);
    const snapshot=()=>page.evaluate(key=>localStorage.getItem(key),mainKey);
    const before=await snapshot();
    const button=name=>page.getByRole('button',{name,exact:true});
    await button('締切').click();
    const board=page.locator('#view-deadlines'),grid=page.locator('#deadlineGrid');
    const overdue=page.locator('#deadlineOverdueList'),detail=page.locator('#deadlineDayDetail');
    const period=page.locator('#deadlinePeriod');
    await board.getByRole('heading',{name:'期限切れ 1件',exact:true}).waitFor();
    assert.match(await overdue.innerText(),/期限を過ぎた教材/);
    assert.deepEqual(await grid.getByRole('heading').allTextContents(),['月 11/30','火 12/1','水 12/2','木 12/3','金 12/4','土 12/5','日 12/6']);
    const weekText=await grid.innerText();
    assert(weekText.indexOf('締切が早い原稿')<weekText.indexOf('締切が遅い原稿')&&weekText.includes('締切が早い原稿'));
    assert.doesNotMatch(weekText,/締切欄が空|完了済み|翌週/);
    await button('次の週').click();
    assert.match(await grid.innerText(),/翌週の教材/);
    await button('今日に戻る').click();
    await button('月').click();
    assert.equal(await period.innerText(),'2026年12月');
    await button('2026年12月4日 2件').click();
    assert.match(await detail.innerText(),/締切が早い原稿[\s\S]*締切が遅い原稿/);
    await button('2026年12月5日 0件').click();
    assert.match(await detail.innerText(),/締切のある未完了タスクはありません/);
    await button('次の月').click();
    assert.equal(await period.innerText(),'2027年1月');
    await button('前の月').click();
    assert.equal(await period.innerText(),'2026年12月');
    await button('今日に戻る').click();
    assert.equal(await snapshot(),before,'navigating the read-only calendar must not save');
    await detail.getByRole('button',{name:/締切が早い原稿/}).click();
    const modal=page.locator('#taskDialog');
    await modal.waitFor({state:'visible'});
    assert.equal(await modal.locator('#notes').inputValue(),'検証用メモ');
    await modal.locator('#deadline').fill('2026-12-05T08:00');
    await modal.getByRole('button',{name:'保存',exact:true}).click();
    await modal.waitFor({state:'hidden'});
    await button('2026年12月4日 1件').waitFor();
    await button('2026年12月5日 1件').click();
    assert.match(await detail.innerText(),/締切が早い原稿/);
    await button('使い方').click();
    await page.getByText('5. 締切一覧（週・月）',{exact:true}).click();
    await page.getByText(/昨日以前の締切は上部/).waitFor();
    await ctx.setOffline(true);
    await page.reload();
    await button('締切').click();
    await grid.getByRole('heading',{name:'土 12/5'}).waitFor();
    assert.match(await grid.innerText(),/締切が早い原稿/);
    assert.deepEqual(errors,[]);
    console.log('Deadline browser checks passed: filtering, week/month, overdue, task edit, no save on navigation, cached offline view.');
    await ctx.close();
  }finally{
    await browser?.close();
    await new Promise(resolve=>server.close(resolve));
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
