try{
  const __boot=document.getElementById('storageBootStatus');
  if(__boot)__boot.textContent+=' / JS実行開始';
}catch{}
const STORE_KEY='smartScheduleDataV1';
const BACKUP_KEY='smartScheduleDataBackupV1';
const HISTORY_KEY='smartScheduleHistoryV1';
const SAFETY_MARKER_KEY='smartScheduleHasDataEverV1';
const BACKUP_HISTORY_LIMIT=7;
// An exact match records a user-confirmed empty state without changing the
// main data or JSON backup format. A corrupt/changed main never matches.
const CONFIRMED_EMPTY_KEY='smartScheduleConfirmedEmptyV1';
let loadedMainRaw=null;
let storageConflict=false;
const STORAGE_CONFLICT_MESSAGE='別の画面で保存データが更新されました。この画面では保存できません。未保存の内容を控えてから再読み込みしてください。';
let persistenceLocked=false;
let loadSafetyReason='';
const WEEKDAYS=['日','月','火','水','木','金','土'];
const $=s=>document.querySelector(s);
const $$=s=>[...document.querySelectorAll(s)];
const pad=n=>String(n).padStart(2,'0');
const toDateKey=d=>d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());
const todayKey=()=>toDateKey(new Date());
const minutesToTime=m=>pad(Math.floor(m/60))+':'+pad(m%60);
const timeToMinutes=t=>{const [h,m]=(t||'00:00').split(':').map(Number);return h*60+m};
const fmtMin=m=>m>=60?(Math.floor(m/60)+'時間'+(m%60?m%60+'分':'')):m+'分';
const uuid=()=>crypto.randomUUID?crypto.randomUUID():Date.now()+'-'+Math.random();

const defaultState={
  tasks:[],
  settings:{weekdayStart:'16:00',weekdayEnd:'23:00',weekendStart:'09:00',weekendEnd:'23:00',defaultMinChunk:30},
  completionLog:{},
  manualPlacements:{},
  completedTimeline:{},
  memoNotes:[]
};
const hierarchy=globalThis.SmartScheduleHierarchy;
let state=load();
let todaySchedule=[];
let deadlineCalendar=null;

function repairLegacyDurationMismatch(){
  let changed=false;
  for(const t of validTasks()){
    if(t.status==='done'||hierarchy?.tracked(t))continue;
    const d=Number(t.duration||0);
    const r=Number(t.remainingMinutes??d);
    if(d>0 && r>0 && r<d && !(t.partialProgress===true)){
      t.remainingMinutes=d;
      changed=true;
    }
  }
  if(changed)save();
}
repairLegacyDurationMismatch();

function parseStoredJson(raw){
  if(!raw)return null;
  try{
    const p=JSON.parse(raw);
    return p&&typeof p==='object'?p:null;
  }catch{
    return null;
  }
}

function stateScore(p){
  if(!p||typeof p!=='object')return 0;
  const tasks=Array.isArray(p.tasks)?p.tasks.length:0;
  const memos=Array.isArray(p.memoNotes)?p.memoNotes.length:0;
  return tasks+memos+(Array.isArray(p.attentionItems)?p.attentionItems.length:0);
}

function readBackupHistory(){
  const raw=parseStoredJson(localStorage.getItem(HISTORY_KEY));
  if(!Array.isArray(raw))return [];
  return raw.filter(x=>x&&typeof x==='object'&&x.data&&typeof x.data==='object');
}

function writeBackupHistory(history){
  try{
    localStorage.setItem(HISTORY_KEY,JSON.stringify(history.slice(0,BACKUP_HISTORY_LIMIT)));
  }catch(err){
    console.warn('Backup history write failed',err);
  }
}

function pushHistorySnapshot(raw,parsed){
  if(!raw||stateScore(parsed)<=0)return;
  const history=readBackupHistory();
  const now=Date.now();
  const latest=history[0];
  const latestTime=latest?.savedAt?new Date(latest.savedAt).getTime():0;

  // Frequent drag/resize saves should not crowd out useful older recovery points.
  if(latest && Number.isFinite(latestTime) && now-latestTime<10*60*1000)return;

  history.unshift({
    savedAt:new Date(now).toISOString(),
    data:parsed
  });
  writeBackupHistory(history);
}

function normalizeLoadedState(raw){
  raw=raw&&typeof raw==='object'?raw:{};
  return {
    tasks:Array.isArray(raw.tasks)?raw.tasks:[],
    settings:{...defaultState.settings,...(raw.settings||{})},
    completionLog:raw.completionLog&&typeof raw.completionLog==='object'?raw.completionLog:{},
    manualPlacements:raw.manualPlacements&&typeof raw.manualPlacements==='object'?raw.manualPlacements:{},
    completedTimeline:raw.completedTimeline&&typeof raw.completedTimeline==='object'?raw.completedTimeline:{},
    memoNotes:Array.isArray(raw.memoNotes)?raw.memoNotes:[],
    attentionItems:Array.isArray(raw.attentionItems)?raw.attentionItems:[]
  };
}

function load(){
  const mainRaw=localStorage.getItem(STORE_KEY);
  loadedMainRaw=mainRaw;
  const backupRaw=localStorage.getItem(BACKUP_KEY);
  const mainParsed=parseStoredJson(mainRaw);
  const backupParsed=parseStoredJson(backupRaw);
  const history=readBackupHistory();
  const hadDataBefore=localStorage.getItem(SAFETY_MARKER_KEY)==='1';

  let chosen=mainParsed;
  const mainScore=stateScore(mainParsed);

  // A valid non-empty main state always wins. Old backups must never resurrect
  // intentionally deleted tasks merely because they contain more records.
  const confirmedEmpty=mainScore===0 && isConfirmedEmpty(mainRaw,mainParsed);
  if(!mainParsed || (mainScore===0 && hadDataBefore && !confirmedEmpty)){
    const candidates=[];
    if(stateScore(backupParsed)>0)candidates.push({source:'直前バックアップ',data:backupParsed,raw:backupRaw,savedAt:''});
    for(const item of history){
      if(stateScore(item.data)>0)candidates.push({source:'履歴バックアップ',data:item.data,raw:JSON.stringify(item.data),savedAt:item.savedAt||''});
    }

    candidates.sort((a,b)=>{
      const at=a.savedAt?new Date(a.savedAt).getTime():Number.MAX_SAFE_INTEGER;
      const bt=b.savedAt?new Date(b.savedAt).getTime():Number.MAX_SAFE_INTEGER;
      return bt-at;
    });

    const recovered=candidates[0];
    if(recovered){
      chosen=recovered.data;
      try{
        const recoveredRaw=JSON.stringify(chosen);
        if(!canWriteFromThisTab())return normalizeLoadedState(chosen);
        localStorage.setItem(STORE_KEY,recoveredRaw);
        loadedMainRaw=recoveredRaw;
        loadSafetyReason='保存データの異常を検知し、'+recovered.source+'から自動復旧しました。';
      }catch{
        persistenceLocked=true;
        loadSafetyReason='バックアップを表示していますが、復旧データを保存できませんでした。';
      }
    }else if(hadDataBefore){
      chosen=mainParsed||{};
      persistenceLocked=true;
      loadSafetyReason='以前のデータがある端末で0件状態を検知したため、自動保存を停止しました。';
    }
  }

  const normalized=normalizeLoadedState(chosen||{});
  if(stateScore(normalized)>0){
    try{localStorage.setItem(SAFETY_MARKER_KEY,'1');}catch{}
  }
  return normalized;
}

function isConfirmedEmpty(raw,parsed){
  return !!raw && !!parsed && Array.isArray(parsed.tasks) && parsed.tasks.length===0
    && Array.isArray(parsed.memoNotes) && parsed.memoNotes.length===0
    && Array.isArray(parsed.attentionItems) && parsed.attentionItems.length===0
    && localStorage.getItem(CONFIRMED_EMPTY_KEY)===raw;
}

function canWriteFromThisTab(){
  if(!storageConflict && localStorage.getItem(STORE_KEY)!==loadedMainRaw){
    storageConflict=true;
    persistenceLocked=true;
    loadSafetyReason=STORAGE_CONFLICT_MESSAGE;
    renderDataSafetyNotice();
  }
  return !storageConflict;
}

function notifySaveRejected(){
  alert(loadSafetyReason||'保存できませんでした。設定から保存状態をご確認ください。');
}

function save(options={}){
  const force=options.force===true;
  if(!canWriteFromThisTab())return false;
  const currentRaw=localStorage.getItem(STORE_KEY);
  const currentParsed=parseStoredJson(currentRaw);
  const currentScore=stateScore(currentParsed);
  const nextScore=stateScore(state);

  if(persistenceLocked && !force){
    console.error('Persistence is safety-locked; write blocked.');
    return false;
  }

  // Never let a transient render/load failure replace real data with an empty state.
  const deletion=options.deletion;
  const intentionalEmpty=nextScore===0 && currentScore===1 && deletion
    && Array.isArray(currentParsed[deletion.field])
    && currentParsed[deletion.field].some(item=>item?.id===deletion.id);
  const alreadyConfirmedEmpty=nextScore===0 && isConfirmedEmpty(currentRaw,currentParsed);
  if(nextScore===0 && !intentionalEmpty && !alreadyConfirmedEmpty
    && (currentScore>0 || localStorage.getItem(SAFETY_MARKER_KEY)==='1')){
    persistenceLocked=true;
    loadSafetyReason='0件状態による上書きを防止したため、自動保存を停止しました。';
    renderDataSafetyNotice?.();
    console.error('Blocked unsafe empty-state overwrite');
    return false;
  }

  if(currentRaw && currentScore>0){
    try{
      localStorage.setItem(BACKUP_KEY,currentRaw);
      pushHistorySnapshot(currentRaw,currentParsed);
      localStorage.setItem(SAFETY_MARKER_KEY,'1');
    }catch(err){
      console.warn('Backup write failed',err);
      if(intentionalEmpty){
        loadSafetyReason='削除前のバックアップを保存できなかったため、削除を中止しました。';
        renderDataSafetyNotice();
        return false;
      }
    }
  }

  if(!canWriteFromThisTab())return false;
  try{
    const nextRaw=JSON.stringify(state);
    // Leave the old marker alone when changing to nonempty, until the main
    // write succeeds. A failed last-item deletion cannot claim success.
    if(intentionalEmpty || alreadyConfirmedEmpty)localStorage.setItem(CONFIRMED_EMPTY_KEY,nextRaw);
    localStorage.setItem(STORE_KEY,nextRaw);
    loadedMainRaw=nextRaw;
    if(nextScore>0){
      try{
        localStorage.setItem(SAFETY_MARKER_KEY,'1');
        localStorage.removeItem(CONFIRMED_EMPTY_KEY);
      }catch(err){console.warn('Save marker update failed',err);}
    }
    return true;
  }catch(err){
    // An empty-to-empty change can fail after updating the exact-match
    // marker. Restore the old marker while the main is still unchanged.
    if(alreadyConfirmedEmpty && localStorage.getItem(STORE_KEY)===currentRaw){
      try{localStorage.setItem(CONFIRMED_EMPTY_KEY,currentRaw);}catch{}
    }
    loadSafetyReason='保存できませんでした。ブラウザの保存状態をご確認ください。';
    renderDataSafetyNotice();
    console.error('Main data save failed',err);
    return false;
  }
}

function deleteStoredItem(field,id){
  const previous=state[field];
  if(!id || !Array.isArray(previous) || !previous.some(item=>item?.id===id))return false;
  state[field]=previous.filter(item=>item?.id!==id);
  if(save({deletion:{field,id}}))return true;
  state[field]=previous;
  notifySaveRejected();
  return false;
}

function allTaskRecords(){
  return Array.isArray(state.tasks)?state.tasks.filter(t=>t&&typeof t==='object'&&typeof t.id==='string'): [];
}
function validTasks(){
  return allTaskRecords().filter(t=>t.taskKind!=='group');
}
function validMemos(){
  return Array.isArray(state.memoNotes)?state.memoNotes.filter(n=>n&&typeof n==='object'&&typeof n.id==='string'): [];
}
function parseDate(v){return v?new Date(v):null}
function daysBetween(a,b){
  const x=new Date(a);x.setHours(0,0,0,0); const y=new Date(b);y.setHours(0,0,0,0);
  return Math.floor((y-x)/86400000);
}
function dateInRange(k,a,b){return (!a||k>=a)&&(!b||k<=b)}
function isRecurringOn(task,date){
  const r=task.recurrence||'none'; if(r==='none') return true;
  const day=date.getDay();
  if(r==='daily') return true;
  if(r==='weekdays') return day>=1&&day<=5;
  if(r==='weekends') return day===0||day===6;
  if(r==='weekly') return (task.weekdays||[]).includes(day);
  return true;
}
function isDoneToday(task,k=todayKey()){return (task.completionDates||[]).includes(k)}

