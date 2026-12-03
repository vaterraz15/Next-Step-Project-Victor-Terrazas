import { addDays, localDateKey, startOfWeek, zonedDateTime } from './dates.mjs';
import { buildPlan } from './planner.mjs';
import { sanitizeRoutine } from './routines.mjs';
import { sanitizeCourseWorkload } from './course-workload.mjs';

export const STORE_KEY = 'nextstep.workspace.v1';
export const PALETTE = [
  {color:'#7460cd',bg:'#eeeafb'},
  {color:'#408e86',bg:'#e5f3ef'},
  {color:'#bb874b',bg:'#faf0df'},
  {color:'#608fc5',bg:'#eaf1fc'},
  {color:'#bd6994',bg:'#f9eaf2'},
];
export const uid = (prefix='item') => `${prefix}-${crypto.randomUUID()}`;

export function defaultPrefs() {
  const timezone = 'America/Phoenix';
  const planStart = localDateKey(Date.now(), timezone);
  return {
    timezone, planStart, sessionMinutes:60, minBlockMinutes:15,
    breakMinutes:15, dailyMaxMinutes:180, dailyMaxByDay:{}, finishEarlyHours:24,
    horizonDays:21, autoPlan:false,
    availability:{0:[],1:[{start:'19:00',end:'22:00'}],2:[{start:'19:00',end:'22:00'}],3:[{start:'19:00',end:'22:00'}],4:[{start:'19:00',end:'22:00'}],5:[{start:'19:00',end:'22:00'}],6:[]}
  };
}

export function createEmptyState(prefs = defaultPrefs()) {
  return {schemaVersion:1,demo:false,courses:[],tasks:[],events:[],routines:[],blocks:[],studyRecords:[],sources:[],calendarHiddenIds:[],prefs:structuredClone(prefs),weekStart:startOfWeek(prefs.planStart),planInfo:{unscheduled:[],warnings:[]},savedAt:null};
}

export function createDemoState({planStart} = {}) {
  const prefs=defaultPrefs(); prefs.autoPlan=true;
  const today=localDateKey(Date.now(),prefs.timezone);
  prefs.planStart=startOfWeek(today);
  if(today>prefs.planStart)prefs.planStart=addDays(prefs.planStart,7);
  if(planStart){addDays(planStart,0);prefs.planStart=planStart;}
  const state=createEmptyState(prefs);state.demo=true;
  const base=prefs.planStart;
  state.courses=[
    {id:'demo-success',name:'College Success',...PALETTE[0]},
    {id:'demo-leadership',name:'Organizational Leadership',...PALETTE[1]},
    {id:'demo-projects',name:'Project Management',...PALETTE[2]}
  ];
  const task=(id,title,courseId,module,estimateMinutes,dueOffset)=>({id,title,courseId,module,estimateMinutes,dueAt:zonedDateTime(addDays(base,dueOffset),'23:59',prefs.timezone),availableAt:zonedDateTime(base,'08:00',prefs.timezone),completed:false});
  state.tasks=[
    task('demo-resource','Build the Next Step resource','demo-success','Next Step Project',180,3),
    task('demo-resilience','Resilience reading & discussion','demo-success','Module 12',60,2),
    task('demo-case','Leadership case analysis','demo-leadership','Module 7',120,6),
    task('demo-reflection','Team development reflection','demo-leadership','Module 7',45,4),
    task('demo-planning','Project planning exercise','demo-projects','Module 5',90,8),
  ];
  state.sources=[
    {id:'demo-work',name:'Work calendar',provider:'demo',kind:'work',fileName:'Sample data',importedAt:new Date().toISOString()},
    {id:'demo-personal',name:'Personal time',provider:'demo',kind:'personal',fileName:'Sample data',importedAt:new Date().toISOString()}
  ];
  for(let n=0;n<21;n++) {
    const day=addDays(base,n);const dow=new Date(day+'T12:00:00Z').getUTCDay();
    if(dow===0||dow===6) continue;
    for(const [sourceId,title,start,end] of [['demo-work','Work','09:00','17:00'],['demo-personal','Family time','17:30','19:00']]) {
      state.events.push({id:`${sourceId}-${day}`,uid:`${sourceId}-${day}`,sourceId,title,start:zonedDateTime(day,start,prefs.timezone),end:zonedDateTime(day,end,prefs.timezone),allDay:false,transparent:false});
    }
  }
  const plan=buildPlan({...state,nowISO:new Date().toISOString()});
  state.blocks=plan.blocks; state.planInfo={unscheduled:plan.unscheduled,warnings:plan.warnings};
  return state;
}

