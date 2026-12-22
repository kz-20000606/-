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
const oldText='先頭の行\n\n教材の行\n末尾の行\n';
const legacy={tasks:[],memoNotes:[
  {id:'memo-test',text:oldText,color:'blue',important:true,x:45,y:42,w:270,h:156,z:3},
  {id:'memo-plain',text:'別の付箋',color:'yellow',x:50,y:217,w:260,h:100,z:2}
]};
(async()=>{
  await new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',resolve).on('error',reject));
  let browser;
  try{
    browser=await chromium.launch(process.env.SS_CHROME_PATH?{executablePath:process.env.SS_CHROME_PATH}:{channel:'chrome'});
    const ctx=await browser.newContext({timezoneId:'Asia/Tokyo',acceptDownloads:true});
    const url='http://127.0.0.1:'+server.address().port+'/smart-schedule-v3.html';
    const page=await ctx.newPage(),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(url);
    await page.waitForFunction(()=>!!navigator.serviceWorker?.controller);
    const button=name=>page.getByRole('button',{name,exact:true});
    const readNotes=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)).memoNotes,mainKey);
    const countToolbar=()=>page.getByRole('group',{name:'付箋の文字装飾'}).count();
    const first=page.locator('[data-memo-id="memo-test"]');
    const body=first.locator('.memo-note-text');
    const importBackup=async raw=>{
      await button('設定').click();
      const dialogPromise=page.waitForEvent('dialog',{timeout:5000});
      const pending=page.locator('#importInput').setInputFiles({name:'dummy.json',mimeType:'application/json',buffer:raw});
      const dialog=await dialogPromise;
      const actual=dialog.message();await dialog.accept();await pending;
      assert.match(actual,/バックアップを読み込みました/);
      await page.locator('#importInput').setInputFiles([]);
      await button('今日').click();
      await body.waitFor({state:'visible'});
    };
    const selectRange=async(start,end,target=body)=>target.evaluate((el,{start,end})=>{
      function point(offset){
        const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT|NodeFilter.SHOW_ELEMENT);
        let node,total=0;
        while((node=walker.nextNode())){
          if(node.nodeType===3){
            const n=node.nodeValue.length;
            if(offset<=total+n)return [node,offset-total];
            total+=n;
          }else if(node.matches('br[data-memo-break]')){
            const parent=node.parentNode,i=[...parent.childNodes].indexOf(node);
            if(offset===total)return [parent,i];
            if(offset===++total)return [parent,i+1];
          }
        }
      }
      const a=point(start),b=point(end);
      if(!a||!b)throw new Error('The requested text selection was not rendered');
      const range=document.createRange();range.setStart(...a);range.setEnd(...b);
      const sel=getSelection();sel.removeAllRanges();sel.addRange(range);
    },{start,end});
    await importBackup(Buffer.from(JSON.stringify(legacy)));
    assert.equal(await countToolbar(),0);
    assert.equal(await body.evaluate(el=>el.querySelectorAll('br').length),4);
    const start=oldText.indexOf('教材'),end=start+2;
    await body.dblclick();
    const bar=page.getByRole('group',{name:'付箋の文字装飾'});
    await bar.waitFor();
    await selectRange(start,end);
    await bar.getByRole('button',{name:'太字',exact:true}).click();
    await bar.getByRole('button',{name:'マーカー',exact:true}).click();
    await bar.getByRole('button',{name:'下線',exact:true}).click();
    await bar.getByRole('button',{name:'文字色',exact:true}).click();
    const palette=bar.getByRole('group',{name:'文字色の選択',exact:true});
    await palette.getByRole('button',{name:'青',exact:true}).click();
    assert.equal(await palette.isVisible(),false);
    await bar.getByRole('combobox',{name:'文字サイズ',exact:true}).selectOption('large');
    assert.equal(await bar.getByRole('combobox',{name:'文字サイズ',exact:true}).inputValue(),'large');
    assert.equal(await bar.getByRole('button',{name:'太字',exact:true}).getAttribute('aria-pressed'),'true');
    await bar.getByRole('button',{name:'文字色',exact:true}).click();
    assert.equal(await palette.getByRole('button',{name:'青',exact:true}).getAttribute('aria-pressed'),'true');
    await palette.getByRole('button',{name:'青',exact:true}).press('Escape');
    assert.equal(await palette.isVisible(),false);
    assert.equal(await bar.isVisible(),true);
    const styled=body.locator('span').filter({hasText:'教材'});
    const style=await styled.evaluate(el=>{
      const s=getComputedStyle(el);return {weight:s.fontWeight,color:s.color,bg:s.backgroundColor,line:s.textDecorationLine,size:parseFloat(s.fontSize),base:parseFloat(getComputedStyle(el.parentElement).fontSize)};
    });
    assert.equal(style.weight,'700');assert.equal(style.color,'rgb(24, 79, 136)');assert.equal(style.bg,'rgb(255, 239, 140)');assert.equal(style.line,'underline');assert(style.size>style.base);
    await bar.getByRole('button',{name:'保存',exact:true}).click();
    await bar.waitFor({state:'hidden'});
    let fresh=(await readNotes())[0];
    assert.equal(fresh.text,oldText);
    assert.deepEqual(fresh.formatRuns,[{start,end,bold:true,highlight:true,underline:true,color:'blue',size:'large'}]);
    const coordinates=n=>Object.fromEntries(['x','y','w','h','color','important'].map(k=>[k,n[k]]));
    assert.deepEqual(coordinates(fresh),coordinates(legacy.memoNotes[0]));
    assert.equal((await readNotes())[1].text,'別の付箋');
    await page.reload();
    await styled.waitFor();
    assert.equal(await countToolbar(),0);

    await body.dblclick();await bar.waitFor();
    await selectRange(start,end);
    await bar.getByRole('button',{name:'太字',exact:true}).click();
    await body.press('Escape');await bar.waitFor({state:'hidden'});
    assert.equal((await readNotes())[0].formatRuns[0].bold,true);

    // Changing only settings in the separate dialog must retain formatting
    // and exact whitespace.
    await first.getByRole('button',{name:'編集',exact:true}).click();
    await page.locator('#memoDialog').getByRole('button',{name:'保存',exact:true}).click();
    await page.locator('#memoDialog').waitFor({state:'hidden'});
    assert.equal((await readNotes())[0].text,oldText);
    assert.equal((await readNotes())[0].formatRuns[0].bold,true);

    await body.dblclick();await bar.waitFor();
    await selectRange(oldText.length,oldText.length);
    await body.press('Enter');
    await page.keyboard.insertText('追記');
    await body.press('Control+Enter');
    await bar.waitFor({state:'hidden'});
    fresh=(await readNotes())[0];
    assert.equal(fresh.text,oldText+'\n追記');
    assert.equal(fresh.formatRuns[0].bold,true);
    const expected=fresh;

    await button('設定').click();
    const downloading=page.waitForEvent('download');
    await button('バックアップをダウンロード').click();
    const dl=await downloading;
    const bytes=await fs.readFile(await dl.path());
    assert.deepEqual(JSON.parse(bytes).memoNotes[0],expected);
    await importBackup(Buffer.from(JSON.stringify(legacy)));
    assert.equal((await readNotes())[0].formatRuns,undefined);
    await importBackup(bytes);
    await styled.waitFor();
    assert.deepEqual((await readNotes())[0],expected);

    await body.dblclick();await bar.waitFor();
    await selectRange(expected.text.length,expected.text.length);
    await body.evaluate(el=>{
      const dt=new DataTransfer();dt.setData('text/plain',' <strong>文字</strong>');
      dt.setData('text/html','<strong>文字</strong>');
      el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));
    });
    await button('設定').click();
    await bar.waitFor({state:'hidden'});
    assert.equal((await readNotes())[0].text,expected.text+' <strong>文字</strong>');
    await button('今日').click();
    assert.equal(await body.locator('strong').count(),0);
    assert.match(await body.textContent(),/<strong>文字<\/strong>/);
    const modal=page.locator('#memoDialog');
    const rich=modal.getByRole('textbox',{name:'付箋に書く内容',exact:true});
    const docked=modal.getByRole('group',{name:'付箋の文字装飾'});
    const editExisting=()=>first.getByRole('button',{name:'編集',exact:true}).click();
    const beforeDialog=(await readNotes())[0];
    await editExisting();
    await docked.waitFor();
    assert.equal(await modal.getByRole('button',{name:'保存',exact:true}).count(),1);
    await selectRange(0,2,rich);
    await docked.getByRole('button',{name:'下線',exact:true}).click();
    await modal.getByRole('button',{name:'キャンセル',exact:true}).click();
    await modal.waitFor({state:'hidden'});
    assert.deepEqual((await readNotes())[0].formatRuns,beforeDialog.formatRuns);
    assert.equal((await readNotes())[0].text,beforeDialog.text);

    await editExisting();
    await selectRange(0,2,rich);
    await docked.getByRole('button',{name:'太字',exact:true}).click();
    await docked.getByRole('button',{name:'マーカー',exact:true}).click();
    await docked.getByRole('button',{name:'下線',exact:true}).click();
    await docked.getByRole('button',{name:'文字色',exact:true}).click();
    const modalPalette=docked.getByRole('group',{name:'文字色の選択',exact:true});
    await modalPalette.getByRole('button',{name:'紫',exact:true}).click();
    await docked.getByRole('combobox',{name:'文字サイズ',exact:true}).selectOption('xlarge');
    await modal.locator('#memoImportant').uncheck();
    assert.equal((await readNotes())[0].important,true,'draft must not persist on focus change');
    await modal.getByRole('button',{name:'保存',exact:true}).click();
    await modal.waitFor({state:'hidden'});
    const updated=(await readNotes())[0];
    assert.deepEqual(updated.formatRuns,[{start:0,end:2,bold:true,highlight:true,underline:true,color:'purple',size:'xlarge'},...beforeDialog.formatRuns]);
    assert.equal(updated.text,beforeDialog.text);
    assert.equal(updated.important,false);
    assert.deepEqual(coordinates(updated),{...coordinates(beforeDialog),important:false});
    await body.dblclick();
    await bar.waitFor();
    assert.match(await body.locator('span').filter({hasText:'先頭'}).getAttribute('class'),/memo-format-underline-true/);
    await body.press('Escape');
    await bar.waitFor({state:'hidden'});

    await editExisting();
    await selectRange(0,2,rich);
    await docked.getByRole('combobox',{name:'文字サイズ',exact:true}).selectOption('default');
    await docked.getByRole('button',{name:'文字色',exact:true}).click();
    await modalPalette.getByRole('button',{name:'標準',exact:true}).click();
    await modal.getByRole('button',{name:'保存',exact:true}).click();
    await modal.waitFor({state:'hidden'});
    assert.deepEqual((await readNotes())[0].formatRuns[0],{start:0,end:2,bold:true,highlight:true,underline:true});

    // Test all four colors on the original rich note, with a partial selection,
    // both entry points and retention through the backup path.
    await body.dblclick();await bar.waitFor();
    await selectRange(start,end);
    const markerPicker=bar.getByRole('button',{name:'マーカー色',exact:true});
    const markerPalette=bar.getByRole('group',{name:'マーカー色の選択',exact:true});
    for(const [name,rgb] of [['赤','rgb(255, 192, 197)'],['青','rgb(185, 223, 255)'],['黄','rgb(255, 239, 140)'],['緑','rgb(193, 236, 197)']]){
      await markerPicker.click();
      await markerPalette.getByRole('button',{name,exact:true}).click();
      assert.equal(await markerPalette.isVisible(),false);
      assert.equal(await styled.evaluate(el=>getComputedStyle(el).backgroundColor),rgb);
    }
    await markerPicker.click();
    if(process.env.SS_MARKER_SCREENSHOT)await bar.screenshot({path:process.env.SS_MARKER_SCREENSHOT});
    assert.equal(await markerPalette.getByRole('button',{name:'緑',exact:true}).getAttribute('aria-pressed'),'true');
    await markerPalette.getByRole('button',{name:'緑',exact:true}).press('Escape');
    assert.equal(await markerPalette.isVisible(),false);
    await bar.getByRole('button',{name:'保存',exact:true}).click();await bar.waitFor({state:'hidden'});
    let colored=(await readNotes()).find(n=>n.id==='memo-test');
    assert.equal(colored.formatRuns.find(r=>r.start===start).highlightColor,'green');
    await page.reload();await styled.waitFor();
    assert.equal(await styled.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(193, 236, 197)');
    await editExisting();await selectRange(start,end,rich);
    await docked.getByRole('button',{name:'マーカー色',exact:true}).click();
    const dockedMarker=docked.getByRole('group',{name:'マーカー色の選択',exact:true});
    await dockedMarker.getByRole('button',{name:'赤',exact:true}).click();
    await modal.getByRole('button',{name:'キャンセル',exact:true}).click();await modal.waitFor({state:'hidden'});
    const afterCancel=(await readNotes()).find(n=>n.id==='memo-test');
    assert.deepEqual(afterCancel.formatRuns,colored.formatRuns);
    assert.equal(afterCancel.text,colored.text);
    assert.deepEqual(coordinates(afterCancel),coordinates(colored));
    await editExisting();await selectRange(start,end,rich);
    await docked.getByRole('button',{name:'マーカー色',exact:true}).click();
    await dockedMarker.getByRole('button',{name:'なし',exact:true}).click();
    await modal.getByRole('button',{name:'保存',exact:true}).click();await modal.waitFor({state:'hidden'});
    let removed=(await readNotes()).find(n=>n.id==='memo-test');
    assert.equal(removed.text,colored.text);
    assert.equal(removed.formatRuns.find(r=>r.start===start).highlight,undefined);
    assert.equal(removed.formatRuns.find(r=>r.start===start).color,'blue');
    await body.dblclick();await bar.waitFor();await selectRange(start,end);
    await markerPicker.click();await markerPalette.getByRole('button',{name:'赤',exact:true}).click();
    await bar.getByRole('button',{name:'保存',exact:true}).click();await bar.waitFor({state:'hidden'});
    colored=(await readNotes()).find(n=>n.id==='memo-test');
    await button('設定').click();
    const down=page.waitForEvent('download');await button('バックアップをダウンロード').click();
    const backup=await fs.readFile(await (await down).path());
    assert.deepEqual(JSON.parse(backup).memoNotes.find(n=>n.id==='memo-test'),colored);
    await importBackup(backup);assert.deepEqual((await readNotes()).find(n=>n.id==='memo-test'),colored);
    // Trim a new memo as before, without dropping style runs that span the trimmed spaces.
    await page.locator('#addMemoBtn').click();
    await rich.waitFor();
    await page.keyboard.insertText('  新規付箋  ');
    await rich.press('Control+a');
    await docked.getByRole('button',{name:'太字',exact:true}).click();
    await rich.press('Control+Enter');
    await modal.waitFor({state:'hidden'});
    const newNote=(await readNotes()).find(m=>m.text==='新規付箋');
    assert.ok(newNote);
    assert.deepEqual(newNote.formatRuns,[{start:0,end:4,bold:true}]);
    await ctx.setOffline(true);
    await page.reload();
    await styled.waitFor();
    assert.equal(await countToolbar(),0);
    assert.deepEqual(errors,[]);
    console.log('Memo Chrome checks passed: four marker colors, five formats in both editors, selection, cancel/save, line breaks, legacy and rich JSON, geometry, plain paste, offline.');
    await ctx.close();
  }finally{
    await browser?.close();
    await new Promise(resolve=>server.close(resolve));
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