function hasProgressToday(task,k=todayKey()){
  return (task?.progressDates||[]).includes(k);
}
function isCompleted(task){
  if(!task||task.recurrence&&task.recurrence!=='none')return false;
  return hierarchy.tracked(task)?task.status==='done':task.remainingMinutes<=0 || task.status==='done';
}
function taskCarryoverDueKey(task){
  if(task.recurrence&&task.recurrence!=='none')return '';
  if(task.mode==='date')return task.startDate||'';
  if(task.mode==='range')return task.endDate||'';
  return '';
}

function taskIsOverdue(task,k=todayKey()){
  if(isCompleted(task))return false;
  const due=taskCarryoverDueKey(task);
  return !!due && k>due;
}

function taskOverdueDays(task,k=todayKey()){
  const due=taskCarryoverDueKey(task);
  if(!due)return 0;
  return Math.max(0,daysBetween(due,k));
}

function taskOverdueDetail(task,k=todayKey()){
  const due=taskCarryoverDueKey(task);
  if(!due||!taskIsOverdue(task,k))return '';
  const days=taskOverdueDays(task,k);
  return '期限：'+due.replaceAll('-','/')+' ・ '+days+'日超過 ・ 残り '+fmtMin(task.remainingMinutes??task.duration);
}

function taskActiveOn(task,k=todayKey()){
  if(isCompleted(task)||!isRecurringOn(task,new Date(k+'T12:00:00'))) return false;
  if(task.recurrence!=='none' && isDoneToday(task,k)) return false;

  if(task.recurrence&&task.recurrence!=='none'){
    if(task.startDate&&k<task.startDate)return false;
    if(task.mode==='range')return dateInRange(k,task.startDate,task.endDate);
    return true;
  }

  if(task.mode==='fixed') return task.startDate===k;
  if(task.mode==='date') return !!task.startDate && k>=task.startDate;
  if(task.mode==='range') return (!task.startDate||k>=task.startDate);
  if(task.mode==='auto') {
    if(task.startDate&&k<task.startDate) return false;
    if(task.deadline&&k>task.deadline.slice(0,10)) return true;
    return true;
  }
  return true;
}
function availableDays(task,fromKey=todayKey()){
  let end=task.endDate || (task.deadline?task.deadline.slice(0,10):fromKey);
  if(end<fromKey) return 1;
  let n=0,d=new Date(fromKey+'T12:00:00'),limit=0;
  while(toDateKey(d)<=end&&limit<366){
    if(isRecurringOn(task,d)) n++;
    d.setDate(d.getDate()+1);limit++;
  }
  return Math.max(1,n);
}
const DAILY_WORKLOAD_ALERT_MINUTES=20;

function taskDeadlineKey(task){
  if(task.deadline)return task.deadline.slice(0,10);
  if(task.endDate)return task.endDate;
  return '';
}

function deadlineDaysLeft(task,k=todayKey()){
  const end=taskDeadlineKey(task);
  if(!end)return null;
  return daysBetween(k,end);
}

function deadlineLabel(task,k=todayKey()){
  const d=deadlineDaysLeft(task,k);
  if(d===null)return '';
  if(d<0)return Math.abs(d)+'日超過';
  if(d===0)return '今日締切';
  if(d===1)return '明日締切';
  return 'あと'+d+'日';
}

function deadlineClass(task,k=todayKey()){
  const d=deadlineDaysLeft(task,k);
  if(d===null)return '';
  if(d<=0)return 'deadline-now';
  if(d<=2)return 'deadline-danger';
  if(d<=7)return 'deadline-soon';
  return 'deadline-normal';
}

function minimumLeadDays(minutes){
  const m=Math.max(0,Number(minutes||0));
  if(m<=30)return 3;
  if(m<=60)return 4;
  if(m<=120)return 5;
  if(m<=240)return 7;
  if(m<=480)return 10;
  return 14;
}

function requiredMinutesPerDay(task,k=todayKey()){
  const d=deadlineDaysLeft(task,k);
  if(d===null)return 0;
  const rem=Math.max(0,Number(task.remainingMinutes??task.duration??0));
  if(d<=0)return rem;
  return rem/Math.max(1,d);
}

function isNeglectedTask(task,k=todayKey()){
  if(isCompleted(task)||isDoneToday(task,k))return false;
  const d=deadlineDaysLeft(task,k);
  if(d===null)return false;
  if(d<=0)return true;

  const rem=Math.max(0,Number(task.remainingMinutes??task.duration??0));
  if(rem<=0)return false;

  const pace=requiredMinutesPerDay(task,k);
  const inLeadWindow=d<=minimumLeadDays(rem);

  // Long-future/light tasks remain dormant. A task becomes neglected when
  // its required daily pace reaches 20 min/day, or its minimum lead window
  // has been reached without being placed today.
  const placedToday=isManualPlaced(task.id,k) || todaySchedule.some(e=>e.taskId===task.id);
  const progressedToday=hasProgressToday(task,k);
  return (pace>=DAILY_WORKLOAD_ALERT_MINUTES || inLeadWindow) && !placedToday && !progressedToday;
}

function neglectedReason(task,k=todayKey()){
  const d=deadlineDaysLeft(task,k);
  const pace=Math.ceil(requiredMinutesPerDay(task,k));
  if(d!==null && d<=0)return d===0?'今日が締切です':'締切を過ぎています';
  if(pace>=DAILY_WORKLOAD_ALERT_MINUTES)return '残り'+fmtMin(task.remainingMinutes??task.duration)+'・1日約'+pace+'分必要';
  return '着手推奨期間に入っています';
}

function urgency(task){
  const now=todayKey();
  const end=task.endDate || (task.deadline?task.deadline.slice(0,10):null);
  if(!end) return 15;
  const days=daysBetween(now,end);
  if(days<=0) return 100;
  if(days===1) return 80;
  if(days<=3) return 60;
  if(days<=7) return 40;
  return Math.max(10,30-days);
}
function targetForToday(task){
  const rem=Math.max(0,task.remainingMinutes??task.duration);
  if(task.mode==='fixed'||task.mode==='date') return rem;
  const days=availableDays(task);
  let base=Math.ceil(rem/days);
  if(days>1) base=Math.ceil(base*1.15/5)*5;
  return Math.min(rem,task.maxPerDay||120,Math.max(task.minChunk||state.settings.defaultMinChunk,base));
}
function priority(task){
  const rem=Math.max(1,task.remainingMinutes??task.duration);
  const days=availableDays(task);
  const pressure=Math.min(100,(rem/Math.max(1,days*60))*35);
  return urgency(task)+(task.importance||3)*12+pressure+(task.deferCount||0)*8+(task.mode==='range'?8:0);
}
function priorityClass(task){
  if(urgency(task)>=80 || targetForToday(task)>=Math.max(1,task.remainingMinutes||task.duration)) return 'must';
  if(priority(task)>=80) return 'recommended';
  return 'optional';
}
function labelPriority(task){
  const c=priorityClass(task); return c==='must'?'🔴 今日必須':c==='recommended'?'🟠 今日推奨':'🟡 余裕があれば';
}
function workWindow(date=new Date()){
  const weekend=[0,6].includes(date.getDay());
  return [timeToMinutes(weekend?state.settings.weekendStart:state.settings.weekdayStart),timeToMinutes(weekend?state.settings.weekendEnd:state.settings.weekdayEnd)];
}
function subtractSlot(slots,s,e){
  const out=[];
  for(const [a,b] of slots){
    if(e<=a||s>=b){out.push([a,b]);continue}
    if(s>a)out.push([a,s]); if(e<b)out.push([e,b]);
  }
  return out.filter(([a,b])=>b-a>=5);
}
function bestSlot(slots,len){
  let candidates=slots.map((s,i)=>({i,gap:s[1]-s[0],s})).filter(x=>x.gap>=len);
  candidates.sort((a,b)=>(a.gap-len)-(b.gap-len)||a.s[0]-b.s[0]);
  return candidates[0]||null;
}
function getManualPlacements(k=todayKey()){
  if(!state.manualPlacements)state.manualPlacements={};
  if(!state.manualPlacements[k])state.manualPlacements[k]={};
  return state.manualPlacements[k];
}
function isManualPlaced(taskId,k=todayKey()){
  return Number.isFinite(Number(getManualPlacements(k)[taskId]));
}
function clearManualPlacement(taskId,k=todayKey()){
  delete getManualPlacements(k)[taskId];
  save();
  buildTodayPlanner();
}
function overlaps(aStart,aEnd,bStart,bEnd){
  return aStart<bEnd&&aEnd>bStart;
}
function moveTaskTo(taskId,newStart){
  const t=taskById(taskId); if(!t)return;
  const [ws,we]=workWindow();
  const len=Math.max(5,t.remainingMinutes??t.duration);
  newStart=Math.round(Number(newStart)/30)*30;
  newStart=Math.max(ws,Math.min(we-len,newStart));

  const placements=getManualPlacements();
  placements[taskId]=newStart;
  save();
  buildTodayPlanner();
}

function shiftTask(taskId,delta){
  const e=todaySchedule.find(x=>x.taskId===taskId);
  if(e)moveTaskTo(taskId,e.start+delta);
}

function buildTodayPlanner(){
  const k=todayKey();
  const entries=[];
  const placements=getManualPlacements(k);
  const [ws,we]=workWindow();

  const fixed=validTasks().filter(t=>taskActiveOn(t,k)&&t.mode==='fixed');
  for(const t of fixed){
    const s=timeToMinutes(t.fixedStart||'09:00');
    const len=Math.max(5,t.remainingMinutes??t.duration);
    entries.push({taskId:t.id,start:s,end:s+len,minutes:len,fixed:true,manual:false,priority:'must'});
  }

  const manual=validTasks()
    .filter(t=>taskActiveOn(t,k)&&t.mode!=='fixed'&&isManualPlaced(t.id,k))
    .sort((a,b)=>Number(placements[a.id])-Number(placements[b.id]));

  for(const t of manual){
    const len=Math.max(5,t.remainingMinutes??t.duration);
    let s=Number(placements[t.id]);
    s=Math.max(ws,Math.min(we-len,s));
    placements[t.id]=s;
    entries.push({taskId:t.id,start:s,end:s+len,minutes:len,fixed:false,manual:true,priority:priorityClass(t)});
  }

  // Recover tasks completed before completedTimeline snapshots existed.
  state.completedTimeline=state.completedTimeline||{};
  state.completedTimeline[k]=state.completedTimeline[k]||{};
  const completedForDay=state.completedTimeline[k];

  for(const t of validTasks()){
    if(completedForDay[t.id])continue;

    const doneToday=(t.recurrence&&t.recurrence!=='none')
      ? isDoneToday(t,k)
      : (isCompleted(t) && (
          (t.mode==='date' || t.mode==='fixed') ? t.startDate===k :
          t.mode==='range' ? dateInRange(k,t.startDate,t.endDate) :
          true
        ));

    if(!doneToday)continue;

    let start=null;
    let fixed=t.mode==='fixed';
    let manual=false;

    if(fixed){
      start=timeToMinutes(t.fixedStart||'09:00');
    }else if(Object.prototype.hasOwnProperty.call(placements,t.id)){
      start=Number(placements[t.id]);
      manual=true;
    }

    if(!Number.isFinite(start))continue;

    const len=Math.max(5,Number(t.duration||30));
    completedForDay[t.id]={
      start,
      end:start+len,
      minutes:len,
      fixed,
      manual,
      priority:fixed?'must':'optional',
      beforeRemaining:len,
      beforeStatus:'open',
      legacyRecovered:true,
      completedAt:new Date().toISOString()
    };
  }

  for(const [taskId,snapshot] of Object.entries(completedForDay)){
    if(entries.some(e=>e.taskId===taskId))continue;
    const t=taskById(taskId); if(!t)continue;
    const start=Number(snapshot.start);
    const end=Number(snapshot.end);
    if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start)continue;
    entries.push({
      taskId,
      start,
      end,
      minutes:Number(snapshot.minutes)||Math.max(5,end-start),
      fixed:!!snapshot.fixed,
      manual:!!snapshot.manual,
      priority:snapshot.priority||'optional',
      completed:true
    });
  }

  entries.sort((a,b)=>a.start-b.start);
  todaySchedule=entries;
  render();
}

function scheduleToday(){
  buildTodayPlanner();
}
function plannedTaskMinutes(){return todaySchedule.reduce((s,x)=>s+x.minutes,0)}
function taskById(id){return validTasks().find(t=>t.id===id)}

function renderDataSafetyNotice(){
  const el=$('#dataSafetyBanner'); if(!el)return;
  if(!loadSafetyReason && !persistenceLocked){
    el.classList.add('hidden');
    return;
  }
  el.textContent=(persistenceLocked?'安全停止：':'データ保全：')+loadSafetyReason;
  el.classList.toggle('safety-stop',persistenceLocked);
  el.classList.remove('hidden');
}

function reportRenderError(step,err){
  console.error('Smart Schedule render error at '+step,err);
  const banner=$('#overloadBanner');
  if(banner){
    banner.textContent='表示エラー：'+step+' / '+(err?.message||String(err));
    banner.dataset.renderError='1';
    banner.classList.remove('hidden');
  }
}

function safeRenderStep(step,fn){
  try{fn();return true}
  catch(err){reportRenderError(step,err);return false}
}