function validISO(value, nullable=false) {
  if(nullable && (value===null||value===''))return true;
  return typeof value==='string' && /^\d{4}-\d{2}-\d{2}T/.test(value)
    && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)
    && validDateKey(value.slice(0,10)) && Number.isFinite(Date.parse(value));
}
function validDateKey(value) {
  if(typeof value!=='string')return false;
  try{addDays(value,0);return true;}catch{return false;}
}
function list(value,name,cap=20000) {
  if(!Array.isArray(value)||value.length>cap) throw new Error(`The backup has an invalid ${name} list.`);
  return value;
}
function text(value,fallback='',max=300) {return typeof value==='string'?value.slice(0,max):fallback;}
function bounded(value,min,max,fallback) {return Number.isFinite(+value)&&+value>=min&&+value<=max?+value:fallback;}
function validColor(c,fallback) {return /^#[0-9a-f]{6}$/i.test(c||'')?c:fallback;}

function optionalDateRange(input,startField,endField,label) {
  const range={};
  for(const field of [startField,endField]){
    const value=input[field];
    if(value===undefined||value===null||value==='')continue;
    if(!validDateKey(value))throw new Error(`The backup has an invalid ${label} date.`);
    range[field]=value;
  }
  if(range[startField]&&range[endField]&&range[startField]>range[endField])throw new Error(`The backup has a reversed ${label} date range.`);
  return range;
}

function sourcePageUrl(value) {
  if(typeof value!=='string')return undefined;
  const raw=value.trim();
  if(!raw || raw.length>2048 || !/^https:\/\//i.test(raw) || /[\u0000-\u001f\u007f\\]/.test(raw))return undefined;
  try{
    const url=new URL(raw);
    if(url.protocol!=='https:' || !url.hostname || url.username || url.password)return undefined;
    let path=url.pathname;
    for(let i=0;i<2;i++){
      try{const decoded=decodeURIComponent(path);if(decoded===path)break;path=decoded;}catch{break;}
    }
    // Source links open the assignment/calendar page, never a subscription feed.
    if(/\.(?:ics|ical)(?:$|\/)/i.test(path) || /(?:^|\/)(?:feeds?|ical|icalendar)(?:\/|$)/i.test(path))return undefined;
    const privateParameter=key=>/(?:token|secret|password|credential|api[_-]?key|signature)/i.test(key)
      || /^(?:auth|authorization|key|sig|private|feed|ics|ical|calendar[_-]?feed)$/i.test(key);
    for(const params of [url.searchParams,new URLSearchParams(url.hash.slice(1))]){
      for(const [key,entry] of params){
        if(privateParameter(key) || (/^(?:format|output|type|alt)$/i.test(key) && /^(?:ics|ical|icalendar)$/i.test(entry)))return undefined;
      }
    }
    return url.href;
  }catch{return undefined;}
}

/** Optional provenance and grades; never infer due time, submission, or completion. */
export function sanitizeTaskMetadata(task={}) {
  const metadata={};
  if(!task || typeof task!=='object')return metadata;
  if(validDateKey(task.dueDate))metadata.dueDate=task.dueDate;
  for(const field of ['sourceKey','gradeKey']){
    if(typeof task[field]!=='string')continue;
    const key=task[field].trim();
    // Reject, rather than truncate, overlong identities to avoid key collisions.
    if(key && key.length<=500 && !/[\s<>"'`\\\u0000-\u001f\u007f]/.test(key))metadata[field]=key;
  }
  const url=sourcePageUrl(task.sourceUrl);
  if(url)metadata.sourceUrl=url;
  for(const field of ['sourceCourseCode','scoreText','category']){
    if(typeof task[field]!=='string')continue;
    const value=task[field].trim();
    if(value && !/[<>\u0000-\u001f\u007f]/.test(value))metadata[field]=value.slice(0,120);
  }
  if(task.submittedAt===null)metadata.submittedAt=null;
  else if(validISO(task.submittedAt))metadata.submittedAt=task.submittedAt;
  if(['submitted','graded','complete','missing','unconfirmed'].includes(task.submissionStatus))metadata.submissionStatus=task.submissionStatus;
  if(typeof task.submissionLate==='boolean')metadata.submissionLate=task.submissionLate;
  return metadata;
}

export function validateBackup(input) {
  if(!input || input.schemaVersion!==1) throw new Error('This is not a NextStep version 1 backup.');
  const p={...defaultPrefs(),...(input.prefs||{})};
  try {new Intl.DateTimeFormat('en-US',{timeZone:p.timezone});} catch {throw new Error('The backup uses an invalid timezone.');}
  if(!validDateKey(p.planStart)) throw new Error('The backup has an invalid planning start date.');
  p.sessionMinutes=bounded(p.sessionMinutes,15,240,60);p.minBlockMinutes=bounded(p.minBlockMinutes,5,p.sessionMinutes,15);
  p.breakMinutes=bounded(p.breakMinutes,0,60,15);p.dailyMaxMinutes=bounded(p.dailyMaxMinutes,15,720,180);
  const dayCaps={};
  if(p.dailyMaxByDay && typeof p.dailyMaxByDay==='object' && !Array.isArray(p.dailyMaxByDay)){
    for(let day=0;day<7;day++){
      const value=p.dailyMaxByDay[day];
      if(typeof value==='number' && Number.isFinite(value) && value>=0 && value<=720)dayCaps[day]=value;
    }
  }
  p.dailyMaxByDay=dayCaps;
  p.finishEarlyHours=bounded(p.finishEarlyHours,0,168,24);p.horizonDays=bounded(p.horizonDays,1,90,21);p.autoPlan=!!p.autoPlan;
  const windows={};
  for(let day=0;day<7;day++) {
    windows[day]=list(p.availability?.[day]||[],'availability',5).map(w=>{
      if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(w.start)||!(w.end==='24:00'||/^([01]\d|2[0-3]):[0-5]\d$/.test(w.end))||w.start>=w.end) throw new Error('The backup contains an invalid study window.');
      return {start:w.start,end:w.end};
    });
  }
  p.availability=windows;
  const state=createEmptyState(p);
  state.demo=!!input.demo;
  if(input.projectCalendarId==='fall-2026-semester')state.projectCalendarId=input.projectCalendarId;
  if(input.projectCalendarOptOut===true)state.projectCalendarOptOut=true;
  state.calendarHiddenIds=[...new Set(list(input.calendarHiddenIds??[],'hidden calendar IDs',20000)
    .filter(id=>typeof id==='string'&&id.trim()&&id.length<=2000&&!/[\u0000-\u001f\u007f]/.test(id)))];
  Object.assign(state,optionalDateRange(input,'historyStart','historyEnd','history'));
  if(typeof input.referenceRevision==='string'){
    const revision=input.referenceRevision.trim();
    if(revision&&revision.length<=200&&!/[<>\u0000-\u001f\u007f]/.test(revision))state.referenceRevision=revision;
  }
  if(validISO(input.referenceAppliedAt))state.referenceAppliedAt=input.referenceAppliedAt;
  state.courses=list(input.courses,'courses',100).map((c,i)=>({id:text(c.id),name:text(c.name,'Untitled course'),color:validColor(c.color,PALETTE[i%PALETTE.length].color),bg:validColor(c.bg,PALETTE[i%PALETTE.length].bg),
    ...optionalDateRange(c,'studyFrom','studyThrough','course study'),
    ...sanitizeCourseWorkload(c),
    ...(Object.hasOwn(c,'weeklyTargetMinutes')?{weeklyTargetMinutes:typeof c.weeklyTargetMinutes==='number'&&Number.isFinite(c.weeklyTargetMinutes)&&c.weeklyTargetMinutes>=0&&c.weeklyTargetMinutes<=10080?c.weeklyTargetMinutes:null}:{})}));
  const courseIds=new Set(state.courses.map(c=>c.id));
  state.studyRecords=list(input.studyRecords??[],'reported study records',20000).map(record=>{
    if(!record || typeof record.id!=='string' || !record.id.trim() || record.id.length>300 || /[<>\u0000-\u001f\u007f]/.test(record.id)
      || !courseIds.has(record.courseId) || !validDateKey(record.date) || typeof record.durationMinutes!=='number'
      || !Number.isFinite(record.durationMinutes) || record.durationMinutes<=0 || record.durationMinutes>1440
      || record.start!=null || record.end!=null) throw new Error('The backup contains an invalid reported study record.');
    return {id:record.id,courseId:text(record.courseId),title:text(record.title,'Study session'),date:record.date,
      durationMinutes:record.durationMinutes,status:'done',provenance:'reported'};
  });
  state.tasks=list(input.tasks,'assignments',5000).map(t=>{
    if(!t.id||!courseIds.has(t.courseId)||!validISO(t.dueAt,true)||!validISO(t.availableAt,true)) throw new Error('The backup contains an invalid assignment.');
    return {id:text(t.id),title:text(t.title,'Untitled assignment'),courseId:text(t.courseId),module:text(t.module),estimateMinutes:t.estimateMinutes===null?null:bounded(t.estimateMinutes,1,60000,null),dueAt:t.dueAt||null,availableAt:t.availableAt||null,completed:!!t.completed,...sanitizeTaskMetadata(t)};
  });
  state.sources=list(input.sources||[],'calendars',100).map(s=>({id:text(s.id),name:text(s.name,'Calendar'),provider:text(s.provider,'ics'),kind:text(s.kind),fileName:text(s.fileName),importedAt:validISO(s.importedAt)?s.importedAt:null,rangeStart:validISO(s.rangeStart)?s.rangeStart:null,rangeEnd:validISO(s.rangeEnd)?s.rangeEnd:null}));
  state.events=list(input.events,'events').map(e=>{
    if(!e.id||!validISO(e.start)||!validISO(e.end)||Date.parse(e.end)<=Date.parse(e.start)) throw new Error('The backup contains an invalid calendar event.');
    return {id:text(e.id),uid:text(e.uid),sourceId:text(e.sourceId),title:text(e.title,'Busy'),start:e.start,end:e.end,allDay:!!e.allDay,transparent:!!e.transparent,
      ...(typeof e.manual==='boolean'?{manual:e.manual}:{}),
      ...(['work','personal','break','other'].includes(e.calendarKind)?{calendarKind:e.calendarKind}:{})};
  });
  state.routines=list(input.routines??[],'recurring commitments',100).map((routine,index)=>sanitizeRoutine(routine,index));
  const taskIds=new Set(state.tasks.map(t=>t.id));
  state.blocks=list(input.blocks,'study blocks').map(b=>{
    const courseStudy=b.kind==='course-study';
    const validLink=courseStudy?courseIds.has(b.courseId)&&validDateKey(b.weekStart)&&(b.taskId==null||taskIds.has(b.taskId)):taskIds.has(b.taskId);
    if(!b.id||!validLink||!validISO(b.start)||!validISO(b.end)||Date.parse(b.end)<=Date.parse(b.start)) throw new Error('The backup contains an invalid study block.');
    return {id:text(b.id),taskId:courseStudy&&b.taskId==null?null:text(b.taskId),start:b.start,end:b.end,status:b.status==='done'?'done':'planned',pinned:!!b.pinned,
      ...(['planned','reconstructed','logged','manual'].includes(b.provenance)?{provenance:b.provenance}:{}),
      ...(typeof b.reconstructed==='boolean'?{reconstructed:b.reconstructed}:{}),
      ...(typeof b.manual==='boolean'?{manual:b.manual}:{}),
      ...(courseStudy?{kind:'course-study',courseId:text(b.courseId),title:text(b.title,'Course study'),weekStart:b.weekStart}:{})};
  });
  for(const [name,items] of [['course',state.courses],['assignment',state.tasks],['calendar event',state.events],['recurring commitment',state.routines],['study block',state.blocks],['reported study record',state.studyRecords]]) {
    if(new Set(items.map(x=>x.id)).size!==items.length) throw new Error(`The backup has duplicate ${name} IDs.`);
  }
  if(state.studyRecords.some(record=>state.blocks.some(block=>block.id===record.id)))throw new Error('The backup has a study record ID used by a timed block.');
  if(input.weekStart!=null && input.weekStart!=='' && !validDateKey(input.weekStart)) throw new Error('The backup has an invalid calendar week date.');
  state.weekStart=input.weekStart||startOfWeek(p.planStart);
  // Diagnostics are part of the saved plan. Keep valid entries instead of
  // hiding unscheduled work and conflicts when the workspace is reopened.
  const info=input.planInfo&&typeof input.planInfo==='object'?input.planInfo:{};
  state.planInfo={
    unscheduled:(Array.isArray(info.unscheduled)?info.unscheduled:[]).slice(0,5000)
      .filter(item=>item&&typeof item==='object'&&taskIds.has(item.taskId)&&typeof item.reason==='string')
      .map(item=>({taskId:item.taskId,minutes:typeof item.minutes==='number'&&Number.isFinite(item.minutes)&&item.minutes>=0?item.minutes:null,reason:text(item.reason,'',2000)})),
    warnings:(Array.isArray(info.warnings)?info.warnings:[]).slice(0,1000)
      .filter(warning=>typeof warning==='string').map(warning=>text(warning,'',2000)),
    ...(Object.hasOwn(info,'weeklyUnscheduled')?{weeklyUnscheduled:(Array.isArray(info.weeklyUnscheduled)?info.weeklyUnscheduled:[]).slice(0,1000)
      .filter(item=>item&&typeof item==='object'&&courseIds.has(item.courseId)&&validDateKey(item.weekStart)&&typeof item.minutes==='number'&&Number.isFinite(item.minutes)&&item.minutes>=0&&typeof item.reason==='string')
      .map(item=>({courseId:item.courseId,weekStart:item.weekStart,minutes:item.minutes,reason:text(item.reason,'',2000)}))}:{}),
  };
  state.savedAt=validISO(input.savedAt)?input.savedAt:null;
  return state;
}

export function loadState() {
  try {const raw=localStorage.getItem(STORE_KEY);if(raw) return validateBackup(JSON.parse(raw));} catch(error) {console.warn('Could not restore NextStep workspace:',error.message);}
  return createDemoState();
}
export function persistState(state) {
  state.savedAt=new Date().toISOString();
  localStorage.setItem(STORE_KEY,JSON.stringify(state));
}
