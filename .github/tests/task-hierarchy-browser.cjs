const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'../..');
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css','.svg':'image/svg+xml','.webmanifest':'application/manifest+json'};
const KEY='smartScheduleDataV1',BK='smartScheduleDataBackupV1';
const server=http.createServer(async(req,res)=>{
  try{
    const name=path.basename(new URL(req.url,'http://localhost').pathname);
    if(!name||name.startsWith('.'))throw Error('not an asset');
    const body=await fs.readFile(path.join(root,name));
    res.setHeader('Content-Type',mime[path.extname(name)]||'application/octet-stream');
    res.end(body);
  }catch{res.writeHead(404).end();}
});
const old={tasks:[{id:'old',title:'従来の通常タスク',duration:30,remainingMinutes:30,recurrence:'none',mode:'auto',status:'open'},
  {id:'repeat',title:'従来の定期タスク',duration:30,remainingMinutes:30,recurrence:'daily',mode:'auto',status:'open'}],
  memoNotes:[{id:'memo',text:'残しておく旧形式の付箋',color:'green',x:20,y:20,w:200,h:100,z:1}]};
(async()=>{
  await new Promise((res,rej)=>server.listen(0,'127.0.0.1',res).on('error',rej));
  let browser;
  try{
    browser=await chromium.launch(process.env.SS_CHROME_PATH?{executablePath:process.env.SS_CHROME_PATH}:{channel:'chrome'});
    const ctx=await browser.newContext({timezoneId:'Asia/Tokyo',acceptDownloads:true});
    const page=await ctx.newPage();
    const errors=[];page.on('pageerror',e=>errors.push(String(e)));
    const url='http://127.0.0.1:'+server.address().port+'/smart-schedule-v3.html';
    await page.goto(url);
    await page.waitForFunction(()=>!!navigator.serviceWorker?.controller);
    const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true});
    const data=(key=KEY)=>page.evaluate(k=>JSON.parse(localStorage.getItem(k)),key);
    const find=(rows,title)=>rows.tasks.find(t=>t.title===title);
    const groupDialog=page.locator('#taskGroupDialog'),taskDialog=page.locator('#taskDialog');
    const today=await page.evaluate(()=>todayKey());
    const tasks=()=>button('タスク一覧').click();
    const row=name=>page.locator('[data-group-row]').filter({has:page.getByText(name,{exact:true})});
    const card=name=>page.locator('#allTasks .task-card').filter({has:page.getByText(name,{exact:true})});
    const importBackup=async bytes=>{
      await button('設定').click();
      const pending=page.waitForEvent('dialog');
      const action=page.locator('#importInput').setInputFiles({name:'dummy.json',mimeType:'application/json',buffer:bytes});
      const dialog=await pending;
      assert.match(dialog.message(),/バックアップを読み込みました/);
      await dialog.accept();await action;
      await page.locator('#importInput').setInputFiles([]);
    };
    const group=async(title,parent='',deadline='')=>{
      await button('＋ グループ追加').click();
      await page.locator('#taskGroupName').fill(title);
      if(parent)await page.locator('#taskGroupParent').selectOption(parent);
      if(deadline)await page.locator('#taskGroupDeadline').fill(deadline);
      await button('保存',groupDialog).click();
      await groupDialog.waitFor({state:'hidden'});
      return find(await data(),title).id;
    };
    const leaf=async(groupName,title,duration,deadline='')=>{
      await button('子タスク追加',row(groupName)).click();
      await page.locator('#title').fill(title);
      await page.locator('#duration').fill(String(duration));
      if(deadline)await page.locator('#deadline').fill(deadline);
      await button('保存',taskDialog).click();
      await taskDialog.waitFor({state:'hidden'});
      return find(await data(),title).id;
    };
    const openLeaf=async name=>button('編集',card(name)).click();
    await importBackup(Buffer.from(JSON.stringify(old)));
    await tasks();
    await card(old.tasks[0].title).waitFor();
    const a=await group('冬期講習準備','',today+'T23:00');
    const b=await group('中2数学',a);
    const c=await group('教材作成',b);
    const d=await group('第1回分',c);
    const workId=await leaf('第1回分','問題作成',180,today+'T21:00');
    await leaf('第1回分','解答作成',60);
    await leaf('第1回分','印刷',30);
    assert.equal(find(await data(),'問題作成').parentTaskId,d);
    assert.match(await row('冬期講習準備').innerText(),/0%/);
    await row('冬期講習準備').locator('[data-toggle-group]').click();
    assert.equal(await row('第1回分').count(),0);
    await row('冬期講習準備').locator('[data-toggle-group]').click();
    await row('第1回分').waitFor();

    // The edit dialog reveals the actual parent before opening detailed settings.
    const parentPath=taskDialog.locator('#taskParentSummary');
    const detailSettings=taskDialog.locator('details.task-details');
    const storedBeforePath=await data();
    await button('今日',page).click();
    await page.locator('[data-tray-task="'+workId+'"]').click();
    await parentPath.waitFor();
    assert.equal(await parentPath.innerText(),'親グループ：冬期講習準備 › 中2数学 › 教材作成 › 第1回分');
    assert.equal(await detailSettings.evaluate(el=>el.open),false);
    await button('キャンセル',taskDialog).click();
    assert.deepEqual(await data(),storedBeforePath);
    await page.evaluate(id=>{moveTaskTo(id,14*60)},workId);
    await page.locator('.planner-detail-button[data-edit="'+workId+'"]').click();
    assert.equal(await parentPath.innerText(),'親グループ：冬期講習準備 › 中2数学 › 教材作成 › 第1回分');
    await button('キャンセル',taskDialog).click();
    // Return the dummy task to the tray so following hierarchy checks are unchanged.
    await page.locator('[data-auto="'+workId+'"]').click();
    await tasks();
    await openLeaf(old.tasks[0].title);
    assert.equal(await parentPath.isVisible(),false);
    await button('キャンセル',taskDialog).click();

    await button('編集',row('冬期講習準備')).click();
    assert.equal(await button('削除',groupDialog).isDisabled(),true);
    assert.deepEqual(await page.locator('#taskGroupParent option').evaluateAll(items=>items.map(x=>x.value)),['']);
    await button('キャンセル',groupDialog).click();
    const elsewhere=await group('単独グループ');
    await button('編集',row('第1回分')).click();
    await page.locator('#taskGroupParent').selectOption(elsewhere);
    await button('保存',groupDialog).click();
    await groupDialog.waitFor({state:'hidden'});
    assert.equal(find(await data(),'第1回分').parentTaskId,elsewhere);
    assert.equal(find(await data(),'問題作成').parentTaskId,d);
    await button('編集',row('第1回分')).click();
    await page.locator('#taskGroupParent').selectOption(c);
    await button('保存',groupDialog).click();
    await groupDialog.waitFor({state:'hidden'});
    await button('編集',row('単独グループ')).click();
    assert.equal(await button('削除',groupDialog).isDisabled(),false);
    page.once('dialog',d=>d.accept());
    await button('削除',groupDialog).click();
    await groupDialog.waitFor({state:'hidden'});
    assert.equal(find(await data(),'単独グループ'),undefined);

    await button('子タスク追加',row('第1回分')).click();
    await page.locator('#title').fill('グループに入れない定期タスク');
    await taskDialog.locator('details summary').click();
    await page.locator('#recurrence').selectOption('daily');
    const rejection=page.waitForEvent('dialog');
    const submit=button('保存',taskDialog).click();
    const notice=await rejection;
    assert.match(notice.message(),/繰り返しタスクはグループに入れられません/);
    await notice.accept();await submit;
    assert.equal(find(await data(),'グループに入れない定期タスク'),undefined);
    await button('キャンセル',taskDialog).click();

    await button('今日').click();
    assert.equal(await page.evaluate(()=>validTasks().some(t=>t.taskKind==='group')),false);
    await page.evaluate(id=>moveTaskTo(id,13*60),workId);
    const placement=page.locator('[data-planner-task="'+workId+'"]');
    await placement.waitFor();
    await button('今日はOK',placement).click();
    assert.equal(find(await data(),'問題作成').recordedWorkMinutes,0);
    await tasks();
    await openLeaf('問題作成');
    await page.locator('#workTimeInput').fill('60');
    await button('作業時間を記録',taskDialog).click();
    assert.equal(find(await data(),'問題作成').remainingMinutes,120);
    await page.locator('#duration').fill('240');
    await button('保存',taskDialog).click();
    assert.equal(find(await data(),'問題作成').recordedWorkMinutes,60);
    assert.equal(find(await data(),'問題作成').remainingMinutes,180);
    assert.match(await row('冬期講習準備').innerText(),/18%/);
    await openLeaf('問題作成');
    await page.locator('#duration').fill('30');
    await button('保存',taskDialog).click();
    const waiting=find(await data(),'問題作成');
    assert.equal(waiting.recordedWorkMinutes,60);
    assert.equal(waiting.remainingMinutes,0);
    assert.equal(waiting.status,'open');
    assert.match(await row('冬期講習準備').innerText(),/40%/);

    await button('締切').click();
    await page.locator('#deadlineGrid').getByText('冬期講習準備',{exact:true}).click();
    await groupDialog.waitFor();
    await button('キャンセル',groupDialog).click();
    await page.locator('#deadlineGrid').getByText('問題作成',{exact:true}).click();
    await taskDialog.waitFor();
    assert.equal(await taskDialog.getByRole('button',{name:'完了',exact:true}).isVisible(),true);
    assert.equal(await page.locator('#deadlineGrid').getByText('解答作成',{exact:true}).count(),0);
    page.once('dialog',d=>d.accept());
    await button('完了',taskDialog).click();
    await taskDialog.waitFor({state:'hidden'});
    assert.equal(find(await data(),'問題作成').status,'done');
    assert.equal(await page.locator('#deadlineGrid').getByText('問題作成',{exact:true}).count(),0);
    assert.equal(await page.locator('#deadlineGrid').getByText('冬期講習準備',{exact:true}).count(),1);
    await button('今日').click();
    await placement.waitFor();
    await placement.locator('[data-undo-done]').click();
    assert.equal(find(await data(),'問題作成').status,'open');
    assert.equal(find(await data(),'問題作成').recordedWorkMinutes,60);

    // Both features must coexist in the same export, not just pass independent checks.
    const memo=page.locator('[data-memo-id="memo"] .memo-note-text');
    await page.locator('[data-memo-id="memo"]').getByRole('button',{name:'編集',exact:true}).click();
    const modal=page.locator('#memoDialog');
    await modal.locator('#memoRichText').evaluate(el=>{
      const text=el.firstChild,range=document.createRange();
      range.setStart(text,0);range.setEnd(text,3);
      const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
    });
    const memoBar=modal.getByRole('group',{name:'付箋の文字装飾'});
    await button('太字',memoBar).click();
    await button('保存',modal).click();
    await memoBar.waitFor({state:'hidden'});
    await button('設定').click();
    const downloading=page.waitForEvent('download');
    await button('バックアップをダウンロード').click();
    const bytes=await fs.readFile(await (await downloading).path());
    const expected=JSON.parse(bytes);
    assert.deepEqual(find(expected,old.tasks[0].title),old.tasks[0]);
    assert.deepEqual(find(expected,old.tasks[1].title),old.tasks[1]);
    assert.deepEqual(expected.memoNotes,[{...old.memoNotes[0],z:expected.memoNotes[0].z,important:false,formatRuns:[{start:0,end:3,bold:true}]}]);
    assert.ok((await data(BK)).tasks.some(t=>t.taskKind==='group'));
    await importBackup(Buffer.from(JSON.stringify(old)));
    assert.equal((await data()).tasks.length,2);
    await importBackup(bytes);
    assert.deepEqual((await data()).tasks,expected.tasks);
    assert.deepEqual((await data()).memoNotes,expected.memoNotes);
    await page.reload();
    await tasks();
    await card('問題作成').waitFor();
    assert.match(await row('冬期講習準備').innerText(),/40%/);
    await ctx.setOffline(true);
    await page.reload();
    await tasks();
    await card('問題作成').waitFor();
    assert.equal(find(await data(),'問題作成').recordedWorkMinutes,60);
    await button('今日').click();
    await memo.locator('span').filter({hasText:'残して'}).waitFor();

    // Both entry points also work through the offline cached version.
    const add=()=>page.locator('#addTaskBtn').click();
    const taskParent=page.locator('#taskParent'),groupParent=page.locator('#taskGroupParent');
    const taskNext=button('保存して続けて追加',taskDialog);
    const groupNext=button('保存して続けて追加',groupDialog);
    await add();
    await taskDialog.waitFor();
    assert.equal(await page.evaluate(()=>document.activeElement.id),'title');
    assert.equal(await taskParent.inputValue(),'');
    assert.equal(await taskNext.isVisible(),false);
    await page.locator('#title').fill('右上から単独タスク');
    await button('保存',taskDialog).click();
    await taskDialog.waitFor({state:'hidden'});
    assert.equal(find(await data(),'右上から単独タスク').parentTaskId,undefined);

    await add();
    await page.locator('#title').fill('右上からグループ');
    await page.locator('#notes').fill('切替前のメモ');
    await page.locator('#deadline').fill(today+'T20:15');
    await button('グループ',taskDialog).click();
    await groupDialog.waitFor();
    assert.equal(await page.locator('#taskGroupName').inputValue(),'右上からグループ');
    assert.equal(await page.locator('#taskGroupNotes').inputValue(),'切替前のメモ');
    assert.equal(await groupParent.inputValue(),'');
    assert.equal(await groupNext.isVisible(),false);
    await button('保存',groupDialog).click();
    await groupDialog.waitFor({state:'hidden'});
    const top=find(await data(),'右上からグループ');
    assert.equal(top.taskKind,'group');
    assert.equal(top.deadline,today+'T20:15');

    await add();
    await page.locator('#title').fill('右上から子タスク');
    await taskParent.selectOption(top.id);
    assert.equal(await taskNext.isVisible(),false);
    await button('保存',taskDialog).click();
    await taskDialog.waitFor({state:'hidden'});
    assert.equal(find(await data(),'右上から子タスク').parentTaskId,top.id);

    await tasks();
    await button('子タスク追加',row(top.title)).click();
    assert.equal(await page.evaluate(()=>document.activeElement.id),'title');
    assert.equal(await taskParent.inputValue(),top.id);
    assert.equal(await taskNext.isVisible(),true);
    const beforeInvalid=(await data()).tasks.length;
    await taskNext.click();
    assert.equal(await taskDialog.isVisible(),true);
    assert.equal((await data()).tasks.length,beforeInvalid);
    await page.locator('#title').fill('連続追加の1件目');
    await page.locator('#notes').fill('引き継がないメモ');
    await page.locator('#duration').fill('90');
    await page.locator('#deadline').fill(today+'T21:15');
    await taskNext.click();
    assert.equal(find(await data(),'連続追加の1件目').parentTaskId,top.id);
    assert.equal(await taskParent.inputValue(),top.id);
    assert.equal(await page.locator('#title').inputValue(),'');
    assert.equal(await page.locator('#notes').inputValue(),'');
    assert.equal(await page.locator('#deadline').inputValue(),'');
    assert.equal(await page.locator('#duration').inputValue(),'30');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'title');
    await page.locator('#title').fill('連続追加の2件目');
    await taskNext.click();
    assert.equal(find(await data(),'連続追加の2件目').parentTaskId,top.id);

    await page.locator('#title').fill('同じ親に子グループ');
    await page.locator('#duration').fill('45');
    await button('グループ',taskDialog).click();
    assert.equal(await groupParent.inputValue(),top.id);
    await button('タスク',groupDialog).click();
    assert.equal(await page.locator('#duration').inputValue(),'45');
    assert.equal(await taskParent.inputValue(),top.id);
    await button('グループ',taskDialog).click();
    await groupNext.click();
    assert.equal(await groupDialog.isVisible(),true);
    assert.equal(await groupParent.inputValue(),top.id);
    assert.equal(await page.locator('#taskGroupName').inputValue(),'');
    const nested=find(await data(),'同じ親に子グループ');
    assert.equal(nested.taskKind,'group');
    assert.equal(nested.parentTaskId,top.id);
    await page.locator('#taskGroupName').fill('キャンセルした下書き');
    await button('キャンセル',groupDialog).click();
    await groupDialog.waitFor({state:'hidden'});
    assert.equal(find(await data(),'キャンセルした下書き'),undefined);
    await add();
    assert.equal(await taskParent.inputValue(),'','parent choice must not leak into the main entry');
    await button('キャンセル',taskDialog).click();
    await openLeaf('連続追加の1件目');
    assert.equal(await taskDialog.locator('#taskCreationKind').isVisible(),false);
    assert.equal(await taskNext.isVisible(),false);
    await taskDialog.locator('details summary').click();
    assert.equal(await taskParent.isVisible(),true);
    assert.equal(await taskParent.inputValue(),top.id);
    await button('キャンセル',taskDialog).click();
    await page.reload();
    await tasks();
    await row(nested.title).waitFor();

    // B begins as work inside A, then becomes a parent only on the first valid child save.
    const aName=top.title,bName='あとから細分化するB';
    const bId=await leaf(aName,bName,180,today+'T19:00');
    await openLeaf(bName);
    await page.locator('#notes').fill('元のメモを保持');
    await button('保存',taskDialog).click();
    const beforeSplit=await data();
    await button('子タスク追加',card(bName)).click();
    assert.equal(await taskParent.inputValue(),bId);
    assert.match(await taskDialog.locator('.task-subdivision-note').innerText(),/最初の子を保存すると親/);
    await page.locator('#title').fill('まだ保存していないC');
    await button('キャンセル',taskDialog).click();
    await taskDialog.waitFor({state:'hidden'});
    assert.deepEqual(await data(),beforeSplit);

    await button('子タスク追加',card(bName)).click();
    await page.locator('#title').fill('子タスクC');
    await page.locator('#duration').fill('75');
    await taskNext.click();
    const firstSplit=await data(),parent=find(firstSplit,bName);
    assert.deepEqual(parent,{...find(beforeSplit,bName),taskKind:'group'});
    assert.equal(find(firstSplit,'子タスクC').parentTaskId,bId);
    assert.deepEqual(await data(BK),beforeSplit);
    assert.equal(await taskParent.inputValue(),bId);
    assert.equal(await page.locator('#title').inputValue(),'');
    assert.equal(await taskDialog.locator('.task-subdivision-note').isVisible(),false);
    await page.locator('#title').fill('子タスクD');
    await button('保存',taskDialog).click();
    await taskDialog.waitFor({state:'hidden'});
    assert.equal(find(await data(),'子タスクD').parentTaskId,bId);
    assert.equal(await page.evaluate(id=>validTasks().some(t=>t.id===id),bId),false);
    assert.deepEqual(await page.evaluate(id=>hierarchy.rollup(taskTree()).get(id),bId),
      {worked:0,left:105,count:2,open:2,complete:false,percent:0});
    await button('編集',row(bName)).click();
    await button('保存',groupDialog).click();
    await groupDialog.waitFor({state:'hidden'});
    assert.equal(find(await data(),bName).duration,180);
    await button('締切').click();
    await page.locator('#deadlineGrid').getByText(bName,{exact:true}).waitFor();
    assert.equal(await page.locator('#deadlineGrid').getByText('子タスクC',{exact:true}).count(),0);
    await tasks();

    // Timing or work history must not be reinterpreted by clicking the new shortcut.
    const block=async(name,message)=>{
      const before=await data();
      const waiting=page.waitForEvent('dialog');
      const clicking=button('子タスク追加',card(name)).click();
      const dialog=await waiting;assert.match(dialog.message(),message);await dialog.accept();await clicking;
      assert.equal(await taskDialog.isVisible(),false);
      assert.deepEqual(await data(),before);
    };
    await block('問題作成',/作業記録や完了履歴/);
    const scheduled=await leaf(aName,'時間割に配置した作業',40);
    await page.evaluate(id=>moveTaskTo(id,14*60),scheduled);
    await block('時間割に配置した作業',/時間割に予定/);

    const groupable=await leaf(aName,'子グループから始める作業',40);
    await button('子タスク追加',card('子グループから始める作業')).click();
    await button('グループ',taskDialog).click();
    assert.equal(await groupParent.inputValue(),groupable);
    await page.locator('#taskGroupName').fill('最初に追加する子グループ');
    await button('保存',groupDialog).click();
    await groupDialog.waitFor({state:'hidden'});
    assert.equal(find(await data(),'子グループから始める作業').taskKind,'group');
    assert.equal(find(await data(),'最初に追加する子グループ').parentTaskId,groupable);

    // A write from another tab must not leave either half of a conversion in place.
    await ctx.setOffline(false);
    const stale=await leaf(aName,'保存競合で守る作業',40);
    await button('子タスク追加',card('保存競合で守る作業')).click();
    await page.locator('#title').fill('保存競合時には追加しない子');
    const other=await ctx.newPage();await other.goto(url);
    await other.evaluate(()=>{
      state.tasks.push({id:'other-edit',title:'別画面からの保存',duration:30,remainingMinutes:30,status:'open',recurrence:'none',mode:'auto'});
      if(!save())throw Error('the newer tab did not save');
    });
    const warning=page.waitForEvent('dialog');
    const submitting=button('保存',taskDialog).click();
    const dialog=await warning;assert.match(dialog.message(),/別の画面/);await dialog.accept();await submitting;
    assert.equal((await data()).tasks.find(t=>t.id===stale).taskKind,undefined);
    assert.equal((await data()).tasks.some(t=>t.parentTaskId===stale),false);
    assert.equal(await page.evaluate(id=>state.tasks.find(t=>t.id===id).taskKind,stale),undefined);
    assert.equal(find(await data(),'別画面からの保存').id,'other-edit');
    // Two groups and tasks with the same names still show their own path at narrow width.
    if(await taskDialog.isVisible())await button('キャンセル',taskDialog).click();
    await page.reload();
    const longTitle='狭い画面でも折り返して読める長い講習準備グループ名'.repeat(3);
    const subgroup=(id,title,parentTaskId)=>({id,title,taskKind:'group',parentTaskId});
    const dummyLeaf=(id,parentTaskId)=>({id,title:'同じ作業名',parentTaskId,duration:30,remainingMinutes:30,recurrence:'none',mode:'auto',status:'open'});
    await importBackup(Buffer.from(JSON.stringify({memoNotes:[],tasks:[
      subgroup('g-a',longTitle),subgroup('g-b','春期講習準備'),
      subgroup('nested-a','共通', 'g-a'),subgroup('nested-b','共通','g-b'),
      dummyLeaf('same-a','nested-a'),dummyLeaf('same-b','nested-b')
    ]})));
    await page.setViewportSize({width:390,height:760});
    await tasks();
    for(const [id,title] of [['same-a',longTitle],['same-b','春期講習準備']]){
      await page.locator('#allTasks [data-edit="'+id+'"]').click();
      assert.equal(await parentPath.innerText(),'親グループ：'+title+' › 共通');
      assert.equal(await parentPath.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
      await button('キャンセル',taskDialog).click();
    }
    assert.deepEqual(errors,[]);
    await ctx.close();
    console.log('Hierarchy Chrome check: five levels, reparenting, collapse, safe deletion, actual progress, deadlines, legacy and combined hierarchy/formatting JSON, top and parent entry points, repeated add, subdivision, protected records, atomic stale-write rejection, PWA offline OK.');
  }finally{
    await browser?.close();server.close();
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