function render(){
  safeRenderStep('基本情報',()=>{
    $('#todayLabel').textContent=new Date().toLocaleDateString('ja-JP',{year:'numeric',month:'long',day:'numeric',weekday:'short'});
    const active=validTasks().filter(t=>taskActiveOn(t));
    const done=validTasks().filter(t=>isDoneToday(t)||isCompleted(t));
    $('#plannedMinutes').textContent=fmtMin(plannedTaskMinutes());
    $('#doneCount').textContent=done.length+' / '+(active.length+done.length);
    $('#mustCount').textContent=active.filter(t=>priorityClass(t)==='must').length+'件';
    const [ws,we]=workWindow();
    $('#freeMinutes').textContent=fmtMin(Math.max(0,we-ws-plannedTaskMinutes()));
  });

  safeRenderStep('時間割',renderTimeline);
  safeRenderStep('留意事項',renderAttentionItems);
  safeRenderStep('付箋',renderMemoBoard);
  safeRenderStep('今日のTODO',renderTodayTasks);
  safeRenderStep('タスク一覧',renderAllTasks);
  safeRenderStep('締切一覧',()=>deadlineCalendar?.refresh());
  safeRenderStep('次にやること',renderNext);
  safeRenderStep('放置中タスク',renderNeglectedTasks);
  safeRenderStep('警告表示',renderOverload);
  safeRenderStep('設定',loadSettings);
  renderDataSafetyNotice();
  requestAnimationFrame(applyViewportScale);
}
function renderNeglectedTasks(){
  const section=$('#neglectedSection');
  const box=$('#neglectedTasks');
  const count=$('#neglectedCount');
  if(!section||!box||!count)return;

  const items=validTasks()
    .filter(t=>isNeglectedTask(t))
    .sort((a,b)=>{
      const ad=deadlineDaysLeft(a), bd=deadlineDaysLeft(b);
      if(ad!==bd)return (ad??9999)-(bd??9999);
      return requiredMinutesPerDay(b)-requiredMinutesPerDay(a);
    });

  count.textContent=items.length+'件';
  section.classList.toggle('hidden',items.length===0);

  box.innerHTML=items.map(t=>{
    const dl=deadlineLabel(t);
    return '<button type="button" class="neglected-task-item" data-edit="'+t.id+'">'+
      '<span class="neglected-task-main"><strong>'+esc(t.title)+'</strong><small>'+esc(neglectedReason(t))+'</small></span>'+
      '<span class="neglected-task-deadline '+deadlineClass(t)+'">'+esc(dl)+'</span>'+
    '</button>';
  }).join('');
}

function renderOverload(){
  const el=$('#overloadBanner');
  if(el && !el.dataset.renderError)el.classList.add('hidden');
}
function computeTimelineLanes(entries){
  const sorted=entries
    .filter(e=>Number.isFinite(e.start)&&Number.isFinite(e.end)&&e.end>e.start)
    .map((e,i)=>({e,i}))
    .sort((a,b)=>a.e.start-b.e.start||a.e.end-b.e.end);

  const result=new Map();
  let component=[];
  let componentEnd=-Infinity;

  const flush=()=>{
    if(!component.length)return;
    const active=[];
    let maxCols=1;

    for(const item of component){
      for(let i=active.length-1;i>=0;i--){
        if(active[i].end<=item.e.start)active.splice(i,1);
      }
      const used=new Set(active.map(x=>x.col));
      let col=0;
      while(used.has(col))col++;
      active.push({end:item.e.end,col});
      item.col=col;
      maxCols=Math.max(maxCols,col+1);
    }

    for(const item of component){
      result.set(item.e.taskId,{col:item.col||0,total:maxCols,overlap:maxCols>1});
    }
    component=[];
    componentEnd=-Infinity;
  };

  for(const item of sorted){
    if(component.length && item.e.start>=componentEnd)flush();
    component.push(item);
    componentEnd=Math.max(componentEnd,item.e.end);
  }
  flush();
  return result;
}

function renderTimeline(){
  const box=$('#timeline');
  const [ws,we]=workWindow();
  const pxPer30=48;
  const totalHeight=Math.max(96,((we-ws)/30)*pxPer30);

  const trayTasks=validTasks()
    .filter(t=>taskActiveOn(t)&&t.mode!=='fixed'&&!isManualPlaced(t.id))
    .sort((a,b)=>{
      const ao=taskIsOverdue(a), bo=taskIsOverdue(b);
      if(ao!==bo)return ao?-1:1;
      return priority(b)-priority(a);
    });

  const tray=trayTasks.length
    ? trayTasks.map(t=>{
        const overdue=taskIsOverdue(t);
        return '<div class="task-sticky'+(overdue?' overdue':'')+'" data-tray-task="'+t.id+'" tabindex="0">'+
          '<span class="sticky-title">'+esc(t.title)+'</span>'+
          '<span class="sticky-meta">'+fmtMin(t.remainingMinutes??t.duration)+' ・ '+'★'.repeat(t.importance||3)+(overdue?' ・ <b class="tray-overdue-badge">期限切れ</b>':(deadlineLabel(t)?' ・ '+deadlineLabel(t):''))+'</span>'+
          '<button type="button" data-place="'+t.id+'" title="時刻を入力して配置">配置</button>'+
        '</div>';
      }).join('')
    : '<div class="tray-empty">今日の未配置タスクはありません。</div>';

  let labels='';
  for(let m=ws;m<=we;m+=30){
    const major=m%60===0;
    labels+='<div class="planner-time '+(major?'major':'')+'" style="top:'+(((m-ws)/30)*pxPer30)+'px">'+(major?minutesToTime(m):'')+'</div>';
  }

  let cards='';
  const laneMap=computeTimelineLanes(todaySchedule);
  for(const e of todaySchedule){
    if(e.start<ws||e.start>=we)continue;
    const top=((e.start-ws)/30)*pxPer30;
    const height=Math.max(18,((e.end-e.start)/30)*pxPer30);
    const t=taskById(e.taskId); if(!t)continue;
    const cls=e.fixed?'fixed':'manual';
    const compact=e.minutes<=30?' compact':'';
    const completed=e.completed?' completed':'';
    const progressed=!e.completed&&hasProgressToday(t)?' progressed':'';
    const lane=laneMap.get(e.taskId)||{col:0,total:1,overlap:false};
    const laneStyle=lane.overlap?'left:calc('+ (100*lane.col/lane.total)+'% + 4px);width:calc('+ (100/lane.total)+'% - 8px);right:auto;':'';
    cards+='<article class="planner-task '+cls+compact+completed+progressed+(lane.overlap?' planner-overlap':'')+'" data-planner-task="'+t.id+'" style="top:'+top+'px;height:'+height+'px;'+laneStyle+'">'+
      '<button type="button" class="drag-handle" data-drag="'+t.id+'" aria-label="'+esc(t.title)+'を時間移動">⋮⋮</button>'+
      '<div class="planner-task-time">'+minutesToTime(e.start)+'〜'+minutesToTime(e.end)+'</div>'+
      '<button type="button" class="planner-task-body planner-detail-button" data-edit="'+esc(t.id)+'" title="'+esc(t.title)+'（クリックで詳細を表示）" aria-label="'+esc(t.title)+'の詳細を表示"><b>'+esc(t.title)+'</b><span class="meta">'+fmtMin(e.minutes)+(deadlineLabel(t)?' ・ '+deadlineLabel(t):'')+'</span></button>'+
      '<div class="planner-task-actions">'+
        (e.completed
          ? ''
          : ((!e.fixed?'<button type="button" data-auto="'+t.id+'">戻す</button>':'')+
            (hasProgressToday(t)
              ? '<span class="planner-progress-label">今日はOK ✓</span>'
              : '<button type="button" class="planner-progress-btn" data-progress="'+t.id+'">今日はOK</button>')+
            '<button type="button" data-done="'+t.id+'" data-min="'+e.minutes+'">完了</button>'))+
      '</div>'+
      (e.completed?'<button type="button" class="planner-undo-done planner-undo-outside" data-undo-done="'+t.id+'">完了を取り消す</button>':'')+
      '</article>';
  }

  box.innerHTML=
    '<div class="task-tray-section">'+
      '<div class="tray-head"><b>今日のタスク置き場</b><span>付箋を下の時間割へドラッグしてください</span></div>'+
      '<div class="task-tray">'+tray+'</div>'+
    '</div>'+
    '<div class="planner-wrap"><div class="planner-labels" style="height:'+totalHeight+'px">'+labels+'</div>'+
    '<div class="planner-canvas" style="height:'+totalHeight+'px" data-ws="'+ws+'" data-px="'+pxPer30+'">'+cards+'</div></div>';

  setupPlannerDragging();
  setupTrayDragging();
}

function setupPlannerDragging(){
  const canvas=$('.planner-canvas'); if(!canvas)return;
  $$('.drag-handle').forEach(handle=>{
    handle.addEventListener('pointerdown',e=>{
      if(e.button!==undefined&&e.button!==0)return;
      const id=handle.dataset.drag;
      const card=handle.closest('.planner-task');
      const entry=todaySchedule.find(x=>x.taskId===id);
      if(!card||!entry||entry.fixed)return;
      e.preventDefault();
      handle.setPointerCapture?.(e.pointerId);
      const startY=e.clientY;
      const original=entry.start;
      card.classList.add('dragging');

      const move=ev=>{
        const dy=ev.clientY-startY;
        const delta=Math.round(dy/48)*30;
        card.style.transform='translateY('+(delta/30*48)+'px)';
      };
      const up=ev=>{
        handle.releasePointerCapture?.(e.pointerId);
        handle.removeEventListener('pointermove',move);
        handle.removeEventListener('pointerup',up);
        handle.removeEventListener('pointercancel',up);
        card.classList.remove('dragging');
        const dy=ev.clientY-startY;
        const delta=Math.round(dy/48)*30;
        moveTaskTo(id,original+delta);
      };
      handle.addEventListener('pointermove',move);
      handle.addEventListener('pointerup',up);
      handle.addEventListener('pointercancel',up);
    });
  });
}

function setupTrayDragging(){
  const canvas=$('.planner-canvas'); if(!canvas)return;

  $$('[data-tray-task]').forEach(sticky=>{
    sticky.addEventListener('click',e=>{
      if(e.target.closest('button'))return;
      if(sticky.dataset.wasDragged==='1'){
        sticky.dataset.wasDragged='0';
        return;
      }
      const t=taskById(sticky.dataset.trayTask);
      if(t)openTask(t);
    });

    sticky.addEventListener('pointerdown',e=>{
      if(e.target.closest('button'))return;
      if(e.button!==undefined&&e.button!==0)return;
      const id=sticky.dataset.trayTask;
      const t=taskById(id); if(!t)return;
      e.preventDefault();
      sticky.dataset.wasDragged='0';
      const dragStartX=e.clientX;
      const dragStartY=e.clientY;

      const ghost=document.createElement('div');
      ghost.className='sticky-ghost';
      ghost.textContent=t.title+' ・ '+fmtMin(t.remainingMinutes??t.duration);
      document.body.appendChild(ghost);

      const move=ev=>{
        if(Math.hypot(ev.clientX-dragStartX,ev.clientY-dragStartY)>5)sticky.dataset.wasDragged='1';
        ghost.style.left=(ev.clientX+12)+'px';
        ghost.style.top=(ev.clientY+12)+'px';
      };
      move(e);

      const up=ev=>{
        document.removeEventListener('pointermove',move);
        document.removeEventListener('pointerup',up);
        document.removeEventListener('pointercancel',up);
        ghost.remove();

        const rect=canvas.getBoundingClientRect();
        if(ev.clientX<rect.left||ev.clientX>rect.right||ev.clientY<rect.top||ev.clientY>rect.bottom)return;
        const ws=Number(canvas.dataset.ws);
        const px=Number(canvas.dataset.px);
        const offset=Math.max(0,ev.clientY-rect.top);
        const start=ws+Math.round(offset/px)*30;
        moveTaskTo(id,start);
      };

      document.addEventListener('pointermove',move);
      document.addEventListener('pointerup',up);
      document.addEventListener('pointercancel',up);
    });
  });
}

function promptPlaceTask(id){
  const t=taskById(id); if(!t)return;
  const [ws]=workWindow();
  const v=prompt('開始時刻を入力してください（例 18:30）',minutesToTime(ws));
  if(!v)return;
  if(!/^([01]?\d|2[0-3]):[0-5]\d$/.test(v)){
    alert('時刻は 18:30 のように入力してください。');
    return;
  }
  moveTaskTo(id,timeToMinutes(v));
}
let selectedMemoIds=new Set();

function applyMemoSelectionClasses(){
  $$('.memo-note').forEach(el=>{
    el.classList.toggle('selected',selectedMemoIds.has(el.dataset.memoId));
  });
}

function setSingleMemoSelection(id){
  selectedMemoIds=new Set(id?[id]:[]);
  applyMemoSelectionClasses();
}

