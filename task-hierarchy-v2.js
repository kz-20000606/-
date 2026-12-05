(function(root){
  'use strict';
  const isGroup=t=>t?.taskKind==='group';
  const recurring=t=>!!t?.recurrence && t.recurrence!=='none';
  const tracked=t=>!isGroup(t) && !recurring(t) &&
    (typeof t?.parentTaskId==='string' && t.parentTaskId!=='' || Number.isSafeInteger(t?.recordedWorkMinutes) && t.recordedWorkMinutes>=0);
  const minutes=value=>Number.isFinite(+value)?Math.max(0,Math.trunc(+value)):0;
  const estimate=t=>minutes(t?.duration);
  const recorded=t=>minutes(t?.recordedWorkMinutes);
  const remaining=t=>minutes(t?.remainingMinutes??t?.duration);
  const done=t=>t?.status==='done' || (!tracked(t) && typeof t?.remainingMinutes==='number' && t.remainingMinutes<=0);
  const estimateChange=(t,total)=>Math.max(0,minutes(total)-recorded(t));

  function subdivisionBlock(t,{tasks=[],manualPlacements,completedTimeline}={}){
    if(!t||isGroup(t))return 'unavailable';
    if(recurring(t))return 'recurring';
    const hasTimelineEntry=table=>Object.values(table||{}).some(entries=>
      entries&&typeof entries==='object'&&Object.hasOwn(entries,t.id));
    if(done(t)||t.status&&t.status!=='open'||recorded(t)>0||
      (Array.isArray(t.completionDates)&&t.completionDates.length)||
      (Array.isArray(t.progressDates)&&t.progressDates.length)||t.lastProgressAt||
      (estimate(t)>0&&remaining(t)<estimate(t))||hasTimelineEntry(completedTimeline))return 'history';
    if(t.mode==='fixed'||hasTimelineEntry(manualPlacements))return 'schedule';
    // Repair of invalid references is a separate action. Promoting this node
    // must not make a previously invalid child reference or cycle active.
    if(tasks.some(x=>x?.parentTaskId===t.id)||tasks.filter(x=>x?.id===t.id).length>1)return 'references';
    return '';
  }

  function recordWork(t,amount,at){
    if(!tracked(t)||done(t)||!Number.isSafeInteger(amount)||amount<=0)return null;
    const total=recorded(t)+amount;
    if(!Number.isSafeInteger(total))return null;
    return {...t,recordedWorkMinutes:total,remainingMinutes:Math.max(0,remaining(t)-amount),partialProgress:true,lastProgressAt:at};
  }

  function index(records){
    const byId=new Map(records.map(t=>[t.id,t]));
    const parents=new Map();
    for(const t of byId.values()){
      if(t.id!==t.parentTaskId && !recurring(t) && isGroup(byId.get(t.parentTaskId)))parents.set(t.id,t.parentTaskId);
    }
    // A damaged import must never hide its tasks or hang the renderer.
    // Cut one edge per malformed cycle in the view only; never rewrite a backup on load.
    const visited=new Set();
    for(const id of parents.keys()){
      const path=new Set();
      let current=id;
      while(parents.has(current) && !visited.has(current)){
        if(path.has(current)){parents.delete(current);break;}
        path.add(current);current=parents.get(current);
      }
      for(const node of path)visited.add(node);
    }
    const children=new Map(),roots=[];
    for(const t of byId.values()){
      const parent=parents.get(t.id);
      if(parent===undefined){roots.push(t);continue;}
      if(!children.has(parent))children.set(parent,[]);
      children.get(parent).push(t);
    }
    return {byId,parents,children,roots};
  }

  function canAttach(tree,id,parentId){
    if(!parentId)return true;
    if(!isGroup(tree.byId.get(parentId))||recurring(tree.byId.get(id)))return false;
    const seen=new Set();
    for(let p=parentId;p!==undefined;p=tree.parents.get(p)){
      if(p===id || seen.has(p))return false;
      seen.add(p);
    }
    return true;
  }

  function rollup(tree){
    const out=new Map();
    const stack=tree.roots.map(t=>[t,false]);
    while(stack.length){
      const [t,expanded]=stack.pop();
      const children=tree.children.get(t.id)||[];
      if(isGroup(t)&&!expanded){
        stack.push([t,true]);
        for(const child of children)stack.push([child,false]);
        continue;
      }
      let worked=0,left=0,open=0,count=0;
      if(isGroup(t)){
        for(const child of children){
          const part=out.get(child.id);
          worked+=part.worked;left+=part.left;open+=part.open;count+=part.count;
        }
      }else{
        count=1;open=done(t)?0:1;
        worked=recorded(t)||(open?0:estimate(t));
        left=open?remaining(t):0;
      }
      out.set(t.id,{worked,left,count,open,complete:count>0&&open===0,percent:worked+left?Math.round(100*worked/(worked+left)):0});
    }
    return out;
  }

  function pathLabel(tree,t){
    const names=[t.title||'無題のグループ'];
    for(let p=tree.parents.get(t.id);p!==undefined;p=tree.parents.get(p)){
      if(names.length===6){names.push('…');break;}
      names.push(tree.byId.get(p).title||'無題のグループ');
    }
    return names.reverse().join(' › ');
  }
  const api={isGroup,recurring,tracked,recorded,remaining,done,estimateChange,recordWork,subdivisionBlock,index,canAttach,rollup,pathLabel};
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.SmartScheduleHierarchy=api;
})(globalThis);
