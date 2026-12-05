const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const test=require('node:test');
const assert=require('node:assert/strict');

const file=path.resolve(__dirname,'../../app-v69.js');
const code=fs.readFileSync(file,'utf8').split('function parseDate')[0];
const M='smartScheduleDataV1',B='smartScheduleDataBackupV1',H='smartScheduleHistoryV1';
const S='smartScheduleHasDataEverV1',E='smartScheduleConfirmedEmptyV1';
const fields=['tasks','memoNotes','attentionItems'];
const row={id:'dummy'};
const state=(overrides={})=>JSON.stringify({tasks:[],memoNotes:[],attentionItems:[],...overrides});
function create(initial={},fails=[]){
  const db=new Map(Object.entries(initial));
  const localStorage={
    getItem:key=>db.get(key)??null,
    setItem:(key,value)=>{if(fails.includes(key))throw new Error('Dummy quota error');db.set(key,value);},
    removeItem:key=>db.delete(key)
  };
  function open(){
    const alerts=[];
    const ctx=vm.createContext({localStorage,document:{querySelector:()=>null},renderDataSafetyNotice(){},alert:msg=>alerts.push(msg),console:{error(){},warn(){}}});
    const run=src=>vm.runInContext(src,ctx);
    run(code);
    return {run,alerts};
  }
  return {db,open};
}
for(const field of fields){
  test('confirmed removal of the last '+field+' remains empty after reload',()=>{
    const original=state({[field]:[row]});
    const {db,open}=create({[M]:original,[S]:'1'});
    assert.equal(open().run("deleteStoredItem('"+field+"','dummy')"),true);
    assert.equal(db.get(B),original);
    assert.deepEqual(JSON.parse(db.get(M))[field],[]);
    assert.equal(db.get(E),db.get(M));
    const reloaded=open();
    assert.equal(reloaded.run('stateScore(state)'),0);
    assert.equal(reloaded.run('persistenceLocked'),false);
    assert.equal(reloaded.run('state.settings.defaultMinChunk=45; save()'),true);
    assert.equal(open().run('state.settings.defaultMinChunk'),45);
    assert.equal(db.get(B),original);
    assert.equal(reloaded.run("state.tasks.push({id:'new'});save()"),true);
    assert.equal(db.has(E),false);
  });
}
test('unconfirmed zero cannot replace a nonempty state or backup',()=>{
  const original=state({tasks:[row,{id:'other'}]});
  const {db,open}=create({[M]:original,[B]:'prior',[S]:'1'});
  assert.equal(open().run('state.tasks=[];save()'),false);
  assert.equal(db.get(M),original);
  assert.equal(db.get(B),'prior');
});
test('ordinary removal does not arm the empty marker',()=>{
  const {db,open}=create({[M]:state({tasks:[row,{id:'other'}]}),[S]:'1'});
  assert.equal(open().run("deleteStoredItem('tasks','dummy')"),true);
  assert.equal(db.has(E),false);
  assert.equal(JSON.parse(db.get(M)).tasks[0].id,'other');
});
test('stale tab cannot save over a newer snapshot, even with force',()=>{
  const original=state({tasks:[row]});
  const {db,open}=create({[M]:original,[S]:'1'});
  const first=open(),second=open();
  assert.equal(first.run("state.tasks.push({id:'first'});save()"),true);
  const current=db.get(M), backup=db.get(B);
  assert.equal(second.run("state.tasks.push({id:'second'});save()"),false);
  assert.equal(second.run('save({force:true})'),false);
  assert.equal(second.run('storageConflict'),true);
  assert.equal(db.get(M),current);
  assert.equal(db.get(B),backup);
  assert.equal(open().run("state.tasks.push({id:'second'});save()"),true);
  assert.deepEqual(JSON.parse(db.get(M)).tasks.map(row=>row.id),['dummy','first','second']);
});
test('a stale tab cannot resurrect an intentionally empty state',()=>{
  const {db,open}=create({[M]:state({memoNotes:[row]}),[S]:'1'});
  const first=open(),second=open();
  assert.equal(first.run("deleteStoredItem('memoNotes','dummy')"),true);
  assert.equal(second.run("state.memoNotes[0].text='stale';save()"),false);
  assert.equal(db.get(M),db.get(E));
  assert.equal(open().run('stateScore(state)'),0);
});
test('newer state appearing during backup calls blocks final write',()=>{
  const original=state({tasks:[row]});
  const latest=state({tasks:[{id:'latest'}]});
  const {db,open}=create({[M]:original,[S]:'1'});
  const old=open();
  const put=db.set.bind(db);
  db.set=(key,value)=>{if(key===B)put(M,latest);return put(key,value);};
  assert.equal(old.run("state.tasks.push({id:'old'});save()"),false);
  assert.equal(db.get(M),latest);
});
for(const key of [B,E,M]){
  test('failed '+key+' write cancels last deletion',()=>{
    const original=state({tasks:[row]});
    const {db,open}=create({[M]:original,[S]:'1'},[key]);
    const tab=open();
    assert.equal(tab.run("deleteStoredItem('tasks','dummy')"),false);
    assert.equal(tab.run('state.tasks[0].id'),'dummy');
    assert.equal(tab.alerts.length,1);
    assert.equal(db.get(M),original);
  });
}
test('failed empty-to-empty save restores the matching marker',()=>{
  const current=state();
  const {db,open}=create({[M]:current,[E]:current,[B]:state({tasks:[row]}),[S]:'1'},[M]);
  assert.equal(open().run('state.settings.defaultMinChunk=45;save()'),false);
  assert.equal(db.get(E),current);
  assert.equal(open().run('stateScore(state)'),0);
});
for(const bad of ['{broken',state(),null]){
  test('corruption or unconfirmed empty recovers from previous backup: '+String(bad),()=>{
    const original=state({tasks:[row]});
    const {db,open}=create({[M]:bad,[B]:original,[S]:'1',[E]:state({settings:{defaultMinChunk:45}})});
    assert.equal(open().run('state.tasks[0].id'),'dummy');
    assert.equal(db.get(M),original);
  });
}
test('recovers from history when previous snapshot is missing',()=>{
  const {db,open}=create({[M]:'{broken',[H]:JSON.stringify([{savedAt:'2026-12-03T00:00:00Z',data:JSON.parse(state({tasks:[row]}))}]),[S]:'1'});
  assert.equal(open().run('state.tasks[0].id'),'dummy');
  assert.deepEqual(JSON.parse(db.get(M)).tasks,[row]);
});
test('no recovery source means automatic save remains locked',()=>{
  const {db,open}=create({[M]:'{broken',[S]:'1'});
  assert.equal(open().run("state.tasks.push({id:'new'});save()"),false);
  assert.equal(db.get(M),'{broken');
});
test('a healthy nonempty primary beats an older backup',()=>{
  const {open}=create({[M]:state({tasks:[row]}),[B]:state({tasks:[{id:'old'},row]}),[S]:'1'});
  assert.equal(open().run('state.tasks.length'),1);
  assert.equal(open().run('state.tasks[0].id'),'dummy');
});