function toggleMemoSelection(id){
  if(selectedMemoIds.has(id))selectedMemoIds.delete(id);
  else selectedMemoIds.add(id);
  applyMemoSelectionClasses();
}

let activeMemoEditor=null;
function startInlineMemoEdit(note,el){
  if(!note||!el||activeMemoEditor)return;
  const textEl=el.querySelector('.memo-note-text');
  const format=window.SmartScheduleMemoFormat;
  if(!format)return;
  activeMemoEditor=format.start(textEl,note,{
    save:({text,runs})=>{
      const original=note.text,originalRuns=note.formatRuns;
      if(text===(original||'')&&JSON.stringify(runs)===JSON.stringify(format.normalize(original||'',originalRuns)))return true;
      note.text=text;format.setNoteRuns(note,runs);
      if(save())return true;
      note.text=original;
      if(originalRuns===undefined)delete note.formatRuns;
      else note.formatRuns=originalRuns;
      notifySaveRejected();
      return false;
    },
    cancel:()=>{activeMemoEditor=null;renderMemoBoard();}
  });
}

function memoColorClass(color){
  return ['red','yellow','green','blue'].includes(color)?color:'green';
}

function bringMemoToFront(note,el){
  if(!note||!el)return;
  const maxZ=Math.max(0,...(state.memoNotes||[]).map(n=>Number(n.z)||0));
  note.z=maxZ+1;
  el.style.zIndex=String(note.z);
  save();
}

function renderMemoBoard(){
  if(activeMemoEditor)return;
  const board=$('#memoBoard'); if(!board)return;
  board.innerHTML='';
  const notes=validMemos();
  const maxW=Math.max(260,board.clientWidth||360);

  for(const note of notes){
    const el=document.createElement('article');
    el.className='memo-note memo-'+memoColorClass(note.color)+(note.important?' important':'');
    el.dataset.memoId=note.id;

    const w=Math.max(180,Math.min(Number(note.w)||260,maxW-12));
    const h=Math.max(88,Number(note.h)||115);
    const x=Math.max(0,Math.min(Number(note.x)||10,Math.max(0,maxW-w-6)));
    const y=Math.max(0,Number(note.y)||10);

    note.w=w;note.h=h;note.x=x;note.y=y;
    if(!Number.isFinite(Number(note.z)))note.z=notes.indexOf(note)+1;
    el.style.left=x+'px';
    el.style.top=y+'px';
    el.style.width=w+'px';
    el.style.height=h+'px';
    el.style.zIndex=String(note.z);

    el.addEventListener('pointerdown',e=>{
      if(e.target.closest('.memo-note-text')?.isContentEditable)return;
      bringMemoToFront(note,el);
    });

    el.addEventListener('click',e=>{
      if(e.target.closest('button')||e.target.closest('.memo-resize-handle'))return;
      if(e.shiftKey)toggleMemoSelection(note.id);
      else if(!selectedMemoIds.has(note.id))setSingleMemoSelection(note.id);
    });

    el.addEventListener('dblclick',e=>{
      const textEl=e.target.closest('.memo-note-text');
      if(!textEl)return;
      e.preventDefault();
      e.stopPropagation();
      setSingleMemoSelection(note.id);
      startInlineMemoEdit(note,el);
    });

    el.innerHTML=
      '<div class="memo-note-bar" data-memo-drag="'+note.id+'">'+
        '<span class="memo-grip">⋮⋮</span>'+
        '<span class="memo-note-label">付箋</span>'+
        '<div class="memo-note-actions">'+
          '<button type="button" class="memo-important-toggle'+(note.important?' active':'')+'" data-toggle-important="'+note.id+'" aria-label="重要を切り替え">!</button>'+
          '<button type="button" class="memo-mini-btn" data-edit-memo="'+note.id+'">編集</button>'+
          '<button type="button" class="memo-delete-x" data-delete-memo="'+note.id+'" aria-label="付箋を削除">×</button>'+
        '</div>'+
      '</div>'+
      '<div class="memo-note-text"></div>'+
      '<span class="memo-resize-handle resize-n" data-resize="n"></span>'+
      '<span class="memo-resize-handle resize-e" data-resize="e"></span>'+
      '<span class="memo-resize-handle resize-s" data-resize="s"></span>'+
      '<span class="memo-resize-handle resize-w" data-resize="w"></span>'+
      '<span class="memo-resize-handle resize-ne" data-resize="ne"></span>'+
      '<span class="memo-resize-handle resize-se" data-resize="se"></span>'+
      '<span class="memo-resize-handle resize-sw" data-resize="sw"></span>'+
      '<span class="memo-resize-handle resize-nw" data-resize="nw"></span>';

    const body=el.querySelector('.memo-note-text');
    if(window.SmartScheduleMemoFormat)window.SmartScheduleMemoFormat.renderNote(body,note.text||'',note.formatRuns);
    else body.textContent=note.text||'';
    board.appendChild(el);
  }
  applyMemoSelectionClasses();
  setupMemoDragging();
  setupMemoResizing();
}

let dialogMemoEditor=null;
function closeMemoDraft(){
  dialogMemoEditor?.finish(false);
  dialogMemoEditor=null;
}
function openMemo(note=null){
  if(activeMemoEditor&&!activeMemoEditor.finish(true))return;
  closeMemoDraft();
  $('#memoForm').reset();
  $('#memoId').value=note?.id||'';
  $('#memoDialogTitle').textContent=note?'付箋を編集':'付箋を作成';
  $('#memoText').value=note?.text||'';
  const color=note?.color||'green';
  const radio=document.querySelector('input[name="memoColor"][value="'+color+'"]');
  if(radio)radio.checked=true;
  const important=$('#memoImportant'); if(important)important.checked=!!note?.important;
  $('#deleteMemoBtn').classList.toggle('hidden',!note);
  const dialog=$('#memoDialog'),area=$('#memoText'),rich=$('#memoRichText'),host=$('#memoDialogToolbar');
  const format=window.SmartScheduleMemoFormat;
  const canFormat=typeof format?.startDocked==='function';
  area.disabled=area.hidden=canFormat;
  rich.hidden=host.hidden=!canFormat;
  const status=$('#memoDialogStatus');
  status.textContent='';status.hidden=true;
  dialog.showModal();
  if(canFormat){
    dialogMemoEditor=format.startDocked(rich,note||{text:''},host,()=>$('#memoForm').requestSubmit());
  }else area.focus();
}

function saveMemo(){
  const id=$('#memoId').value;
  const draft=dialogMemoEditor?.readDraft();
  const rawText=draft?.text??$('#memoText').value;
  const color=document.querySelector('input[name="memoColor"]:checked')?.value||'green';
  const important=!!$('#memoImportant')?.checked;
  const old=id?state.memoNotes.find(n=>n.id===id):null;

  const status=$('#memoDialogStatus');
  const limit=Math.max($('#memoText').maxLength,(old?.text||'').length);
  const message=!rawText.trim()?'付箋に書く内容を入力してください。':
    (rawText.length>limit?'本文は'+limit+'文字以内で入力してください。':'');
  status.textContent=message;status.hidden=!message;
  if(message){(draft?$('#memoRichText'):$('#memoText')).focus();return;}

  const oldNotes=state.memoNotes;
  const count=oldNotes.length;
  const textValue=old?rawText:rawText.trim();
  const next=old?{...old,text:textValue,color,important}:{
    id:uuid(),text:textValue,color,important,
    x:12+(count%3)*28,y:12+(count%5)*26,w:260,h:115,
    z:Math.max(0,...oldNotes.map(n=>Number(n.z)||0))+1,createdAt:new Date().toISOString()
  };
  const format=window.SmartScheduleMemoFormat;
  if(draft&&format){
    const leading=old?0:rawText.length-rawText.trimStart().length;
    format.setNoteRuns(next,draft.runs.map(run=>({...run,start:Math.max(0,run.start-leading),end:Math.min(textValue.length,run.end-leading)})));
  }else if(old&&format&&textValue!==(old.text||'')){
    format.setNoteRuns(next,format.rebase(old.text||'',textValue,old.formatRuns));
  }
  state.memoNotes=old?oldNotes.map(note=>note===old?next:note):[...oldNotes,next];
  if(!save()){state.memoNotes=oldNotes;notifySaveRejected();return;}
  $('#memoDialog').close();
  renderMemoBoard();
}

function toggleMemoImportant(id){
  const note=state.memoNotes.find(n=>n.id===id); if(!note)return;
  note.important=!note.important;
  save();
  renderMemoBoard();
}

function deleteMemo(){
  const id=$('#memoId').value;
  if(!id)return;
  if(!confirm('この付箋を削除しますか？'))return;
  if(!deleteStoredItem('memoNotes',id))return;
  $('#memoDialog').close();
  renderMemoBoard();
}

function setupMemoDragging(){
  const board=$('#memoBoard'); if(!board)return;
  $$('[data-memo-drag]').forEach(bar=>{
    bar.addEventListener('pointerdown',e=>{
      if(e.target.closest('button'))return;
      if(e.button!==undefined&&e.button!==0)return;

      const id=bar.dataset.memoDrag;
      const note=state.memoNotes.find(n=>n.id===id);
      const el=bar.closest('.memo-note');
      if(!note||!el)return;

      if(e.shiftKey){
        e.preventDefault();
        toggleMemoSelection(id);
        return;
      }

      if(!selectedMemoIds.has(id))setSingleMemoSelection(id);
      bringMemoToFront(note,el);

      const movingIds=[...selectedMemoIds].filter(x=>state.memoNotes.some(n=>n.id===x));
      if(!movingIds.includes(id))movingIds.push(id);

      const items=movingIds.map(mid=>{
        const n=state.memoNotes.find(x=>x.id===mid);
        const node=board.querySelector('.memo-note[data-memo-id="'+CSS.escape(mid)+'"]');
        return n&&node?{
          note:n,
          el:node,
          x:Number(n.x)||0,
          y:Number(n.y)||0,
          w:node.offsetWidth,
          h:node.offsetHeight
        }:null;
      }).filter(Boolean);
      if(!items.length)return;

      e.preventDefault();
      bar.setPointerCapture?.(e.pointerId);

      const rect=board.getBoundingClientRect();
      const scaleX=rect.width/Math.max(1,board.offsetWidth);
      const scaleY=rect.height/Math.max(1,board.offsetHeight);
      const startX=e.clientX;
      const startY=e.clientY;

      let minDx=-Infinity,maxDx=Infinity,minDy=-Infinity,maxDy=Infinity;
      for(const item of items){
        minDx=Math.max(minDx,-item.x);
        maxDx=Math.min(maxDx,board.offsetWidth-item.w-item.x);
        minDy=Math.max(minDy,-item.y);
        maxDy=Math.min(maxDy,board.offsetHeight-item.h-item.y);
        item.el.classList.add('moving');
      }

      const delta=ev=>{
        let dx=(ev.clientX-startX)/Math.max(.01,scaleX);
        let dy=(ev.clientY-startY)/Math.max(.01,scaleY);
        dx=Math.max(minDx,Math.min(maxDx,dx));
        dy=Math.max(minDy,Math.min(maxDy,dy));
        return {dx,dy};
      };

      const move=ev=>{
        const {dx,dy}=delta(ev);
        for(const item of items){
          item.el.style.left=(item.x+dx)+'px';
          item.el.style.top=(item.y+dy)+'px';
        }
      };

      const up=ev=>{
        bar.releasePointerCapture?.(e.pointerId);
        bar.removeEventListener('pointermove',move);
        bar.removeEventListener('pointerup',up);
        bar.removeEventListener('pointercancel',up);
        const {dx,dy}=delta(ev);
        for(const item of items){
          item.el.classList.remove('moving');
          item.note.x=Math.round(item.x+dx);
          item.note.y=Math.round(item.y+dy);
        }
        save();
        renderMemoBoard();
      };

      bar.addEventListener('pointermove',move);
      bar.addEventListener('pointerup',up);
      bar.addEventListener('pointercancel',up);
    });
  });
}

