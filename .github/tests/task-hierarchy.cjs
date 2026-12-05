const test=require('node:test');
const assert=require('node:assert/strict');
const H=require('../../task-hierarchy-v2.js');
const g=(id,parentTaskId)=>({id,taskKind:'group',parentTaskId,title:id,recurrence:'none'});
const t=(id,parentTaskId,data={})=>({id,parentTaskId,title:id,duration:180,remainingMinutes:180,status:'open',recurrence:'none',...data});
const get=(rows,id)=>H.rollup(H.index(rows)).get(id);
test('records real work without implicitly completing, even when the estimate is exhausted',()=>{
  const a=t('a','root');
  assert.equal(H.recordWork(a,0),null);
  assert.equal(H.recordWork(a,1.5),null);
  const b=H.recordWork(a,60,'now');
  assert.equal(b.recordedWorkMinutes,60);
  assert.equal(b.remainingMinutes,120);
  assert.equal(H.estimateChange(b,240),180);
  assert.equal(H.estimateChange(b,30),0);
  const c=H.recordWork(b,150,'later');
  assert.equal(c.recordedWorkMinutes,210);
  assert.equal(c.remainingMinutes,0);
  assert.equal(H.done(c),false);
  assert.equal(a.remainingMinutes,180);
  assert.equal(H.recordWork({...c,status:'done'},10),null);
});
test('time-weighted progress counts leaves once, using estimate only for unrecorded finished work',()=>{
  const rows=[g('root'),g('math','root'),g('handout','math'),g('unit','handout'),
    t('questions','unit',{status:'done',remainingMinutes:0}),
    t('answers','handout',{duration:60,remainingMinutes:60}),t('print','math',{duration:30,remainingMinutes:30})];
  assert.deepEqual(get(rows,'root'),{worked:180,left:90,count:3,open:2,complete:false,percent:67});
  rows[4].recordedWorkMinutes=130;
  assert.deepEqual(get(rows,'root'),{worked:130,left:90,count:3,open:2,complete:false,percent:59});
  rows[5]=H.recordWork(rows[5],60,'today');
  assert.equal(get(rows,'root').open,2);
  assert.equal(get(rows,'root').left,30);
});
test('blank groups are visible without a progress denominator, and do not count as work',()=>{
  const rows=[g('r'),g('a','r'),t('b','r',{status:'done',remainingMinutes:0})];
  assert.equal(get(rows,'a').complete,false);
  assert.equal(get(rows,'a').count,0);
  assert.equal(get(rows,'r').complete,true);
  assert.equal(get(rows,'r').count,1);
});
test('rejects self moves, moves into descendants and recurring tasks; unrelated groups can be used',()=>{
  const tree=H.index([g('root'),g('a','root'),g('b','a'),g('other'),t('repeat',undefined,{recurrence:'daily'})]);
  assert.equal(H.canAttach(tree,'root','root'),false);
  assert.equal(H.canAttach(tree,'root','b'),false);
  assert.equal(H.canAttach(tree,'repeat','a'),false);
  assert.equal(H.canAttach(tree,'a','missing'),false);
  assert.equal(H.canAttach(tree,'a','other'),true);
  assert.equal(H.canAttach(tree,'a',''),true);
});
test('old, orphaned and cyclic records remain accessible without mutating the data',()=>{
  const rows=[g('r','a'),g('a','r'),t('b','a'),t('orphan','missing'),t('old'),t('repeat','a',{recurrence:'daily'})];
  const before=JSON.stringify(rows);
  const tree=H.index(rows);
  assert.equal(tree.roots.length,4);
  assert.equal(tree.parents.get('repeat'),undefined);
  assert.equal(H.rollup(tree).size,rows.length);
  assert.equal(JSON.stringify(rows),before);
});
test('supports deep nesting without a recursion limit or double counting',()=>{
  const rows=Array.from({length:11000},(_,i)=>g('g'+i,i?'g'+(i-1):undefined));
  rows.push(t('leaf','g10999'));
  const tree=H.index(rows);
  assert.equal(H.rollup(tree).get('g0').left,180);
  assert.equal(H.rollup(tree).get('g10999').count,1);
});

test('v69 PWA keeps all new entry-point assets available offline',()=>{
  const fs=require('node:fs');
  const path=require('node:path');
  const root=path.resolve(__dirname,'../..');
  const html=fs.readFileSync(path.join(root,'smart-schedule-v3.html'),'utf-8');
  const sw=fs.readFileSync(path.join(root,'sw.js'),'utf-8');
  for(const asset of ['app-v69.js','task-hierarchy-v2.js','task-hierarchy-v3.css']){
    assert.ok(html.includes('./'+asset));
    assert.ok(sw.includes("'./"+asset+"'"));
    assert.ok(fs.existsSync(path.join(root,asset)));
  }
  assert.match(sw,/smart-schedule-pwa-v58/);
  assert.ok(html.indexOf('src="./task-hierarchy-v2.js"')<html.indexOf('src="./app-v69.js"'));
});

test('only untouched and unscheduled work may become a parent',()=>{
  const candidate=t('b','a',{mode:'date',startDate:'2026-12-05',deadline:'2026-12-10T20:00',notes:'keep',recordedWorkMinutes:0});
  const before=JSON.stringify(candidate);
  assert.equal(H.subdivisionBlock(candidate), '');
  assert.equal(H.subdivisionBlock({...candidate,recurrence:'daily'}),'recurring');
  assert.equal(H.subdivisionBlock({...candidate,mode:'fixed'}),'schedule');
  assert.equal(H.subdivisionBlock(candidate,{manualPlacements:{'2026-12-05':{b:0}}}),'schedule');
  assert.equal(H.subdivisionBlock(candidate,{completedTimeline:{'2026-12-01':{b:{}}}}),'history');
  for(const marker of [{recordedWorkMinutes:1},{status:'done'},{lastProgressAt:'recent'},{remainingMinutes:15},{progressDates:['2026-12-01']},{completionDates:['2026-12-02']}])
    assert.equal(H.subdivisionBlock({...candidate,...marker}),'history');
  assert.equal(H.subdivisionBlock(candidate,{tasks:[candidate,g('a','b')]}),'references');
  assert.equal(H.subdivisionBlock(candidate,{tasks:[candidate,{...candidate}]}),'references');
  assert.equal(H.subdivisionBlock(candidate,{manualPlacements:{'2026-12-05':{other:600}},completedTimeline:{'2026-12-05':{other:{}}}}),'');
  assert.equal(JSON.stringify(candidate),before);
});
