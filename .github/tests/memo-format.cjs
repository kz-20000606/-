const test=require('node:test');
const assert=require('node:assert/strict');
const {apply,normalize,rebase,setNoteRuns}=require('../../memo-format-v4.js');

test('legacy plain notes need no conversion',()=>{
  const note={text:'  一行目\n\n二行目\n',x:20,y:30,w:270,h:160,color:'green'};
  const before={...note};
  setNoteRuns(note,undefined);
  assert.deepEqual(note,before);
});
test('selection styles combine and split only within a selection',()=>{
  const text='授業\n準備';
  const bold=apply(text,[],0,5,'bold','toggle');
  assert.deepEqual(bold,[{start:0,end:5,bold:true}]);
  const marked=apply(text,bold,3,5,'highlight','toggle');
  const size=apply(text,marked,3,5,'size','large');
  assert.deepEqual(size,[{start:0,end:3,bold:true},{start:3,end:5,bold:true,highlight:true,size:'large'}]);
  const off=apply(text,size,0,5,'bold','toggle');
  assert.deepEqual(off,[{start:3,end:5,highlight:true,size:'large'}]);
});
test('mixed toggle, per-run color clearing, adjacent run merging',()=>{
  const t='abcdef';
  let r=apply(t,[],1,3,'bold','toggle');
  r=apply(t,r,1,5,'bold','toggle');
  assert.deepEqual(r,[{start:1,end:5,bold:true}]);
  r=apply(t,r,2,4,'color','red');
  r=apply(t,r,2,4,'color',undefined);
  assert.deepEqual(r,[{start:1,end:5,bold:true}]);
  assert.deepEqual(apply(t,r,0,0,'underline','toggle'),r);
});
test('unrecognized properties, colors, size, and out-of-bounds ranges are ignored',()=>{
  assert.deepEqual(normalize('plain',[
    {start:-1,end:1,bold:true},
    {start:0,end:2,bold:true,color:'not-a-color',size:'500px',other:7},
    {start:2,end:5,underline:'true',size:'large'},
    {start:5,end:7,highlight:true}
  ]),[{start:0,end:2,bold:true},{start:2,end:5,size:'large'}]);
});
test('settings dialog edit preserves unchanged prefix/suffix and geometry',()=>{
  const orig='  A\nBC\n Z  ';
  const next='  A\n変更BC\n Z  ';
  const runs=[{start:2,end:3,bold:true},{start:4,end:6,color:'blue'}];
  assert.deepEqual(rebase(orig,next,runs),[{start:2,end:3,bold:true},{start:6,end:8,color:'blue'}]);
  assert.deepEqual(rebase(orig,orig,runs),runs);
});
test('four marker colors preserve the old yellow representation and other styles',()=>{
 const t='12345678';
 let runs=apply(t,[],0,8,'bold','toggle');
 for(const [i,color] of ['red','blue','yellow','green'].entries())runs=apply(t,runs,2*i,2*i+2,'highlightColor',color);
 assert.deepEqual(runs,[
  {start:0,end:2,bold:true,highlight:true,highlightColor:'red'},
  {start:2,end:4,bold:true,highlight:true,highlightColor:'blue'},
  {start:4,end:6,bold:true,highlight:true},
  {start:6,end:8,bold:true,highlight:true,highlightColor:'green'}]);
 assert.deepEqual(normalize(t,runs),runs);
 assert.deepEqual(apply(t,runs,0,8,'highlightColor','none'),[{start:0,end:8,bold:true}]);
 assert.deepEqual(apply(t,runs,0,8,'highlight','toggle'),[{start:0,end:8,bold:true}]);
 assert.deepEqual(normalize('a',[{start:0,end:1,highlight:true,highlightColor:'invalid'}]),[{start:0,end:1,highlight:true}]);
 assert.deepEqual(rebase(t,'x'+t,runs),runs.map(r=>({...r,start:r.start+1,end:r.end+1})));
});