function setupMemoResizing(){
  const board=$('#memoBoard'); if(!board)return;
  $$('.memo-resize-handle').forEach(handle=>{
    handle.addEventListener('pointerdown',e=>{
      if(e.button!==undefined&&e.button!==0)return;
      const el=handle.closest('.memo-note');
      const id=el?.dataset.memoId;
      const note=state.memoNotes.find(n=>n.id===id);
      if(!el||!note)return;

      bringMemoToFront(note,el);
      e.preventDefault();
      e.stopPropagation();
      handle.setPointerCapture?.(e.pointerId);

      const dir=handle.dataset.resize||'se';
      const boardRect=board.getBoundingClientRect();
      const scaleX=boardRect.width/Math.max(1,board.offsetWidth);
      const scaleY=boardRect.height/Math.max(1,board.offsetHeight);

      const startX=e.clientX;
      const startY=e.clientY;
      const startW=el.offsetWidth;
      const startH=el.offsetHeight;
      const startLeft=Number(note.x)||0;
      const startTop=Number(note.y)||0;
      const minW=180;
      const minH=88;
      el.classList.add('resizing');

      const calc=ev=>{
        const dx=(ev.clientX-startX)/Math.max(.01,scaleX);
        const dy=(ev.clientY-startY)/Math.max(.01,scaleY);

        let left=startLeft;
        let top=startTop;
        let width=startW;
        let height=startH;

        if(dir.includes('e')){
          width=Math.max(minW,startW+dx);
        }
        if(dir.includes('s')){
          height=Math.max(minH,startH+dy);
        }
        if(dir.includes('w')){
          const proposed=Math.max(minW,startW-dx);
          left=startLeft+(startW-proposed);
          width=proposed;
          if(left<0){
            width+=left;
            left=0;
          }
        }
        if(dir.includes('n')){
          const proposed=Math.max(minH,startH-dy);
          top=startTop+(startH-proposed);
          height=proposed;
          if(top<0){
            height+=top;
            top=0;
          }
        }

        width=Math.min(width,board.offsetWidth-left);
        height=Math.min(height,board.offsetHeight-top);

        return {
          left:Math.max(0,left),
          top:Math.max(0,top),
          width:Math.max(minW,width),
          height:Math.max(minH,height)
        };
      };

      const move=ev=>{
        const v=calc(ev);
        el.style.left=v.left+'px';
        el.style.top=v.top+'px';
        el.style.width=v.width+'px';
        el.style.height=v.height+'px';
      };

      const up=ev=>{
        handle.releasePointerCapture?.(e.pointerId);
        handle.removeEventListener('pointermove',move);
        handle.removeEventListener('pointerup',up);
        handle.removeEventListener('pointercancel',up);
        el.classList.remove('resizing');

        const v=calc(ev);
        note.x=Math.round(v.left);
        note.y=Math.round(v.top);
        note.w=Math.round(v.width);
        note.h=Math.round(v.height);
        save();
      };

      handle.addEventListener('pointermove',move);
      handle.addEventListener('pointerup',up);
      handle.addEventListener('pointercancel',up);
    });
  });
}

function renderNext(){
  const now=new Date();const m=now.getHours()*60+now.getMinutes();
  const pending=todaySchedule.filter(e=>!e.completed && !isDoneToday(taskById(e.taskId)) && !hasProgressToday(taskById(e.taskId)) && !isCompleted(taskById(e.taskId)));
  const e=pending.find(x=>x.end>=m)||pending[0];
  const box=$('#nextTask');
  if(!e){box.innerHTML='<div class="empty">次の予定はありません。</div>';return}
  const t=taskById(e.taskId);
  if(!t){box.innerHTML='<div class="empty">次の予定はありません。</div>';return}
  box.innerHTML='<div class="next-box"><div><strong>'+esc(t.title)+'</strong><div class="meta">'+minutesToTime(e.start)+'〜'+minutesToTime(e.end)+' ・ '+labelPriority(t)+'</div></div><button class="primary" data-done="'+t.id+'" data-min="'+e.minutes+'">完了</button></div>';
}
function todayTaskTone(t){
  if(!t)return 'normal';
  const days=deadlineDaysLeft(t);
  if(taskIsOverdue(t) || (days!=null && days<=2))return 'attention';
  if(t.recurrence&&t.recurrence!=='none')return 'recurring';
  return 'normal';
}

function taskCard(t,today=false,showSubdivision=false){
  const rem=Math.max(0,t.remainingMinutes??t.duration);
  const deadline=t.endDate|| (t.deadline?t.deadline.slice(0,10):'');
  const dLabel=deadlineLabel(t);
  const dClass=deadlineClass(t);
  const neglected=isNeglectedTask(t);
  const todayTone=today?todayTaskTone(t):'';
  return '<article class="task-card '+(isCompleted(t)?'done':'')+(neglected?' neglected':'')+(today?' today-task today-'+todayTone:'')+'"><div><h3>'+esc(t.title)+'</h3><div class="task-tags"><span class="tag '+(priorityClass(t)==='must'?'red':priorityClass(t)==='recommended'?'orange':'blue')+'">'+labelPriority(t)+'</span><span class="tag">'+'★'.repeat(t.importance||3)+'</span><span class="tag">残り '+fmtMin(rem)+'</span>'+(dLabel?'<span class="tag deadline-tag '+dClass+'">'+esc(dLabel)+'</span>':'')+(neglected?'<span class="tag neglected-tag">放置中</span>':'')+(t.recurrence&&t.recurrence!=='none'?'<span class="tag recurring-tag">定期</span>':'')+(t.deferCount?'<span class="tag">延期 '+t.deferCount+'回</span>':'')+'</div></div><div class="card-actions">'+(showSubdivision&&!hierarchy.recurring(t)&&!isCompleted(t)?'<button type="button" class="task-subdivision-button" data-add-leaf-child="'+esc(t.id)+'">子タスク追加</button>':'')+(!isCompleted(t)?'<button data-done="'+t.id+'" data-min="'+Math.min(rem,targetForToday(t))+'">完了</button><button data-defer="'+t.id+'">延期</button>':'')+'<button data-edit="'+t.id+'">編集</button></div></article>';
}
function renderTodayTasks(){
  const a=validTasks().filter(t=>taskActiveOn(t)).sort((x,y)=>priority(y)-priority(x));
  $('#todayTasks').innerHTML=a.length?a.map(t=>taskCard(t,true)).join(''):'<div class="empty">今日のタスクはありません。</div>';
}
let currentTaskFilter='normal';

const collapsedTaskGroups=new Set();
function taskTree(){return hierarchy.index(allTaskRecords());}

function groupSummary(p){
  if(!p.count)return '作業未登録';
  const awaiting=p.open>0&&p.left===0?' ・ 完了待ち':'';
  return p.percent+'% ・ 済み '+fmtMin(p.worked)+' ・ 残り '+fmtMin(p.left)+awaiting;
}
function renderAllTasks(){
  const f=currentTaskFilter||'normal';
  const tree=taskTree(),totals=hierarchy.rollup(tree);
  const order=(a,b)=>{
    const ga=hierarchy.isGroup(a),gb=hierarchy.isGroup(b);
    return (gb-ga)||(ga?String(a.title).localeCompare(String(b.title),'ja'):priority(b)-priority(a));
  };
  const ordered=[...tree.roots].sort(order).reverse().map(t=>[t,0]);
  const rows=[];
  while(ordered.length){
    const [t,depth]=ordered.pop();
    if(hierarchy.isGroup(t)){
      if(f==='recurring')continue;
      const p=totals.get(t.id);
      if(f==='done'&&p.open===p.count || f==='normal'&&p.complete)continue;
      const expanded=!collapsedTaskGroups.has(t.id);
      const id=esc(t.id),label=deadlineLabel(t);
      rows.push('<div class="hierarchy-row hierarchy-group" style="--hier-level:'+Math.min(depth,6)+'" data-group-row="'+id+'">'+
        '<button type="button" class="hierarchy-group-main" data-toggle-group="'+id+'" aria-expanded="'+expanded+'">'+
        '<span class="hierarchy-toggle-icon" aria-hidden="true">'+(expanded?'▾':'▸')+'</span><strong>'+esc(t.title)+'</strong>'+
        '<span class="hierarchy-summary">'+esc(groupSummary(p))+(label?' ・ '+esc(label):'')+'</span></button>'+
        '<span class="hierarchy-group-actions"><button type="button" data-add-group-child="'+id+'">子タスク追加</button>'+
        '<button type="button" data-edit-group="'+id+'">編集</button></span></div>');
      if(expanded){
        const children=[...(tree.children.get(t.id)||[])].sort(order);
        for(let i=children.length-1;i>=0;i--)ordered.push([children[i],depth+1]);
      }
    }else{
      const recurring=hierarchy.recurring(t),complete=isCompleted(t);
      if(f==='normal'&&(complete||recurring)||f==='recurring'&&!recurring||f==='done'&&!complete)continue;
      const card=taskCard(t,false,true);
      rows.push(depth?'<div class="hierarchy-row hierarchy-leaf" style="--hier-level:'+Math.min(depth,6)+'">'+card+'</div>':card);
    }
  }
  $('#allTasks').innerHTML=rows.length?rows.join(''):'<div class="empty">該当するタスクはありません。</div>';
}

function setParentOptions(select,tree,{id='',parent='',pending=''}={}){
  const options=[new Option('親なし','')];
  const groups=[...tree.byId.values()].filter(t=>hierarchy.isGroup(t)&&hierarchy.canAttach(tree,id,t.id));
  const provisional=tree.byId.get(pending);
  if(!id&&provisional&&!hierarchy.subdivisionBlock(provisional,state))groups.push(provisional);
  const entries=groups.map(t=>[hierarchy.pathLabel(tree,t),t.id]);
  entries.sort((a,b)=>a[0].localeCompare(b[0],'ja'));
  for(const [name,value] of entries)options.push(new Option(name,value));
  select.replaceChildren(...options);
  select.value=entries.some(([,value])=>value===parent)?parent:'';
  return entries.length;
}

let creationFlow=null;
const creationFields={
  task:{dialog:'#taskDialog',title:'#title',notes:'#notes',deadline:'#deadline',parent:'#taskParent',kind:'#taskCreationKind',next:'#taskSaveNext'},
  group:{dialog:'#taskGroupDialog',title:'#taskGroupName',notes:'#taskGroupNotes',deadline:'#taskGroupDeadline',parent:'#taskGroupParent',kind:'#groupCreationKind',next:'#groupSaveNext'}
};
function refreshCreationControls(kind){
  const fields=creationFields[kind];
  const adding=creationFlow?.kind===kind;
  $(fields.kind).hidden=!adding;
  const next=$(fields.next);
  next.hidden=!(adding&&creationFlow.quick&&$(fields.parent).value);
  next.disabled=next.hidden;
  const note=$(fields.kind).querySelector('.task-subdivision-note');
  const parentId=$(fields.parent).value;
  const provisional=adding&&parentId&&creationFlow.subdivideId===parentId?taskTree().byId.get(parentId):null;
  note.hidden=!provisional;
  note.textContent=provisional?'「'+provisional.title+'」は、最初の子を保存すると親になります。元の所要時間は進捗に加えません。':'';
}
function startTaskCreation(kind='task',parent='',subdivideId=''){
  creationFlow={kind,quick:!!parent,taskOpened:false,subdivideId};
  showTaskCreation({parent});
}
function getTaskSubdivisionMessage(reason){
  if(reason==='schedule')return '時間割に予定があるタスクは自動で親にできません。元の予定は変更していません。';
  if(reason==='history')return '作業記録や完了履歴があるタスクは自動で親にできません。元の記録は変更していません。';
  if(reason==='recurring')return '繰り返しタスクに子は追加できません。';
  return 'このタスクは今の状態では親にできません。元のデータは変更していません。';
}
function startTaskSubdivision(id){
  const task=taskTree().byId.get(id),block=hierarchy.subdivisionBlock(task,state);
  if(block){alert(getTaskSubdivisionMessage(block));return;}
  startTaskCreation('task',id,id);
}
function resolveTaskParent(tree,id,parent,kind){
  if(!id&&parent&&creationFlow?.kind===kind&&creationFlow.subdivideId===parent){
    const original=tree.byId.get(parent);
    const block=hierarchy.subdivisionBlock(original,state);
    return block?{message:getTaskSubdivisionMessage(block)}:{promote:original};
  }
  return hierarchy.canAttach(tree,id,parent)?{}:{message:'そのグループは親に指定できません。'};
}
function commitTaskRecord(previous,old,next,promote){
  // Validate first and commit the parent and the first child together. A
  // failed write or cancellation must never leave a half-converted task.
  state.tasks=old?previous.map(t=>t===old?next:t):
    [...(promote?previous.map(t=>t===promote?{...t,taskKind:'group'}:t):previous),next];
  if(save())return true;
  state.tasks=previous;
  notifySaveRejected();
  return false;
}
function showTaskCreation(common){
  const flow=creationFlow, fields=creationFields[flow.kind];
  if(flow.kind==='group')openTaskGroup(null,common.parent);
  else if(flow.taskOpened)$(fields.dialog).showModal();
  else{openTask(null,common.parent);flow.taskOpened=true;}
  for(const name of ['title','notes','deadline','parent']){
    if(common[name]!==undefined)$(fields[name]).value=common[name];
  }
  refreshCreationControls(flow.kind);
  $(fields.title).focus();
}
function switchTaskCreation(kind){
  const flow=creationFlow;
  if(!flow||flow.kind===kind||!creationFields[kind])return;
  const fields=creationFields[flow.kind];
  if(!$(fields.dialog).open)return;
  const common=Object.fromEntries(['title','notes','deadline','parent'].map(name=>[name,$(fields[name]).value]));
  $(fields.dialog).close();
  flow.kind=kind;
  showTaskCreation(common);
}
function finishTaskSave(kind,repeat,parent){
  const next=repeat&&parent&&creationFlow?.kind===kind&&creationFlow.quick;
  $(creationFields[kind].dialog).close();
  creationFlow=null;
  scheduleToday();
  if(next)startTaskCreation(kind,parent);
}
function initTaskCreation(){
  for(const [kind,fields] of Object.entries(creationFields)){
    $(fields.parent).addEventListener('change',()=>refreshCreationControls(kind));
    $(fields.dialog).addEventListener('close',()=>{
      if(!$('#taskDialog').open&&!$('#taskGroupDialog').open)creationFlow=null;
    });
  }
  $$('[data-creation-kind]').forEach(button=>button.addEventListener('click',()=>switchTaskCreation(button.dataset.creationKind)));
}
function openTaskGroup(t=null,presetParent=''){
  if(t)creationFlow=null;
  const tree=taskTree();
  $('#taskGroupForm').reset();
  $('#taskGroupId').value=t?.id||'';
  $('#taskGroupTitle').textContent=t?'グループ編集':'グループ追加';
  $('#taskGroupName').value=t?.title||'';
  $('#taskGroupNotes').value=t?.notes||'';
  $('#taskGroupDeadline').value=t?.deadline||'';
  setParentOptions($('#taskGroupParent'),tree,{id:t?.id,parent:tree.parents.get(t?.id)||presetParent,pending:creationFlow?.subdivideId});
  const summary=$('#taskGroupSummary');
  summary.hidden=!t;
  if(t)summary.textContent=groupSummary(hierarchy.rollup(tree).get(t.id));
  const del=$('#deleteTaskGroup');
  del.hidden=!t;
  const hasChildren=!!t&&allTaskRecords().some(x=>x.id!==t.id&&x.parentTaskId===t.id);
  del.disabled=hasChildren;
  if(hasChildren)summary.textContent+='。子が残っているグループは削除できません。';
  refreshCreationControls('group');
  $('#taskGroupDialog').showModal();
}
function saveTaskGroup(repeat=false){
  const id=$('#taskGroupId').value,parent=$('#taskGroupParent').value;
  const tree=taskTree(),old=tree.byId.get(id),title=$('#taskGroupName').value.trim();
  if(!title || (id&&!hierarchy.isGroup(old)))return;
  const resolved=resolveTaskParent(tree,id,parent,'group');
  if(resolved.message){alert(resolved.message);return;}
  const group={...old,id:id||uuid(),taskKind:'group',title,notes:$('#taskGroupNotes').value.trim(),
    deadline:$('#taskGroupDeadline').value,recurrence:'none',duration:old?.duration??0,remainingMinutes:old?.remainingMinutes??0,status:'open'};
  if(parent)group.parentTaskId=parent;else delete group.parentTaskId;
  if(!commitTaskRecord(state.tasks,old,group,resolved.promote))return;
  finishTaskSave('group',repeat&&!id,parent);
}
function deleteTaskGroup(){
  const id=$('#taskGroupId').value;
  if(!id||!hierarchy.isGroup(taskTree().byId.get(id)))return;
  if(allTaskRecords().some(t=>t.id!==id&&t.parentTaskId===id)){
    alert('子が残っているグループは削除できません。');return;
  }
  if(confirm('このグループを削除しますか？')&&deleteStoredItem('tasks',id)){
    collapsedTaskGroups.delete(id);$('#taskGroupDialog').close();scheduleToday();
  }
}
function deadlineTaskRecords(){
  const tree=taskTree(),totals=hierarchy.rollup(tree);
  return [...tree.byId.values()].map(t=>hierarchy.isGroup(t)
    ? {...t,remainingMinutes:undefined,status:totals.get(t.id).complete?'done':'open'}
    : hierarchy.tracked(t)?{...t,remainingMinutes:undefined}:t);
}

