(function(root){
  'use strict';
  const WEEKDAYS=['月','火','水','木','金','土','日'];
  const DAY_MS=86400000;
  const pad=n=>String(n).padStart(2,'0');
  function dateFromKey(key){
    if(typeof key!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(key))return null;
    const date=new Date(key+'T00:00:00Z');
    return Number.isFinite(+date) && date.toISOString().slice(0,10)===key?date:null;
  }
  const utcKey=date=>date.toISOString().slice(0,10);
  const localToday=()=>{const d=new Date();return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());};
  const shiftDay=(key,days)=>utcKey(new Date(+dateFromKey(key)+days*DAY_MS));
  const shortDate=key=>Number(key.slice(5,7))+'/'+Number(key.slice(8,10));
  const fullDate=key=>Number(key.slice(0,4))+'年'+Number(key.slice(5,7))+'月'+Number(key.slice(8,10))+'日';
  function weekKeys(key){
    const mondayOffset=(dateFromKey(key).getUTCDay()+6)%7;
    return Array.from({length:7},(_,index)=>shiftDay(key,index-mondayOffset));
  }
  function monthKeys(key){
    const first=key.slice(0,7)+'-01';
    const next=shiftMonth(first,1);
    const start=weekKeys(first)[0];
    const end=weekKeys(shiftDay(next,-1))[6];
    const count=1+(+dateFromKey(end)-+dateFromKey(start))/DAY_MS;
    return Array.from({length:count},(_,index)=>shiftDay(start,index));
  }
  function shiftMonth(key,delta){
    const date=dateFromKey(key);
    const originalDay=date.getUTCDate();
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth()+delta);
    const end=new Date(+date);
    end.setUTCMonth(end.getUTCMonth()+1,0);
    date.setUTCDate(Math.min(originalDay,end.getUTCDate()));
    return utcKey(date);
  }
  function collect(tasks,today){
    const days=new Map(),overdue=[];
    const entries=[];
    for(const task of tasks){
      if(!task || typeof task.id!=='string' || typeof task.deadline!=='string')continue;
      const match=/^(\d{4}-\d{2}-\d{2})(?:T([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?)?$/.exec(task.deadline);
      if(!match || !dateFromKey(match[1]))continue;
      const date=match[1];
      const recurring=task.recurrence && task.recurrence!=='none';
      if(task.status==='done' || (!recurring && typeof task.remainingMinutes==='number' && task.remainingMinutes<=0)
        || (recurring && Array.isArray(task.completionDates) && task.completionDates.includes(date)))continue;
      entries.push({id:task.id,title:String(task.title||'無題のタスク'),date,time:match[2]?match[2]+':'+match[3]:''});
    }
    entries.sort((a,b)=>a.date.localeCompare(b.date)||a.time.localeCompare(b.time)||a.title.localeCompare(b.title,'ja'));
    for(const entry of entries){
      if(!days.has(entry.date))days.set(entry.date,[]);
      days.get(entry.date).push(entry);
      if(entry.date<today)overdue.push(entry);
    }
    return {days,overdue};
  }
  function mount(section,{getTasks,openTask,onRender}){
    if(!section)return null;
    const doc=section.ownerDocument;
    const byId=id=>section.querySelector('#'+id);
    const grid=byId('deadlineGrid'), detail=byId('deadlineDayDetail');
    const changeButtons=byId('deadlineModes');
    const previous=byId('deadlinePrevious'),next=byId('deadlineNext');
    const overdueHeading=byId('deadlineOverdueHeading'),overdueList=byId('deadlineOverdueList');
    const element=(tag,className,text)=>{
      const el=doc.createElement(tag);
      if(className)el.className=className;
      if(text!==undefined)el.textContent=text;
      return el;
    };
    let selected=localToday(),mode='week';
    function taskList(entries, showDate){
      if(!entries.length)return element('p','deadline-empty muted','締切のある未完了タスクはありません。');
      const ul=element('ul','deadline-list');
      for(const entry of entries){
        const li=element('li');
        const button=element('button','deadline-task-button');button.type='button';
        button.append(element('span','deadline-task-title',entry.title));
        const when=[showDate?shortDate(entry.date):'',entry.time].filter(Boolean).join(' ');
        if(when)button.append(element('span','deadline-task-time',when));
        button.addEventListener('click',()=>openTask(entry.id));
        li.append(button);ul.append(li);
      }
      return ul;
    }
    function refresh(focusDate){
      if(!section.classList.contains('active'))return;
      const today=localToday();
      const {days,overdue}=collect(getTasks(),today);
      const caption=byId('deadlinePeriod');
      const weekly=mode==='week';
      const keys=weekly?weekKeys(selected):monthKeys(selected);
      const heading=weekly
        ?fullDate(keys[0])+' 〜 '+(keys[0].slice(0,4)===keys[6].slice(0,4)?shortDate(keys[6]):fullDate(keys[6]))
        :Number(selected.slice(0,4))+'年'+Number(selected.slice(5,7))+'月';
      caption.textContent=heading;
      previous.setAttribute('aria-label',weekly?'前の週':'前の月');
      next.setAttribute('aria-label',weekly?'次の週':'次の月');
      for(const button of changeButtons.querySelectorAll('button')){
        button.setAttribute('aria-pressed',String(button.dataset.deadlineMode===mode));
      }
      overdueHeading.textContent='期限切れ '+overdue.length+'件';
      overdueList.replaceChildren(taskList(overdue,true));
      grid.classList.toggle('deadline-month',!weekly);
      const nodes=[];
      if(!weekly)for(const day of WEEKDAYS)nodes.push(element('div','deadline-weekday',day));
      for(const [index,key] of keys.entries()){
        const entries=days.get(key)||[];
        if(weekly){
          const day=element('div','deadline-week-card'+(key===today?' is-today':''));
          day.append(element('h3','deadline-week-title',WEEKDAYS[index]+' '+shortDate(key)));
          if(entries.length)day.append(taskList(entries,false));
          else day.append(element('p','deadline-empty muted','なし'));
          nodes.push(day);
        }else{
          const count=entries.length;
          const other=key.slice(0,7)!==selected.slice(0,7);
          const cell=element('button','deadline-month-day'+(other?' other-month':'')+(key===today?' is-today':''));
          cell.type='button';
          cell.dataset.deadlineDate=key;
          cell.setAttribute('aria-label',fullDate(key)+' '+count+'件');
          cell.setAttribute('aria-pressed',String(key===selected));
          if(key===today)cell.setAttribute('aria-current','date');
          cell.append(element('span','deadline-month-number',String(Number(key.slice(8,10)))));
          if(count)cell.append(element('span','deadline-count',count+'件'));
          cell.addEventListener('click',()=>{selected=key;refresh(key);});
          nodes.push(cell);
        }
      }
      grid.replaceChildren(...nodes);
      detail.hidden=weekly;
      if(weekly)detail.replaceChildren();
      else detail.replaceChildren(element('h3','deadline-week-title',fullDate(selected)+'の締切'),taskList(days.get(selected)||[],false));
      if(focusDate)grid.querySelector('[data-deadline-date="'+focusDate+'"]')?.focus();
      onRender?.();
    }
    changeButtons.addEventListener('click',event=>{
      const button=event.target.closest('[data-deadline-mode]');
      if(!button)return;
      mode=button.dataset.deadlineMode;
      refresh();
    });
    const go=delta=>{selected=mode==='week'?shiftDay(selected,delta*7):shiftMonth(selected,delta);refresh();};
    previous.addEventListener('click',()=>go(-1));
    next.addEventListener('click',()=>go(1));
    byId('deadlineToday').addEventListener('click',()=>{selected=localToday();refresh();});
    return {refresh};
  }
  const api={dateFromKey,shiftDay,shiftMonth,weekKeys,monthKeys,collect,mount};
  if(typeof module!=='undefined' && module.exports)module.exports=api;
  else root.SmartScheduleDeadlines=api;
})(globalThis);