function refreshWorkTime(t){
  const visible=!!t&&hierarchy.tracked(t);
  $('#workTimePanel').hidden=!visible;
  if(!visible)return;
  $('#workTimeEntry').hidden=isCompleted(t);
  $('#workTimeSummary').textContent='記録済み '+fmtMin(hierarchy.recorded(t))+' ・ 残り '+fmtMin(hierarchy.remaining(t))+
    (!isCompleted(t)&&hierarchy.remaining(t)===0?' ・ 完了待ち':'');
}
function recordWorkTime(){
  const t=taskById($('#taskId').value);
  const input=$('#workTimeInput');
  const update=hierarchy.recordWork(t,input.valueAsNumber,new Date().toISOString());
  if(!update){alert('作業時間を1分以上の整数で入力してください。');return;}
  const previous=state.tasks;
  state.tasks=previous.map(item=>item===t?update:item);
  if(!save()){state.tasks=previous;notifySaveRejected();return;}
  input.value='';
  refreshWorkTime(update);
  scheduleToday();
}
function esc(s=''){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}

function markProgressToday(id){
  const t=taskById(id); if(!t||isCompleted(t))return;
  const k=todayKey();
  t.progressDates=[...(t.progressDates||[]).filter(x=>x!==k),k];
  t.lastProgressAt=new Date().toISOString();
  save();
  buildTodayPlanner();
}

function completeTask(id,minutes){
  const t=taskById(id);if(!t)return;
  const tracked=hierarchy.tracked(t);
  if(tracked&&isCompleted(t))return;
  const loggedMinutes=tracked?hierarchy.remaining(t):Number(minutes||0);
  const previous=tracked?JSON.stringify(state):null;
  const k=todayKey();
  const scheduled=todaySchedule.find(e=>e.taskId===id);

  if(scheduled){
    state.completedTimeline=state.completedTimeline||{};
    state.completedTimeline[k]=state.completedTimeline[k]||{};
    state.completedTimeline[k][id]={
      start:scheduled.start,
      end:scheduled.end,
      minutes:scheduled.minutes,
      fixed:!!scheduled.fixed,
      manual:!!scheduled.manual,
      priority:scheduled.priority||'optional',
      beforeRemaining:Number(t.remainingMinutes??t.duration),
      beforeStatus:t.status||'open',
      ...(tracked?{loggedMinutes}:{}),
      completedAt:new Date().toISOString()
    };
  }

  if(t.recurrence&&t.recurrence!=='none'){
    t.completionDates=[...(t.completionDates||[]).filter(x=>x!==k),k];
  }else if(tracked){
    t.remainingMinutes=0;t.status='done';
  }else{
    t.remainingMinutes=Math.max(0,(t.remainingMinutes??t.duration)-Number(minutes||t.duration));
    if(t.remainingMinutes<=0)t.status='done';
  }
  state.completionLog[k]=(state.completionLog[k]||0)+loggedMinutes;
  const saved=save();
  if(!saved&&previous){state=JSON.parse(previous);notifySaveRejected();}
  buildTodayPlanner();return saved;
}

function undoCompleteTask(id){
  const t=taskById(id); if(!t)return;
  const k=todayKey();
  const snapshot=state.completedTimeline?.[k]?.[id];
  if(!snapshot)return;
  const previous=hierarchy.tracked(t)?JSON.stringify(state):null;

  if(t.recurrence&&t.recurrence!=='none'){
    t.completionDates=(t.completionDates||[]).filter(x=>x!==k);
  }else{
    t.remainingMinutes=Number(snapshot.beforeRemaining ?? snapshot.minutes ?? t.duration);
    t.status=snapshot.beforeStatus||'open';
    if(t.remainingMinutes>0 && t.status==='done')t.status='open';
  }

  if(state.completionLog?.[k]!=null){
    state.completionLog[k]=Math.max(0,Number(state.completionLog[k])-Number(snapshot.loggedMinutes??snapshot.minutes??0));
  }

  delete state.completedTimeline[k][id];
  if(Object.keys(state.completedTimeline[k]).length===0)delete state.completedTimeline[k];

  if(!save()&&previous){state=JSON.parse(previous);notifySaveRejected();}
  buildTodayPlanner();
}
function deferTask(id){
  const t=taskById(id);if(!t)return;t.deferCount=(t.deferCount||0)+1;
  if(t.mode==='date'){
    const d=new Date((t.startDate||todayKey())+'T12:00:00');d.setDate(d.getDate()+1);t.startDate=toDateKey(d);
  }
  save();buildTodayPlanner();
}
function dayDone(){
  for(const e of todaySchedule){
    const t=taskById(e.taskId);if(t&&!isCompleted(t)){t.deferCount=(t.deferCount||0)+1}
  }
  save();buildTodayPlanner();alert('未完了タスクを明日以降の再配置対象にしました。');
}

function openTask(t=null,presetParent=''){
  if(t)creationFlow=null;
  const completeBtn=document.getElementById('completeTaskDialogBtn');
  if(completeBtn)completeBtn.classList.toggle('hidden',!t||isCompleted(t)||(t.recurrence&&t.recurrence!=='none'&&isDoneToday(t)));
  $('#taskForm').reset();$('#taskId').value=t?.id||'';$('#dialogTitle').textContent=t?'タスク編集':'タスク追加';
  $('#deleteTaskBtn').classList.toggle('hidden',!t);
  $('#title').value=t?.title||'';$('#notes').value=t?.notes||'';$('#category').value=t?.category||'';
  $('#importance').value=t?.importance||3;$('#duration').value=t?.duration||30;$('#intensity').value=t?.intensity||'normal';
  $('#scheduleMode').value=t?.mode||'date';$('#deadline').value=t?.deadline||'';
  $('#recurrence').value=t?.recurrence||'none';
  const tree=taskTree();
  const parent=t?tree.byId.get(tree.parents.get(t.id)):null;
  const parentSummary=$('#taskParentSummary');
  $('#taskParentSummaryPath').textContent=parent?hierarchy.pathLabel(tree,parent):'';
  parentSummary.hidden=!parent;
  const options=setParentOptions($('#taskParent'),tree,{id:t?.id,parent:parent?.id||presetParent,pending:creationFlow?.subdivideId});
  const parentField=$('#taskParentField');
  $(t?'#editTaskParentSlot':'#newTaskParentSlot').append(parentField);
  parentField.hidden=!options;
  $('#newTaskParentSlot').hidden=!!t||!options;
  $('#editTaskParentSlot').hidden=!t||!options;
  $('#taskForm .task-details').open=false;
  $('#workTimeInput').value='';
  refreshWorkTime(t);
  const overdueInfo=$('#taskOverdueInfo');
  if(overdueInfo){
    const detail=t?taskOverdueDetail(t):'';
    overdueInfo.textContent=detail;
    overdueInfo.classList.toggle('hidden',!detail);
  }
  const spl=$('#splittable'); if(spl)spl.checked=t?.splittable??false;
  const min=$('#minChunk'); if(min)min.value=t?.minChunk||state.settings.defaultMinChunk;
  const max=$('#maxPerDay'); if(max)max.value=t?.maxPerDay||120;
  const lock=$('#locked'); if(lock)lock.checked=t?.locked||false;
  renderModeFields(t);renderWeekdays(t?.weekdays||[],t?.fixedStart||'18:00');
  refreshCreationControls('task');
  $('#taskDialog').showModal();
}
function renderModeFields(t={}){
  t=t||{};
  const recurrence=$('#recurrence')?.value||t.recurrence||'none';
  const weekly=recurrence==='weekly';
  if(weekly && $('#scheduleMode'))$('#scheduleMode').value='fixed';

  const mode=$('#scheduleMode').value;const box=$('#modeFields');
  const recurring=recurrence!=='none';

  if(mode==='fixed'){
    const dateLabel=recurring?'繰り返し開始日':'日付';
    if(weekly){
      box.innerHTML='<label>'+dateLabel+'<input id="startDate" type="date" value="'+(t.startDate||todayKey())+'"></label>';
    }else{
      box.innerHTML='<div class="form-grid"><label>'+dateLabel+'<input id="startDate" type="date" value="'+(t.startDate||todayKey())+'"></label><label>開始時刻<input id="fixedStart" type="time" value="'+(t.fixedStart||'18:00')+'"></label></div>';
    }
  }
  else if(mode==='date')box.innerHTML='<label>'+(recurring?'繰り返し開始日':'実施日')+'<input id="startDate" type="date" value="'+(t.startDate||todayKey())+'"></label>';
  else if(mode==='range')box.innerHTML='<div class="form-grid"><label>開始日<input id="startDate" type="date" value="'+(t.startDate||todayKey())+'"></label><label>終了日<input id="endDate" type="date" value="'+(t.endDate||todayKey())+'"></label></div>';
  else box.innerHTML='<label>開始可能日（任意）<input id="startDate" type="date" value="'+(t.startDate||'')+'"></label>';
}
function renderWeekdays(selected=[],fixedStart='18:00'){
  const box=$('#weekdayPicker');const show=$('#recurrence').value==='weekly';box.classList.toggle('hidden',!show);
  if(!show){box.innerHTML='';return}
  box.innerHTML=
    '<div class="weekly-recurrence-settings">'+
      '<div class="weekday-help">実行する曜日を選択</div>'+
      '<div class="weekday-options">'+WEEKDAYS.map((d,i)=>'<label><input type="checkbox" value="'+i+'" '+(selected.includes(i)?'checked':'')+'> '+d+'</label>').join('')+'</div>'+
      '<label class="weekly-time-field">開始時刻<input id="fixedStart" type="time" value="'+(fixedStart||'18:00')+'"></label>'+
    '</div>';
}
function saveTask(repeat=false){
  const id=$('#taskId').value;const old=id?taskById(id):null;
  const duration=Number($('#duration').value||30);
  const contextParent=$('#taskParent').value;
  if(contextParent&&$('#recurrence').value!=='none'){
    alert('繰り返しタスクはグループに入れられません。親なしを選ぶか、繰り返しを外してください。');return;
  }
  const title=$('#title').value.trim();
  if(!title){alert('タスク名を入力してください。');return;}
  const resolved=resolveTaskParent(taskTree(),id,contextParent,'task');
  if(resolved.message){alert(resolved.message);return;}
  if(old&&hierarchy.recorded(old)>0&&$('#recurrence').value!=='none'){
    alert('作業時間を記録したタスクは繰り返しに変更できません。');return;
  }
  if($('#recurrence').value==='weekly' && $('#weekdayPicker input:checked').length===0){
    alert('毎週のタスクは、実行する曜日を1つ以上選んでください。');
    return;
  }
  const t={
    id:id||uuid(),title,notes:$('#notes').value.trim(),category:$('#category').value.trim(),
    importance:Number($('#importance').value),duration,intensity:$('#intensity').value,mode:$('#scheduleMode').value,
    startDate:$('#startDate')?.value||'',endDate:$('#endDate')?.value||'',fixedStart:$('#fixedStart')?.value||'',
    deadline:$('#deadline').value,recurrence:$('#recurrence').value,
    weekdays:$$('#weekdayPicker input:checked').map(x=>Number(x.value)),
    splittable:$('#splittable')?.checked??false,minChunk:Number($('#minChunk')?.value||30),maxPerDay:Number($('#maxPerDay')?.value||120),
    locked:$('#locked')?.checked??false,deferCount:old?.deferCount||0,completionDates:old?.completionDates||[],progressDates:old?.progressDates||[],
    remainingMinutes:(()=>{
      if(!old)return duration;
      if(old.status==='done'||(contextParent&&isCompleted(old)))return 0;
      const oldDuration=Number(old.duration||duration);
      const oldRemaining=Number(old.remainingMinutes??oldDuration);
      if(duration!==oldDuration)return hierarchy.tracked(old)?hierarchy.estimateChange(old,duration):duration;
      return oldRemaining;
    })(),
    status:contextParent&&old&&isCompleted(old)?'done':old?.status||'open',createdAt:old?.createdAt||new Date().toISOString()
  };
  const next={...old,...t};
  if(contextParent){
    next.parentTaskId=contextParent;
    next.recordedWorkMinutes=hierarchy.recorded(next);
    next.partialProgress=true;
  }else delete next.parentTaskId;
  if(!commitTaskRecord(state.tasks,old,next,resolved.promote))return;
  finishTaskSave('task',repeat&&!id,contextParent);
}
function completeTaskFromDialog(){
  const t=taskById(document.getElementById('taskId').value);
  if(!t||isCompleted(t))return;
  const recurring=!!(t.recurrence&&t.recurrence!=='none');
  if(recurring&&isDoneToday(t))return;
  const minutes=Math.max(0,Number(t.remainingMinutes??t.duration)||0);
  if(!confirm('「'+t.title+'」を'+(recurring?'本日分のみ':'残り作業も含めて')+'完了にしますか？\n編集中の変更内容は保存されません。'))return;
  const previous=JSON.stringify(state);
  try{
    if(!completeTask(t.id,minutes))throw new Error('保存できませんでした');
  }catch(err){
    state=JSON.parse(previous);
    buildTodayPlanner();
    alert('完了を保存できませんでした。保存状態をご確認ください。');
    return;
  }
  document.getElementById('taskDialog').close();
}
function deleteTask(){
  const id=$('#taskId').value;if(!id)return;if(!confirm('このタスクを削除しますか？'))return;
  if(deleteStoredItem('tasks',id)){$('#taskDialog').close();scheduleToday();}
}
function loadSettings(){
  $('#weekdayStart').value=state.settings.weekdayStart;
  $('#weekdayEnd').value=state.settings.weekdayEnd;
  $('#weekendStart').value=state.settings.weekendStart;
  $('#weekendEnd').value=state.settings.weekendEnd;
  const min=$('#defaultMinChunk'); if(min)min.value=state.settings.defaultMinChunk||30;
}
function saveSettings(){
  state.settings={
    ...state.settings,
    weekdayStart:$('#weekdayStart').value,
    weekdayEnd:$('#weekdayEnd').value,
    weekendStart:$('#weekendStart').value,
    weekendEnd:$('#weekendEnd').value,
    defaultMinChunk:Number($('#defaultMinChunk')?.value||30)
  };
  save();buildTodayPlanner();
}
function diagnoseStorage(){
  const box=$('#storageDiagnosticResult'); if(!box)return;
  const rows=[];
  const candidates=[];

  for(let i=0;i<localStorage.length;i++){
    const key=localStorage.key(i);
    if(key===CONFIRMED_EMPTY_KEY)continue;
    const raw=localStorage.getItem(key);
    let parsed=null;
    try{parsed=JSON.parse(raw)}catch{}

    if(parsed && typeof parsed==='object'){
      const taskCount=Array.isArray(parsed.tasks)?parsed.tasks.length:0;
      const memoCount=Array.isArray(parsed.memoNotes)?parsed.memoNotes.length:0;
      const placementDays=parsed.manualPlacements&&typeof parsed.manualPlacements==='object'?Object.keys(parsed.manualPlacements).length:0;
      if(taskCount||memoCount||placementDays){
        candidates.push({key,taskCount,memoCount,placementDays});
      }
    }
  }

  const currentRaw=localStorage.getItem(STORE_KEY);
  let currentInfo='現在の保存キー「'+STORE_KEY+'」：';
  if(!currentRaw){
    currentInfo+='見つかりません';
  }else{
    try{
      const p=JSON.parse(currentRaw);
      currentInfo+='タスク '+(Array.isArray(p.tasks)?p.tasks.length:0)+'件・付箋 '+(Array.isArray(p.memoNotes)?p.memoNotes.length:0)+'件';
    }catch{
      currentInfo+='データはありますが読み取りに失敗しています';
    }
  }

  rows.push('<p><strong>'+esc(currentInfo)+'</strong></p>');
  const history=readBackupHistory();
  rows.push('<p class="muted">自動バックアップ履歴：'+history.length+' / '+BACKUP_HISTORY_LIMIT+'世代</p>');

  if(candidates.length){
    rows.push('<p>このブラウザ内で、復旧候補になりそうな保存データが見つかりました。</p>');
    rows.push('<div class="storage-candidates">'+candidates.map(x=>
      '<div class="storage-candidate">'+
        '<div><strong>'+esc(x.key)+'</strong><small>タスク '+x.taskCount+'件・付箋 '+x.memoCount+'件</small></div>'+
        (x.key===STORE_KEY?'':'<button type="button" data-restore-storage="'+esc(x.key)+'">このデータを復元</button>')+
      '</div>'
    ).join('')+'</div>');
  }else{
    rows.push('<p>このChromeプロフィールのlocalStorage内には、別のタスクデータ候補は見つかりませんでした。</p>');
    rows.push('<p class="muted">この場合、別のChromeプロフィール・別端末・以前書き出したJSONファイルに残っている可能性があります。</p>');
  }

  box.innerHTML=rows.join('');
  box.classList.remove('hidden');
}

function restoreStorageCandidate(key){
  const raw=localStorage.getItem(key);
  if(!raw)return alert('復元元のデータが見つかりません。');
  let parsed;
  try{parsed=JSON.parse(raw)}catch{return alert('復元元のデータを読み取れませんでした。')}

  const taskCount=Array.isArray(parsed.tasks)?parsed.tasks.length:0;
  const memoCount=Array.isArray(parsed.memoNotes)?parsed.memoNotes.length:0;
  if(!taskCount&&!memoCount)return alert('復元できるタスクや付箋がありません。');

  if(!confirm('タスク '+taskCount+'件・付箋 '+memoCount+'件を現在のSmart Scheduleへ復元しますか？'))return;

  if(!canWriteFromThisTab()){notifySaveRejected();return;}
  try{localStorage.setItem(STORE_KEY,raw);}catch{notifySaveRejected();return;}
  location.reload();
}

function exportData(){
  const now=new Date();
  const stamp=now.getFullYear()+pad(now.getMonth()+1)+pad(now.getDate())+'-'+pad(now.getHours())+pad(now.getMinutes());
  const blob=new Blob([JSON.stringify(state,null,2)],{type:'application/json'});
  const a=document.createElement('a');
  a.href=URL.createObjectURL(blob);
  a.download='smart-schedule-backup-'+stamp+'.json';
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}

function importData(file){
  const r=new FileReader();
  r.onload=()=>{
    try{
      const parsed=JSON.parse(r.result);
      if(!parsed||!Array.isArray(parsed.tasks)||!Array.isArray(parsed.memoNotes)){
        throw new Error('Smart Scheduleのバックアップ形式ではありません。');
      }
      if(stateScore(parsed)===0 && (stateScore(state)>0 || persistenceLocked)){
        throw new Error('0件のファイルでは現在のデータを上書きできません。');
      }
      const previous=state;
      state=normalizeLoadedState(parsed);
      if(!save({force:true})){
        state=previous;
        throw new Error(loadSafetyReason||'保存に失敗しました。');
      }
      persistenceLocked=false;
      loadSafetyReason='';
      buildTodayPlanner();
      alert('バックアップを読み込みました。');
    }catch(err){
      alert('読み込みに失敗しました。'+(err?.message?'\n'+err.message:''));
    }
  };
  r.readAsText(file);
}
function addDemo(){
  if(state.tasks.length&&!confirm('現在のデータにサンプルを追加しますか？'))return;
  const k=todayKey();const d2=new Date(k+'T12:00:00');d2.setDate(d2.getDate()+3);const end=toDateKey(d2);
  state.tasks.push(
    {id:uuid(),title:'教材作成',notes:'期間タスクの例',category:'仕事',importance:5,duration:180,remainingMinutes:180,intensity:'focus',mode:'range',startDate:k,endDate:end,deadline:end+'T23:59',recurrence:'none',weekdays:[],splittable:true,minChunk:30,maxPerDay:90,locked:false,deferCount:0,completionDates:[],status:'open'},
    {id:uuid(),title:'メール確認',notes:'',category:'仕事',importance:3,duration:30,remainingMinutes:30,intensity:'light',mode:'date',startDate:k,endDate:'',deadline:k+'T22:00',recurrence:'none',weekdays:[],splittable:false,minChunk:30,maxPerDay:30,locked:false,deferCount:0,completionDates:[],status:'open'}
  );save();buildTodayPlanner();
}

function applyViewportScale(){
  const shell=document.querySelector('.app-shell');
  if(!shell)return;
  const designWidth=1440;
  const sidePadding=12;
  const available=Math.max(320,window.innerWidth-sidePadding*2);
  const scale=Math.min(1,available/designWidth);
  document.documentElement.style.setProperty('--app-scale',String(scale));
  document.body.style.minHeight=Math.ceil(shell.scrollHeight*scale)+'px';
}


let deferredInstallPrompt=null;

function isStandaloneMode(){
  return window.matchMedia?.('(display-mode: standalone)').matches ||
         window.navigator.standalone===true;
}

function updateInstallUI(){
  const btn=$('#installAppBtn');
  const status=$('#installAppStatus');
  if(!btn||!status)return;

  if(isStandaloneMode()){
    btn.classList.add('hidden');
    status.textContent='インストール済みです。';
    return;
  }

  if(deferredInstallPrompt){
    btn.classList.remove('hidden');
    status.textContent='この端末にSmart Scheduleを追加できます。';
  }else{
    btn.classList.add('hidden');
    status.textContent='Chromeのメニューから「ページをアプリとしてインストール」も利用できます。';
  }
}

async function installPwa(){
  if(!deferredInstallPrompt)return;
  deferredInstallPrompt.prompt();
  try{
    await deferredInstallPrompt.userChoice;
  }catch{}
  deferredInstallPrompt=null;
  updateInstallUI();
}

function initPwa(){
  if('serviceWorker' in navigator){
    window.addEventListener('load',async()=>{
      try{
        const registration=await navigator.serviceWorker.register('./sw.js?v=18');
        await registration.update();

        let reloading=false;
        navigator.serviceWorker.addEventListener('controllerchange',()=>{
          if(reloading)return;
          reloading=true;
          const key='smartScheduleSwReloadV18';
          if(sessionStorage.getItem(key)!=='1'){
            sessionStorage.setItem(key,'1');
            location.reload();
          }
        });
      }catch(err){
        console.warn('Service Worker registration failed',err);
      }
    });
  }

  window.addEventListener('beforeinstallprompt',e=>{
    e.preventDefault();
    deferredInstallPrompt=e;
    updateInstallUI();
  });

  window.addEventListener('appinstalled',()=>{
    deferredInstallPrompt=null;
    updateInstallUI();
  });

  const installBtn=$('#installAppBtn');
  if(installBtn)installBtn.addEventListener('click',installPwa);
  updateInstallUI();
}

function safeCloseDialog(){
  const d=$('#taskDialog');
  if(d&&d.open)d.close();
}

function visibleAttentionItems(items,date){
  return items.filter(x=>x && typeof x.text==='string' && (x.kind==='request'? !x.done && x.date<=date : x.kind==='note' && x.date===date));
}
function renderAttentionItems(){
  const panel=document.getElementById('attentionPanel');
  if(!panel)return;
  const items=visibleAttentionItems(state.attentionItems||[],todayKey());
  for(const kind of ['request','note']){
    const list=panel.querySelector('[data-attention-list="'+kind+'"]');
    list.replaceChildren();
    const entries=items.filter(x=>x.kind===kind);
    if(!entries.length){
      const empty=document.createElement('p');empty.className='attention-empty';empty.textContent='登録なし';list.append(empty);
    }
    for(const item of entries){
      const row=document.createElement('div');row.className='attention-row';
      if(kind==='request'){
        const check=document.createElement('input');check.type='checkbox';check.setAttribute('aria-label','確認完了：'+item.text);
        check.addEventListener('change',()=>{
          if(!confirm('この依頼・確認待ちを完了にしますか？')){check.checked=false;return;}
          updateAttentionItems((state.attentionItems||[]).map(x=>x.id===item.id?{...x,done:true}:x));
        });row.append(check);
      }
      const body=document.createElement('button');body.type='button';body.className='attention-text';body.textContent=item.text;body.title='クリックして編集';
      body.addEventListener('click',()=>openAttentionEditor(item));row.append(body);
      list.append(row);
    }
  }
  requestAnimationFrame(applyViewportScale);
}
function updateAttentionItems(next){
  const previous=state.attentionItems;
  state.attentionItems=next;
  try{
    if(!save())throw new Error('保存できませんでした');
  }catch(err){
    state.attentionItems=previous;
    alert('留意事項を保存できませんでした。設定から保存状態をご確認ください。');
    renderAttentionItems();return false;
  }
  renderAttentionItems();return true;
}
function openAttentionEditor(item=null){
  const dialog=document.getElementById('attentionDialog');
  document.getElementById('attentionId').value=item?.id||'';
  document.getElementById('attentionKind').value=item?.kind||'request';
  document.getElementById('attentionText').value=item?.text||'';
  document.getElementById('attentionDate').value=item?.date||todayKey();
  document.getElementById('attentionDelete').hidden=!item;
  dialog.showModal();document.getElementById('attentionText').focus();
}
function initAttentionItems(){
  const form=document.getElementById('attentionForm');if(!form)return;
  const dialog=document.getElementById('attentionDialog');
  document.getElementById('attentionAdd').addEventListener('click',()=>openAttentionEditor());
  document.getElementById('attentionCancel').addEventListener('click',()=>dialog.close());
  document.getElementById('attentionDelete').addEventListener('click',()=>{
    if(!confirm('この留意事項を削除しますか？'))return;
    const id=document.getElementById('attentionId').value;
    if(deleteStoredItem('attentionItems',id)){renderAttentionItems();dialog.close();}
  });
  form.addEventListener('submit',e=>{
    e.preventDefault();
    const id=document.getElementById('attentionId').value;
    const text=document.getElementById('attentionText').value.trim();
    const date=document.getElementById('attentionDate').value;
    const kind=document.getElementById('attentionKind').value;
    if(!text||!date)return;
    const items=state.attentionItems||[];
    const old=items.find(x=>x.id===id);
    const item={id:old?.id||uuid(),text,date,kind,done:false};
    const next=old?items.map(x=>x.id===id?item:x):[...items,item];
    if(updateAttentionItems(next))dialog.close();
  });
  let lastDate=todayKey();
  const refresh=()=>{const date=todayKey();if(date!==lastDate){lastDate=date;renderAttentionItems();}};
  window.addEventListener('focus',refresh);
  setInterval(refresh,60000);
}

function initApp(){
  initAttentionItems();
  initTaskCreation();
  $('#addTaskGroup').addEventListener('click',()=>startTaskCreation('group'));
  $('#cancelTaskGroup').addEventListener('click',()=>$('#taskGroupDialog').close());
  $('#deleteTaskGroup').addEventListener('click',deleteTaskGroup);
  $('#taskGroupForm').addEventListener('submit',e=>{e.preventDefault();saveTaskGroup(e.submitter?.id==='groupSaveNext');});
  $('#recordWorkTime').addEventListener('click',recordWorkTime);
  $('#workTimeInput').addEventListener('keydown',e=>{
    if(e.key==='Enter'&&!e.isComposing){e.preventDefault();recordWorkTime();}
  });
  deadlineCalendar=window.SmartScheduleDeadlines?.mount($('#view-deadlines'),{
    getTasks:deadlineTaskRecords,
    openTask:id=>{
      const task=taskTree().byId.get(id);
      if(hierarchy.isGroup(task))openTaskGroup(task);else if(task)openTask(task);
    },
    onRender:()=>requestAnimationFrame(applyViewportScale)
  });
  document.getElementById('completeTaskDialogBtn')?.addEventListener('click',completeTaskFromDialog);
  document.addEventListener('click',e=>{
    const toggleGroup=e.target.closest('[data-toggle-group]');
    if(toggleGroup){
      const id=toggleGroup.dataset.toggleGroup;
      if(collapsedTaskGroups.has(id))collapsedTaskGroups.delete(id);else collapsedTaskGroups.add(id);
      renderAllTasks();requestAnimationFrame(applyViewportScale);
      [...$$('[data-toggle-group]')].find(b=>b.dataset.toggleGroup===id)?.focus({preventScroll:true});
      return;
    }
    const editGroup=e.target.closest('[data-edit-group]');
    if(editGroup){const g=taskTree().byId.get(editGroup.dataset.editGroup);if(hierarchy.isGroup(g))openTaskGroup(g);return;}
    const subdivide=e.target.closest('[data-add-leaf-child]');
    if(subdivide){startTaskSubdivision(subdivide.dataset.addLeafChild);return;}
    const groupChild=e.target.closest('[data-add-group-child]');
    if(groupChild){
      const id=groupChild.dataset.addGroupChild;
      if(hierarchy.isGroup(taskTree().byId.get(id)))startTaskCreation('task',id);
      return;
    }
    const done=e.target.closest('[data-done]');if(done)return completeTask(done.dataset.done,Number(done.dataset.min));
    const progress=e.target.closest('[data-progress]');if(progress)return markProgressToday(progress.dataset.progress);
    const undoDone=e.target.closest('[data-undo-done]');if(undoDone)return undoCompleteTask(undoDone.dataset.undoDone);
    const edit=e.target.closest('[data-edit]');if(edit)return openTask(taskById(edit.dataset.edit));
    const defer=e.target.closest('[data-defer]');if(defer)return deferTask(defer.dataset.defer);
    const shift=e.target.closest('[data-shift]');if(shift)return shiftTask(shift.dataset.shift,Number(shift.dataset.delta));
    const auto=e.target.closest('[data-auto]');if(auto)return clearManualPlacement(auto.dataset.auto);
    const place=e.target.closest('[data-place]');if(place)return promptPlaceTask(place.dataset.place);
    const toggleImportant=e.target.closest('[data-toggle-important]');if(toggleImportant)return toggleMemoImportant(toggleImportant.dataset.toggleImportant);
    const editMemo=e.target.closest('[data-edit-memo]');if(editMemo)return openMemo(state.memoNotes.find(n=>n.id===editMemo.dataset.editMemo));
    const restoreStorage=e.target.closest('[data-restore-storage]');if(restoreStorage)return restoreStorageCandidate(restoreStorage.dataset.restoreStorage);
    const deleteMemoX=e.target.closest('[data-delete-memo]');if(deleteMemoX){
      const id=deleteMemoX.dataset.deleteMemo;
      if(confirm('この付箋を削除しますか？')){
        if(deleteStoredItem('memoNotes',id))renderMemoBoard();
      }
      return;
    }
  });

  $$('.tab').forEach(b=>b.addEventListener('click',()=>{
    $$('.tab').forEach(x=>x.classList.remove('active'));
    b.classList.add('active');
    $$('.view').forEach(v=>v.classList.remove('active'));
    const target=$('#view-'+b.dataset.view); if(target)target.classList.add('active');
    if(b.dataset.view==='deadlines')safeRenderStep('締切一覧',()=>deadlineCalendar?.refresh());
  }));

  const add=$('#addTaskBtn');
  if(add)add.addEventListener('click',()=>startTaskCreation());

  const addMemo=$('#addMemoBtn'); if(addMemo)addMemo.addEventListener('click',()=>openMemo());
  $('#memoDialog').addEventListener('close',()=>{if(!$('#memoDialog').open)closeMemoDraft();});
  $('#memoBodyLabel').addEventListener('click',()=>{if(dialogMemoEditor)$('#memoRichText').focus();});
  const memoForm=$('#memoForm'); if(memoForm)memoForm.addEventListener('submit',e=>{e.preventDefault();saveMemo()});
  const closeMemo=$('#closeMemoDialogBtn'); if(closeMemo)closeMemo.addEventListener('click',()=>$('#memoDialog').close());
  const cancelMemo=$('#cancelMemoBtn'); if(cancelMemo)cancelMemo.addEventListener('click',()=>$('#memoDialog').close());
  const deleteMemoBtn=$('#deleteMemoBtn'); if(deleteMemoBtn)deleteMemoBtn.addEventListener('click',deleteMemo);

  const dd=$('#dayDoneBtn'); if(dd)dd.addEventListener('click',dayDone);
  const close=$('#closeDialogBtn'); if(close)close.addEventListener('click',safeCloseDialog);
  const cancel=$('#cancelBtn'); if(cancel)cancel.addEventListener('click',safeCloseDialog);
  const del=$('#deleteTaskBtn'); if(del)del.addEventListener('click',deleteTask);
  const mode=$('#scheduleMode'); if(mode)mode.addEventListener('change',()=>{
    if($('#recurrence')?.value==='weekly'){
      mode.value='fixed';
      renderModeFields({startDate:$('#startDate')?.value||todayKey()});
      return;
    }
    renderModeFields({});
  });
  const rec=$('#recurrence'); if(rec)rec.addEventListener('change',()=>{
    const current={
      startDate:$('#startDate')?.value||todayKey(),
      endDate:$('#endDate')?.value||'',
      fixedStart:$('#fixedStart')?.value||'18:00'
    };
    if(rec.value==='weekly')$('#scheduleMode').value='fixed';
    renderModeFields(current);
    renderWeekdays([],current.fixedStart);
  });
  const form=$('#taskForm'); if(form)form.addEventListener('submit',e=>{e.preventDefault();saveTask(e.submitter?.id==='taskSaveNext')});
  $$('#taskFilterTabs [data-task-filter]').forEach(btn=>btn.addEventListener('click',()=>{
    currentTaskFilter=btn.dataset.taskFilter||'normal';
    $$('#taskFilterTabs [data-task-filter]').forEach(x=>{
      const active=x===btn;
      x.classList.toggle('active',active);
      x.setAttribute('aria-selected',active?'true':'false');
    });
    renderAllTasks();
  }));
  const saveBtn=$('#saveSettingsBtn'); if(saveBtn)saveBtn.addEventListener('click',saveSettings);
  const diagnose=$('#diagnoseStorageBtn'); if(diagnose)diagnose.addEventListener('click',diagnoseStorage);
  const exp=$('#exportBtn'); if(exp)exp.addEventListener('click',exportData);
  const imp=$('#importInput'); if(imp)imp.addEventListener('change',e=>e.target.files[0]&&importData(e.target.files[0]));
  const demo=$('#demoBtn'); if(demo)demo.addEventListener('click',addDemo);

  applyViewportScale();
  window.addEventListener('resize',applyViewportScale);
  window.addEventListener('storage',event=>{
    if(event.storageArea===localStorage && (event.key===STORE_KEY || event.key===null)){
      canWriteFromThisTab();
    }
  });
  initPwa();

  try{
    const loadedTasks=Array.isArray(state.tasks)?state.tasks.length:0;
    const loadedMemos=Array.isArray(state.memoNotes)?state.memoNotes.length:0;
    const boot=$('#storageBootStatus');
    if(boot)boot.textContent='保存データ: タスク '+loadedTasks+'件 / 付箋 '+loadedMemos+'件（アプリ読込済み）';
    buildTodayPlanner();
    requestAnimationFrame(applyViewportScale);
    console.info('Smart Schedule loaded',loadedTasks+' tasks',loadedMemos+' memos');
  }catch(err){
    console.error(err);
    const banner=$('#overloadBanner');
    if(banner){
      const tc=Array.isArray(state.tasks)?state.tasks.length:0;
      const mc=Array.isArray(state.memoNotes)?state.memoNotes.length:0;
      banner.textContent='初期表示エラー：'+(err?.message||String(err))+'（保存データ: タスク'+tc+'件・付箋'+mc+'件）';
      banner.classList.remove('hidden');
    }
  }
}

if(document.readyState==='loading'){
  document.addEventListener('DOMContentLoaded',initApp);
}else{
  initApp();
}
