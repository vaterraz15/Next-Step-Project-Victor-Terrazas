import { intervalsOverlap } from './lib/planner.mjs';
import { deriveStudyBreaks, isStudyBreakHidden } from './lib/breaks.mjs';
import { applyReferenceWorkspace, buildHistory } from './lib/history.mjs';
import { buildStudyPlan } from './lib/weekly-study.mjs';
import { weeklyTargetFor, courseStudyCutoff } from './lib/course-workload.mjs';
import { expandRoutines, weeklyCapacity, validatePlanningSetup, applyPlanningSetup } from './lib/routines.mjs';
import { localDateKey, zonedDateTime, addDays, startOfWeek, minutesBetween } from './lib/dates.mjs';
import { parseSyllabus, parseCalendar, parseCanvasCalendar, exportCalendar } from './lib/imports.mjs';
import { readCourseFile } from './lib/file-readers.mjs';
import { requestReferenceWorkspace, PROJECT_CALENDAR_ENABLED } from './lib/hosting.mjs';
import { initializeProjectCalendar } from './lib/project-workspace.mjs';
import { parseCanvasGrades, validateGradeImport, findGradeMatch, applyGradeRecords } from './lib/grade-imports.mjs';
import { loadState, persistState, createEmptyState, createDemoState, validateBackup, sanitizeTaskMetadata, uid, PALETTE } from './lib/state.mjs';

let state=loadState();
const ui={view:'week',filter:'all',search:'',fullDay:false,review:null,importText:'',importCourse:'',importYear:new Date().getFullYear(),processing:false,gradeText:'',gradeReview:null,gradeFilter:'all',rulesDraft:null,routinesDraft:null,courseGoalsDraft:null,planningDraft:null,planDraft:null,calendarDraft:null,storageError:false,historyStart:null,historyEnd:null,historyWeek:null,historyCache:null,showReconstructed:true,referenceError:null,calendarUndo:null};
let lastFocus=null, toastTimer=null;
const DAY_NAMES=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const DAY_ORDER=[1,2,3,4,5,6,0];
const TIMEZONES=[...new Set(['America/Phoenix','America/Los_Angeles','America/Denver','America/Chicago','America/New_York','America/Anchorage','Pacific/Honolulu','Europe/London','Europe/Paris','Asia/Kolkata','Asia/Tokyo','Australia/Sydney','UTC',...(Intl.supportedValuesOf?Intl.supportedValuesOf('timeZone'):[])])];
const icon=(name,cls='')=>`<i data-lucide="${name}" ${cls?`class="${cls}"`:''} aria-hidden="true"></i>`;
const esc=(value='')=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const h=esc;
const taskById=id=>state.tasks.find(t=>t.id===id);
const courseById=id=>state.courses.find(c=>c.id===id)||{name:'Course',...PALETTE[0]};
const duration=m=>m==null?'Add estimate':`${Math.floor(m/60)?`${Math.floor(m/60)}h`:''}${m%60?`${Math.floor(m/60)?' ':''}${Math.round(m%60)}m`:''}`||'0m';
const dateFmt=(value,options={month:'short',day:'numeric'})=>value?new Intl.DateTimeFormat('en-US',{timeZone:state.prefs.timezone,...options}).format(new Date(value)):'No due date';
const timeFmt=value=>dateFmt(value,{hour:'numeric',minute:'2-digit',hour12:true});
const timeInput=value=>new Intl.DateTimeFormat('en-GB',{timeZone:state.prefs.timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(value));
const prettyDate=key=>new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',timeZone:'UTC'}).format(new Date(key+'T12:00:00Z'));
const dateLabel=key=>new Intl.DateTimeFormat('en-US',{weekday:'long',month:'short',day:'numeric',timeZone:'UTC'}).format(new Date(key+'T12:00:00Z'));
const dow=key=>new Date(key+'T12:00:00Z').getUTCDay();
const doneMinutes=id=>state.blocks.filter(b=>b.taskId===id&&b.status==='done').reduce((n,b)=>n+minutesBetween(b.start,b.end),0);
const remaining=t=>t.completed?0:t.estimateMinutes==null?null:Math.max(0,t.estimateMinutes-doneMinutes(t.id));
const isComplete=t=>!!t.completed;
const calendarVisible=item=>!(state.calendarHiddenIds||[]).includes(item.id)&&!isStudyBreakHidden(item,state.calendarHiddenIds||[]);
const activeTasks=()=>state.tasks.filter(t=>!isComplete(t));
const dueSort=t=>t.dueAt?Date.parse(t.dueAt):t.dueDate?Date.parse(zonedDateTime(t.dueDate,'23:59',state.prefs.timezone)):Infinity;
const sortedTasks=()=>[...state.tasks].sort((a,b)=>dueSort(a)-dueSort(b));
const needsReview=t=>!isComplete(t)&&(!t.dueAt||!t.estimateMinutes);
function refreshIcons(){globalThis.lucide?.createIcons({attrs:{'stroke-width':1.8}});}
function save(){try{persistState(state);ui.storageError=false;}catch{ui.storageError=true;toast('Your browser could not save this change. Download a backup before closing.',true);}}
function toast(message,error=false){clearTimeout(toastTimer);document.getElementById('toast-root').innerHTML=`<div class="toast ${error?'error':''}">${icon(error?'circle-alert':'circle-check')}<span>${h(message)}</span></div>`;refreshIcons();toastTimer=setTimeout(()=>document.getElementById('toast-root').innerHTML='',5500);}
function replan(){const plan=buildStudyPlan({...state,nowISO:new Date().toISOString()});state.blocks=plan.blocks;state.planInfo={unscheduled:plan.unscheduled,warnings:plan.warnings,weeklyUnscheduled:plan.weeklyUnscheduled||[]};return plan;}
function changed(message,{plan=true}={}){ui.historyCache=null;if(plan&&state.prefs.autoPlan)replan();save();render();if(message)toast(message);}
function go(view){location.hash=view;if(ui.view===view)render();}
function readView(){const name=location.hash.slice(1);ui.view=['history','week','coursework','imports','rules'].includes(name)?name:(state.referenceRevision?'history':'week');if(ui.view==='rules'){ui.rulesDraft=structuredClone(state.prefs);ui.routinesDraft=structuredClone(state.routines||[]);ui.courseGoalsDraft=Object.fromEntries(state.courses.map(c=>[c.id,c.weeklyTargetMinutes??null]));}}

function render(){
 const label={history:'History',week:'My week',coursework:'Coursework',imports:'Imports',rules:'Study preferences'}[ui.view];
 document.getElementById('app').innerHTML=`<div class="shell">
 <aside class="sidebar" aria-label="Main navigation"><a href="#week" class="brand" aria-label="NextStep home"><span class="brand-mark"><span></span><span></span><span></span></span><span class="brand-name">nextstep</span></a>
 <nav class="nav">${[['history','history','History'],['week','calendar-days','My week'],['coursework','book-open','Coursework'],['imports','folder-input','Imports'],['rules','sliders-horizontal','Preferences']].map(([id,i,text])=>`<a href="#${id}" class="nav-item ${ui.view===id?'active':''}" ${ui.view===id?'aria-current="page"':''} title="${text}">${icon(i)}<span>${text}</span>${id==='coursework'&&activeTasks().length?`<span class="nav-count">${activeTasks().length}</span>`:''}</a>`).join('')}</nav>
 ${state.courses.length?`<div class="sidebar-section"><p class="eyebrow">Your courses</p>${state.courses.slice(0,5).map(c=>`<div class="course-nav"><span class="course-dot" style="--course-color:${c.color}"></span><span>${h(c.name)}</span></div>`).join('')}</div>`:''}
 <div class="side-bottom"><div class="side-note">${icon('sprout')}<strong>Room for what matters.</strong><p>A little planning now. More breathing room later.</p></div>${PROJECT_CALENDAR_ENABLED?`<button class="nav-item" data-action="${state.projectCalendarId?'start-workspace':'load-project-calendar'}">${icon(state.projectCalendarId?'plus':'calendar-days')}<span>${state.projectCalendarId?'Start my own planner':'Open project calendar'}</span></button>`:''}<button class="nav-item" data-action="guide">${icon('circle-help')}<span>How it works</span></button><div class="device-label">${icon('laptop')}<span>Saved on this device</span></div></div></aside>
 <div class="workspace"><header class="topbar"><div class="breadcrumb"><span>${state.projectCalendarId?'Semester project':'Student workspace'}</span>${icon('chevron-right')}<strong>${label}</strong></div><div class="topbar-right"><span class="save-state">${icon(ui.storageError?'circle-alert':'cloud-check')} ${ui.storageError?'Backup recommended':'Saved on this device'}</span><button class="btn-icon" data-action="guide" aria-label="Help and getting started">${icon('circle-help')}</button><span class="avatar" title="Your personal workspace">NS</span></div></header>
 <main class="main" id="main" tabindex="-1">${ui.referenceError?`<div class="alert info">${icon('info')}<div>${h(ui.referenceError)} <button class="text-link" data-action="refresh-reference">Try again</button></div></div>`:''}${({history:renderHistory,week:renderWeek,coursework:renderCoursework,imports:renderImports,rules:renderRules}[ui.view])()}</main></div></div>`;
 refreshIcons();
}
function pageHeading(title,subtitle,actions=''){return `<div class="page-heading"><div><h1>${title}</h1><p>${subtitle}</p></div><div class="heading-actions">${actions}</div></div>`;}
function demoBanner(){return state.demo?`<div class="demo-banner"><div class="banner-copy">${icon('sparkles')}<span>You’re exploring a sample week. Make it yours with your courses and calendar.</span></div><button class="text-link" data-action="start-workspace">Start fresh</button></div>`:'';}
function renderWeek(){
 const tasks=activeTasks();const upcoming=sortedTasks().filter(t=>!isComplete(t)&&Number.isFinite(dueSort(t))&&dueSort(t)>=Date.now());const pastOpen=tasks.filter(t=>Number.isFinite(dueSort(t))&&dueSort(t)<Date.now());const known=tasks.reduce((n,t)=>n+(remaining(t)||0),0);const missing=tasks.filter(needsReview).length;
 const weekEnd=addDays(state.weekStart,7);const planned=state.blocks.filter(b=>b.status!=='done'&&localDateKey(b.start,state.prefs.timezone)>=state.weekStart&&localDateKey(b.start,state.prefs.timezone)<weekEnd);
 const plannedMins=planned.reduce((n,b)=>n+minutesBetween(b.start,b.end),0);
 const recordedMins=state.blocks.filter(b=>b.status==='done'&&localDateKey(b.start,state.prefs.timezone)>=state.weekStart&&localDateKey(b.start,state.prefs.timezone)<weekEnd).reduce((n,b)=>n+minutesBetween(b.start,b.end),0)+(state.studyRecords||[]).filter(r=>r.date>=state.weekStart&&r.date<weekEnd).reduce((n,r)=>n+r.durationMinutes,0);
 const unplaced=state.planInfo?.unscheduled||[];const planWarnings=state.planInfo?.warnings||[];
 const focusedCourse=state.courses.filter(c=>c.finishBy&&courseTargetForWeek(c,state.weekStart)>0&&tasks.some(t=>t.courseId===c.id)).sort((a,b)=>Date.parse(a.finishBy)-Date.parse(b.finishBy))[0];
 return `${pageHeading('Your week, with room to breathe.','A clear plan for school, work, and everything in between.',`<button class="btn" data-action="export-calendar">${icon('calendar-arrow-down')}Export calendar</button><button class="btn btn-primary" data-action="build-plan">${icon('wand-sparkles')}Build my week</button>`)}
 ${demoBanner()}
 ${renderWeeklyBalance()}
 ${(state.planInfo?.weeklyUnscheduled||[]).length?`<div class="alert">${icon('clock-alert')}<div><strong>Some weekly study targets still need time.</strong><p>Your saved plan includes unplanned hours. <button class="text-link" data-action="build-plan">Review the study plan</button></p></div></div>`:''}
 <div class="stats"><div class="stat-card"><div class="stat-icon">${icon('book-open')}</div><p class="stat-label">Assignment time remaining</p><div class="stat-value">${known||!missing?duration(known):'Add estimates'}</div><p class="stat-foot">${tasks.length} open assignment${tasks.length!==1?'s':''}${missing?` · ${missing} to review`:''}</p></div><div class="stat-card"><div class="stat-icon">${icon('calendar-check')}</div><p class="stat-label">Study time this week</p><div class="stat-value">${duration(plannedMins+recordedMins)}</div><p class="stat-foot good">${duration(recordedMins)} recorded · ${duration(plannedMins)} planned</p></div><div class="stat-card"><div class="stat-icon">${icon('sun')}</div><p class="stat-label">${focusedCourse?`${h(focusedCourse.name)} finish goal`:'Your finish-ahead goal'}</p><div class="stat-value ${focusedCourse?'stat-value-goal':''}">${focusedCourse?h(courseGoalLabel(focusedCourse)):state.prefs.finishEarlyHours>=24?`${state.prefs.finishEarlyHours/24} day${state.prefs.finishEarlyHours===24?'':'s'}`:`${state.prefs.finishEarlyHours} hours`}</div><p class="stat-foot">${focusedCourse?'Target for remaining assignments':'Before each assignment is due'}</p></div></div>
 ${unplaced.length?`<div class="alert">${icon('circle-alert')}<div><strong>${unplaced.length} assignment${unplaced.length!==1?'s':''} still need${unplaced.length===1?'s':''} attention.</strong> Some work needs a date, estimate, or more available time. <button class="text-link" data-action="build-plan">Review the plan</button></div></div>`:''}
 ${planWarnings.length?`<div class="alert info">${icon('info')}<div><strong>Review your existing blocks.</strong> ${h(planWarnings[0])}${planWarnings.length>1?` (${planWarnings.length} notices)`:''} <button class="text-link" data-action="build-plan">Review plan</button></div></div>`:''}
 <div class="week-layout"><section class="panel calendar-panel" aria-label="Weekly calendar">${renderCalendar()}</section><aside class="right-stack"><section class="panel"><div class="panel-heading"><h2>Coming up</h2><span class="pill">${upcoming.length} upcoming</span></div><div class="upcoming-list">${upcoming.slice(0,4).map(renderUpcoming).join('')||`<div class="empty-state">${icon('circle-check')}<h3>A little breathing room.</h3><p>Submitted and graded work is already complete.</p></div>`}</div>${pastOpen.length?`<div class="past-record-note">${pastOpen.length} past records are still open. <button class="text-link" data-action="open-review-records">Review records</button></div>`:''}<div class="panel-bottom"><button class="text-link" data-action="nav" data-view="coursework">View all coursework</button></div></section><section class="breathing-card"><div class="breathing-art" aria-hidden="true"><span></span><span></span><span></span></div><h3>A plan that bends with life.</h3><p>Start early. Keep a little room for the unexpected. Your time off belongs on the calendar, too.</p><button class="text-link" style="margin-top:14px;text-align:left" data-action="nav" data-view="rules">Make it fit your routine</button></section></aside></div>`;
}
function renderUpcoming(t){const c=courseById(t.courseId);return `<article class="upcoming-item"><button class="task-check" data-action="complete-task" data-id="${h(t.id)}" aria-label="Mark ${h(t.title)} complete"></button><div class="upcoming-body"><button class="task-title-btn" data-action="edit-task" data-id="${h(t.id)}">${h(t.title)}</button><p class="task-course">${h(c.name)}</p><div class="task-meta"><span>${icon('calendar-clock')}${t.dueAt?dateFmt(t.dueAt,{weekday:'short',month:'short',day:'numeric'}):t.dueDate?`${prettyDate(t.dueDate)} · confirm time`:'Add due date'}</span><span>${icon('clock-3')}${duration(remaining(t))}</span></div></div></article>`;}
function calendarData(){
 if(ui.view==='history'){
  const report=historyReport(),range=historyRange();const blocks=report.blocks.filter(b=>calendarVisible(b)&&(ui.showReconstructed||b.provenance!=='reconstructed'));
  return {history:true,weekStart:historyWeek(),blocks,submissions:report.submissions,range,breaks:deriveStudyBreaks({blocks,events:state.events,routines:state.routines||[],prefs:state.prefs,startDate:range.startDate,endDate:range.endDate}).filter(calendarVisible)};
 }
 return {history:false,weekStart:state.weekStart,blocks:state.blocks.filter(calendarVisible),submissions:[],breaks:deriveStudyBreaks({...state,startDate:state.weekStart,endDate:addDays(state.weekStart,6)}).filter(calendarVisible)};
}
function dayEvents(day,context=calendarData()){
 if(context.history&&(day<context.range.startDate||day>context.range.endDate))return [];
 const start=Date.parse(zonedDateTime(day,'00:00',state.prefs.timezone)),end=Date.parse(zonedDateTime(addDays(day,1),'00:00',state.prefs.timezone));
 return [
 ...[...state.events,...expandRoutines(state.routines||[],{startDate:day,days:1,timezone:state.prefs.timezone})].filter(e=>Date.parse(e.end)>start&&Date.parse(e.start)<end).map(e=>({...e,kind:e.calendarKind==='break'?'break':'busy',source:e.routineId?{name:context.history?'Routine applied to this historical week':'Weekly routine',kind:e.kind}:state.sources.find(s=>s.id===e.sourceId)})),
 ...context.blocks.filter(b=>Date.parse(b.end)>start&&Date.parse(b.start)<end).map(b=>({...b,kind:'study',readOnly:context.history,title:taskById(b.taskId)?.title||b.title||'Study block',course:courseById(taskById(b.taskId)?.courseId||b.courseId)})),
 ...context.breaks.filter(b=>Date.parse(b.end)>start&&Date.parse(b.start)<end)
 ].sort((a,b)=>Date.parse(a.start)-Date.parse(b.start));
}
function calendarAction(e){return e.manual?'edit-calendar-item':e.kind==='break'?'view-break':e.kind==='study'?(e.readOnly?'history-block':'edit-block'):'view-event';}
function layoutEvents(events){
 let group=[],groupEnd=-Infinity,out=[];
 const flush=()=>{if(!group.length)return;const lanes=[];const entries=group.map(e=>{let lane=lanes.findIndex(end=>end<=Date.parse(e.start));if(lane<0)lane=lanes.length;lanes[lane]=Date.parse(e.end);return {...e,lane};});out.push(...entries.map(e=>({...e,lanes:lanes.length})));group=[];};
 for(const e of events){if(Date.parse(e.start)>=groupEnd){flush();groupEnd=-Infinity;}group.push(e);groupEnd=Math.max(groupEnd,Date.parse(e.end));}flush();return out;
}
function renderCalendar(){
 const context=calendarData();const days=Array.from({length:7},(_,i)=>addDays(context.weekStart,i));const today=localDateKey(Date.now(),state.prefs.timezone);
 const displayedItems=days.flatMap(day=>dayEvents(day,context));const windows=[...displayedItems.flatMap(e=>{const start=timeInput(e.start),end=localDateKey(e.end,state.prefs.timezone)!==localDateKey(e.start,state.prefs.timezone)?'24:00':timeInput(e.end);return [{start,end}];}),...Object.values(state.prefs.availability).flat(),...(state.routines||[]).filter(r=>r.enabled!==false).map(r=>({start:r.start,end:r.end}))];
 const firstHour=windows.length?Math.min(...windows.map(w=>Number(w.start.slice(0,2)))):19,lastHour=windows.length?Math.max(...windows.map(w=>Number(w.end.slice(0,2))+Number(w.end.slice(3))/60)):22;
 const startHour=ui.fullDay?0:Math.max(0,Math.floor(firstHour)),endHour=ui.fullDay?24:Math.min(24,Math.ceil(lastHour)),span=endHour-startHour,hourHeight=80,height=span*hourHeight;
 const heading=`${prettyDate(days[0])} to ${prettyDate(days[6])}`;
 return `<div class="panel-heading"><div class="calendar-top"><h2>Your calendar</h2></div><div class="calendar-controls"><button class="btn-icon" data-action="prev-week" aria-label="Previous week" ${context.history&&addDays(context.weekStart,-7)<startOfWeek(context.range.startDate)?'disabled':''}>${icon('chevron-left')}</button><span class="date-range">${h(heading)}</span><button class="btn-icon" data-action="next-week" aria-label="Next week" ${context.history&&addDays(context.weekStart,7)>startOfWeek(context.range.endDate)?'disabled':''}>${icon('chevron-right')}</button></div></div>
 <div class="calendar-toolbar"><div class="legend"><span><i style="--swatch:#b1b5c3"></i>Commitments</span><span><i style="--swatch:#9986dd"></i>Study blocks</span><span><i style="--swatch:#b3d4c3"></i>Personal time</span><span><i style="--swatch:#d6e5f5"></i>Breaks</span>${context.history?'<span><i style="--swatch:#56a487"></i>Actual submissions</span>':''}</div><div class="calendar-controls">${context.history?`<button class="btn btn-quiet btn-sm" data-action="history-show-model" aria-pressed="${ui.showReconstructed}">${ui.showReconstructed?'Hide planned blocks':'Show planned blocks'}</button>`:''}<button class="btn btn-quiet btn-sm" data-action="today">Today</button><button class="btn btn-quiet btn-sm" data-action="full-day">${ui.fullDay?'Routine hours':'Full day'}</button><button class="btn btn-soft btn-sm" data-action="add-calendar-item">${icon('plus')}Add item</button>${ui.calendarUndo?'<button class="btn btn-quiet btn-sm" data-action="undo-calendar-delete">Undo delete</button>':''}</div></div>
 <div class="calendar-scroll"><div class="calendar-grid"><div class="day-headers"><div></div>${days.map(day=>`<div class="day-header ${day===today?'is-today':''} ${!(state.prefs.availability[dow(day)]||[]).length?'is-off':''}">${!context.history||(day>=context.range.startDate&&day<=context.range.endDate)?`<button class="calendar-day-add" data-action="add-calendar-item" data-day="${day}" aria-label="Add item on ${dateLabel(day)}" title="Add item on ${dateLabel(day)}">${icon('plus')}</button>`:''}<div class="day-name">${DAY_NAMES[dow(day)].slice(0,3)}</div><div class="day-number">${+day.slice(-2)}</div>${renderStudyRecords(day)}${context.history&&context.submissions.some(m=>localDateKey(m.submittedAt,state.prefs.timezone)===day)?`<button class="submission-day-count" data-action="history-day-submissions" data-day="${day}">${context.submissions.filter(m=>localDateKey(m.submittedAt,state.prefs.timezone)===day).length} submitted</button>`:''}</div>`).join('')}</div><div class="calendar-body" style="--grid-height:${height}px;--hour-height:${hourHeight}px"><div class="time-column">${Array.from({length:span},(_,i)=>`<span class="time-label" style="top:${i/span*100}%">${(i+startHour)%12||12}${i+startHour<12?'am':'pm'}</span>`).join('')}</div>${days.map(day=>`<div class="day-column ${!(state.prefs.availability[dow(day)]||[]).length?'is-off':''}" data-day="${day}" data-start-hour="${startHour}" data-span="${span}" aria-label="${dateLabel(day)}">${layoutEvents(dayEvents(day,context)).map(e=>renderCalendarEvent(e,day,startHour,endHour)).join('')}</div>`).join('')}</div></div></div>
 <div class="agenda">${days.map(day=>`<div class="agenda-day"><div class="agenda-day-heading"><h3>${dateLabel(day)}</h3>${!context.history||(day>=context.range.startDate&&day<=context.range.endDate)?`<button class="btn-icon" data-action="add-calendar-item" data-day="${day}" aria-label="Add item on ${dateLabel(day)}">${icon('plus')}</button>`:''}</div>${context.history&&context.submissions.some(m=>localDateKey(m.submittedAt,state.prefs.timezone)===day)?`<button class="submission-day-count" data-action="history-day-submissions" data-day="${day}">${context.submissions.filter(m=>localDateKey(m.submittedAt,state.prefs.timezone)===day).length} actual submissions</button>`:''}${renderStudyRecords(day)}${dayEvents(day,context).map(e=>`<button class="agenda-item ${e.kind==='break'?'break':e.provenance==='reconstructed'?'reconstructed':''}" style="--event-color:${e.course?.color||'#a4a8b5'};--event-bg:${e.course?.bg||'#f2f4f7'}" data-action="${calendarAction(e)}" data-id="${h(e.id)}"><span class="agenda-time">${e.allDay?'All day':timeFmt(e.start)}</span><span>${h(e.title)}${e.kind==='study'?`<br><small>${duration(minutesBetween(e.start,e.end))}${e.status==='done'?' · Recorded session':''}</small>${e.provenance==='reconstructed'?'<span class="agenda-provenance">Reconstructed study block</span>':''}`:''}</span></button>`).join('')||`<p class="agenda-empty">${(state.prefs.availability[dow(day)]||[]).length?'Room for what comes next.':'Time off, kept open.'}</p>`}</div>`).join('')}</div>
 <div class="calendar-footer"><span>${icon('globe-2')}${h(state.prefs.timezone.replaceAll('_',' '))} · ${ui.fullDay?'Full day':'Routine hours'}</span><span class="drag-hint">${icon(context.history?'info':'move')}${context.history?'Click any item for details or to delete it':'Drag study blocks, or click an item to edit'}</span></div>`;
}
function renderCalendarEvent(e,day,startHour,endHour){
 const a=Date.parse(zonedDateTime(day,`${String(startHour).padStart(2,'0')}:00`,state.prefs.timezone));
 const z=endHour===24?Date.parse(zonedDateTime(addDays(day,1),'00:00',state.prefs.timezone)):Date.parse(zonedDateTime(day,`${endHour}:00`,state.prefs.timezone));
 const s=Math.max(a,Date.parse(e.start)),end=Math.min(z,Date.parse(e.end));if(end<=s)return '';
 const top=(s-a)/(z-a)*100,high=(end-s)/(z-a)*100;
 const type=e.kind==='break'?'break':e.kind==='study'?(e.provenance==='reconstructed'?'study reconstructed':'study'):e.source?.kind==='personal'?'personal':'busy';
 const title=`${e.provenance==='reconstructed'?'Reconstructed: ':''}${e.title}. ${timeFmt(e.start)} to ${timeFmt(e.end)}${e.kind==='study'?`. ${e.pinned?'Pinned. ':''}${e.status==='done'?'Completed.':''}`:''}`;
 return `<button class="calendar-event ${type} ${e.kind==='study'&&minutesBetween(e.start,e.end)<30?'compact':''} ${e.status==='done'?'done':''} ${e.pinned?'pinned':''}" style="top:${top}%;height:calc(${high}% - 3px);left:calc(${e.lane/e.lanes*100}% + 4px);width:calc(${100/e.lanes}% - 7px);--event-color:${e.course?.color||'#7460cd'};--event-bg:${e.course?.bg||'#eeebff'}" ${e.kind==='study'&&!e.readOnly?'draggable="true"':''} data-action="${calendarAction(e)}" data-id="${h(e.id)}" title="${h(title)}" aria-label="${h(title)}"><span class="event-title">${h(e.kind==='break'?'Break':e.kind==='study'&&minutesBetween(e.start,e.end)<30?`${e.course?.name||'Study'} · ${duration(minutesBetween(e.start,e.end))}`:e.title)}</span>${minutesBetween(e.start,e.end)>=90?`<span class="event-time">${e.allDay?'All day':timeFmt(e.start)}</span>`:''}</button>`;
}
function historyRange(){
 const today=localDateKey(Date.now(),state.prefs.timezone);
 return {startDate:ui.historyStart||state.historyStart||addDays(today,-28),endDate:ui.historyEnd||today};
}
function historyReport(){
 const range=historyRange(),key=`${state.savedAt||''}|${range.startDate}|${range.endDate}`;
 if(ui.historyCache?.key!==key)ui.historyCache={key,report:buildHistory(state,{...range,nowISO:new Date().toISOString()})};
 return ui.historyCache.report;
}
function historyWeek(){
 const range=historyRange(),first=startOfWeek(range.startDate),last=startOfWeek(range.endDate);
 let value=ui.historyWeek||last;if(value<first)value=first;if(value>last)value=last;return value;
}
function leadLabel(minutes){
 if(minutes==null)return 'Deadline not recorded';
 if(minutes===0)return 'At the deadline';const absolute=Math.abs(minutes);
 const value=absolute>=1440?`${(absolute/1440).toFixed(1).replace(/\.0$/,'')} days`:duration(Math.round(absolute));
 return `${value} ${minutes>0?'early':'late'}`;
}
function renderSubmissionRows(rows){return rows.map(m=>`<tr><td><strong>${h(m.title)}</strong><p class="table-subtitle">${h(courseById(m.courseId).name)}</p></td><td>${dateFmt(m.submittedAt,{month:'short',day:'numeric'})}<p class="table-subtitle">${timeFmt(m.submittedAt)}</p></td><td>${m.dueAt?`${dateFmt(m.dueAt)}<p class="table-subtitle">${timeFmt(m.dueAt)}</p>`:'Not recorded'}</td><td><span class="pill ${m.leadMinutes<0?'pill-orange':'pill-green'}">${leadLabel(m.leadMinutes)}</span></td></tr>`).join('');}
function renderHistory(){
 const report=historyReport(),range=historyRange(),week=historyWeek(),summary=report.summary,selected=report.weeks.find(w=>w.weekStart===week);
 const rows=[...report.submissions].sort((a,b)=>Date.parse(b.submittedAt)-Date.parse(a.submittedAt));
 const complete=state.tasks.filter(isComplete).length,weekSubmissions=selected?.submissions||[];const recordedMinutes=(selected?.summary?.loggedMinutes||0)+(selected?.summary?.reportedMinutes||0),modeledMinutes=(selected?.summary?.reconstructedMinutes||0)+(selected?.summary?.manualMinutes||0)+recordedMinutes,unplannedMinutes=(selected?.weeklyUnscheduled||[]).reduce((n,x)=>n+x.minutes,0);
 return `${pageHeading('See how your semester took shape.','Your routine, study blocks, breaks, and actual submissions in one timeline.',`<button class="btn" data-action="view-completed">${icon('circle-check')}View completed work</button><button class="btn btn-primary" data-action="nav" data-view="rules">${icon('sliders-horizontal')}Adjust routine</button>`)}
 <section class="panel history-range-panel"><div class="panel-content"><div class="history-controls"><label>From<input id="history-start" type="date" value="${range.startDate}"></label><label>Through<input id="history-end" type="date" value="${range.endDate}" max="${localDateKey(Date.now(),state.prefs.timezone)}"></label><button class="btn" data-action="history-update-range">Update range</button><span class="history-completion">${icon('circle-check')} ${complete} of ${state.tasks.length} coursework records complete</span></div></div></section>
 <div class="stats history-stats"><div class="stat-card"><div class="stat-icon">${icon('send')}</div><p class="stat-label">Recorded submissions</p><div class="stat-value">${summary.submissionCount}</div><p class="stat-foot">During the selected date range</p></div><div class="stat-card"><div class="stat-icon">${icon('calendar-check')}</div><p class="stat-label">Submitted before the deadline</p><div class="stat-value">${summary.earlyCount}</div><p class="stat-foot">${summary.comparableSubmissionCount} have a confirmed deadline</p></div><div class="stat-card"><div class="stat-icon">${icon('clock-3')}</div><p class="stat-label">Median submission lead time</p><div class="stat-value">${summary.medianLeadMinutes==null?'No dates':`${(summary.medianLeadMinutes/1440).toFixed(1)} days`}</div><p class="stat-foot">Based on actual submitted and due dates</p></div></div>
 <div class="history-week-strip" role="group" aria-label="Choose a historical week">${report.weeks.map(w=>`<button class="history-week-chip ${w.weekStart===week?'active':''}" data-action="history-select-week" data-week="${w.weekStart}" aria-pressed="${w.weekStart===week}"><span>Week of ${prettyDate(w.weekStart)}</span><small>${w.submissions.length} submitted</small></button>`).join('')}</div>
 <section class="panel calendar-panel history-calendar" aria-label="Historical weekly calendar">${renderCalendar()}</section>
 <div class="history-week-notes"><span>${icon('coffee')} ${state.prefs.breakMinutes} minute breaks between study sessions for a walk, water, the restroom, or food.</span><span>${icon('circle-check')} ${weekSubmissions.length} actual submissions in this week.</span><span class="history-capacity-note">${duration(modeledMinutes)} of study in this week${recordedMinutes?` · ${duration(recordedMinutes)} recorded`:''}. ${renderCourseWeekTargets(week)}${renderCourseWeekTargets(week)?'.':''}${unplannedMinutes?` ${duration(unplannedMinutes)} of course targets could not fit the available time.`:''}</span></div>
 <section class="panel history-submissions"><div class="panel-heading"><div><h2>Actual submission timeline</h2><p>${summary.atLeast48hCount} submitted at least two days early · ${summary.lateCount} after the deadline</p></div><span class="pill pill-green">Recorded dates</span></div><div class="table-scroll"><table class="data-table"><thead><tr><th>Assignment</th><th>Submitted</th><th>Due</th><th>Timing</th></tr></thead><tbody>${renderSubmissionRows(rows)||'<tr><td colspan="4" class="empty-table">No recorded submissions fall in this date range.</td></tr>'}</tbody></table></div><div class="panel-bottom"><p class="small muted">Graded records without a submission timestamp are complete in Coursework. They do not receive an invented date on this timeline.</p></div></section>`;
}
function openHistoryBlock(id){
 const b=historyReport().blocks.find(b=>b.id===id);if(!b)return;
 if(b.manual){openCalendarItem(id);return;}
 const recorded=b.provenance==='logged';
 openModal(recorded?'Recorded study session':'Study block',`<p class="modal-description"><strong>${h(b.title||taskById(b.taskId)?.title||'Study and review')}</strong><br>${h(courseById(b.courseId||taskById(b.taskId)?.courseId).name)}</p><p>${dateFmt(b.start,{weekday:'long',month:'long',day:'numeric'})}<br>${timeFmt(b.start)} to ${timeFmt(b.end)} · ${duration(minutesBetween(b.start,b.end))}</p><p class="field-help" style="margin-top:16px">${recorded?'Marked complete in your saved study history.':'Reconstructed from your weekly routine and estimated course workload.'}</p>`,`<div class="calendar-modal-actions"><button class="btn btn-danger" data-action="delete-calendar-item" data-id="${h(id)}">${icon('trash-2')}Delete item</button><button class="btn btn-primary" data-action="close-modal">Done</button></div>`);
}
function openBreak(id){
 const b=calendarData().breaks.find(b=>b.id===id);if(!b)return;
 openModal('A break between study sessions',`<p class="modal-description">${dateFmt(b.start,{weekday:'long',month:'long',day:'numeric'})}<br><strong>${timeFmt(b.start)} to ${timeFmt(b.end)} · ${duration(minutesBetween(b.start,b.end))}</strong></p><p>Take a walk, get water, use the restroom, or grab something to eat. Breaks are excluded from study-hour totals.</p>`,`<div class="calendar-modal-actions"><button class="btn btn-danger" data-action="delete-calendar-item" data-id="${h(id)}">${icon('trash-2')}Delete break</button><div><button class="btn" data-action="edit-routine-settings">Adjust breaks</button><button class="btn btn-primary" data-action="close-modal">Done</button></div></div>`);
}
function openHistorySubmissions(day){const rows=historyReport().submissions.filter(m=>localDateKey(m.submittedAt,state.prefs.timezone)===day);openModal(`Submitted on ${prettyDate(day)}`,`<div class="table-scroll"><table class="data-table"><thead><tr><th>Assignment</th><th>Submitted</th><th>Due</th><th>Timing</th></tr></thead><tbody>${renderSubmissionRows(rows)}</tbody></table></div>`,`<button class="btn btn-primary" data-action="close-modal">Done</button>`,true);}
async function syncReference(){
 ui.referenceError=null;
 try{
  let result;
  if(PROJECT_CALENDAR_ENABLED){
   result=initializeProjectCalendar(state,{idFactory:uid,nowISO:new Date().toISOString()});
  }else{
   const response=await requestReferenceWorkspace();
   if(!response||response.status===204||response.status===404)return false;
   if(!response.ok)throw new Error(response.status===401||response.status===403?'Sign in with the site owner’s ChatGPT account to load the saved project records.':'Your saved project records could not be loaded. Your existing workspace is still available.');
   const reference=await response.json();result=applyReferenceWorkspace(state,reference,{idFactory:uid,nowISO:new Date().toISOString()});
  }
  if(result.changed){state=result.state;ui.historyCache=null;ui.historyStart=state.historyStart||null;ui.historyEnd=null;ui.historyWeek=null;save();location.hash='history';}
  return result.changed;
 }catch(error){ui.referenceError=error.name==='TimeoutError'?'The saved project records are taking longer to load. Your existing workspace is still available.':error.message;return false;}
}
async function boot(){
 await syncReference();if(state.prefs.autoPlan){replan();save();}readView();render();
}

function renderCoursework(){return `${pageHeading('A home for your coursework.','See what is coming, what it needs, and where to start.',`<button class="btn" data-action="add-course">${icon('folder-plus')}Add course</button><button class="btn btn-primary" data-action="add-task">${icon('plus')}Add assignment</button>`)}${demoBanner()}<div class="course-cards">${state.courses.map(c=>{const tasks=state.tasks.filter(t=>t.courseId===c.id),done=tasks.filter(isComplete).length;return `<div class="course-card" style="--course-color:${c.color};--course-bg:${c.bg}"><div class="course-card-top"><div class="course-symbol">${icon('book-open')}</div><div><h3>${h(c.name)}</h3><p>${tasks.length} assignment${tasks.length!==1?'s':''}</p></div></div><p>${done} of ${tasks.length} complete</p><div class="progress-track"><div class="progress-fill" style="width:${tasks.length?done/tasks.length*100:0}%"></div></div></div>`;}).join('')}</div><div class="toolbar"><div class="filter-tabs" role="group" aria-label="Filter coursework">${[['open','To do'],['all','All coursework'],['review','Needs review'],['done','Completed']].map(([id,label])=>`<button class="filter-tab ${ui.filter===id?'active':''}" data-action="filter" data-filter="${id}" aria-pressed="${ui.filter===id}">${label}</button>`).join('')}</div><label class="search-field">${icon('search')}<span class="visually-hidden">Search assignments</span><input id="task-search" type="search" placeholder="Find an assignment" value="${h(ui.search)}"></label></div><section class="panel"><div class="table-scroll" id="coursework-table">${renderCourseTable()}</div></section>`;}
function recordStatus(row){
 if(row.submissionStatus==='submitted'||row.submittedAt)return row.submissionLate?'Submitted late':'Submitted';
 if(row.submissionStatus==='graded')return 'Graded';
 if(row.submissionStatus==='complete')return 'Complete';
 if(row.submissionStatus==='missing')return 'Marked missing';
 return 'No submission shown';
}
function taskStatus(t,planned){
 if(t.completed)return t.submittedAt?(t.submissionLate?'Submitted late':'Submitted'):t.submissionStatus==='graded'?'Graded':'Complete';
 if(t.submissionStatus==='missing')return 'Marked missing';
 if(t.submittedAt)return 'Reopened';
 return needsReview(t)?'Needs review':remaining(t)===0?'Time logged':planned?'Planned':'Ready to plan';
}
function renderCourseTable(){
 const tasks=sortedTasks().filter(t=>(ui.filter!=='open'||!isComplete(t))&&(ui.filter!=='review'||needsReview(t))&&(ui.filter!=='done'||isComplete(t))&&`${t.title} ${t.module} ${courseById(t.courseId).name}`.toLowerCase().includes(ui.search.toLowerCase()));
 return `<table class="data-table"><thead><tr><th>Assignment</th><th>Due</th><th>Submitted / result</th><th>Time left</th><th>Status</th><th><span class="visually-hidden">Actions</span></th></tr></thead><tbody>${tasks.map(t=>{
 const c=courseById(t.courseId),done=isComplete(t),planned=state.blocks.some(b=>b.taskId===t.id&&b.status==='planned');
 return `<tr><td><div class="table-title-wrap"><button class="task-check ${done?'is-done':''}" data-action="complete-task" data-id="${h(t.id)}" aria-label="${done?'Reopen':'Complete'} ${h(t.title)}">${done?icon('check'):''}</button><div><button class="task-title-btn" data-action="edit-task" data-id="${h(t.id)}">${h(t.title)}</button><p class="table-subtitle"><span style="color:${c.color}">${h(c.name)}</span>${t.module?` · ${h(t.module)}`:''}</p></div></div></td><td>${t.dueAt?`${dateFmt(t.dueAt)}<p class="table-subtitle">${timeFmt(t.dueAt)}</p>`:t.dueDate?`${prettyDate(t.dueDate)}<p class="table-subtitle">Confirm due time</p>`:'<span class="pill pill-orange">Add date</span>'}</td><td>${t.submittedAt?`${dateFmt(t.submittedAt)}<p class="table-subtitle">${timeFmt(t.submittedAt)}</p>`:t.submissionStatus==='graded'||t.submissionStatus==='complete'?'<span class="small muted">No timestamp recorded</span>':'<span class="muted">Not recorded</span>'}${t.scoreText?`<p class="table-subtitle">${h(t.scoreText)}</p>`:''}</td><td>${duration(remaining(t))}</td><td><span class="pill ${done?'pill-green':needsReview(t)||t.submissionStatus==='missing'?'pill-orange':planned?'pill-purple':''}">${taskStatus(t,planned)}</span></td><td><div class="row-actions"><button class="btn-icon" data-action="edit-task" data-id="${h(t.id)}" aria-label="Edit ${h(t.title)}">${icon('pencil')}</button><button class="btn-icon" data-action="delete-task" data-id="${h(t.id)}" aria-label="Delete ${h(t.title)}">${icon('trash-2')}</button></div></td></tr>`;
 }).join('')||`<tr><td colspan="6" class="empty-table">${state.tasks.length?'No assignments match this view.':'Import a syllabus or add your first assignment to get started.'}</td></tr>`}</tbody></table>`;
}
function renderImports(){return `${pageHeading('Bring it all together.','Your coursework and commitments, in one place.',`<button class="btn" data-action="export-backup">${icon('download')}Download backup</button>`)}
 ${demoBanner()}${ui.gradeReview?renderGradeReview():''}${ui.review?.kind==='canvas'?`<section class="panel canvas-review-panel"><div class="panel-content">${renderSyllabusReview()}</div></section>`:''}<div class="import-layout"><section class="panel"><div class="panel-content"><h2>Start with your syllabus</h2><p class="muted">Bring in assignment dates and the time each section needs.</p>
 <div class="field-row" style="margin-top:20px"><div class="field"><label for="import-course">Default course name</label><input id="import-course" placeholder="e.g. College Success" value="${h(ui.importCourse)}"><p class="field-help">Used when a file does not name its courses.</p></div><div class="field"><label for="import-year">Year for dates without a year</label><input id="import-year" type="number" min="2000" max="2100" value="${ui.importYear}"></div></div>
 <div class="drop-zone" id="syllabus-drop"><div class="drop-icon">${icon('file-up')}</div><h3>Drop your syllabus or module outline</h3><p>PDF, Word, text, or CSV · up to 12 MB</p><button class="btn" data-action="browse-syllabus">${icon('upload')}Choose a file</button><input class="visually-hidden" type="file" id="syllabus-file" accept=".pdf,.docx,.txt,.csv,.md,.markdown,.ics,.ical" aria-label="Choose a syllabus file"></div>
 <div class="or-divider">or paste the details</div><label for="syllabus-text" class="visually-hidden">Syllabus or module text</label><textarea id="syllabus-text" rows="6" placeholder="Module 12: Building resilience&#10;Reading and notes | Due: 12/04/2026 | Estimated time: 1 hour&#10;Discussion questions | Due: 12/05/2026 | Estimated time: 30 minutes">${h(ui.importText)}</textarea><p class="field-help">Include section names, due dates, and estimated hours or minutes. You can fill in missing details during review.</p>
 <div class="form-actions"><button class="text-link" data-action="sample-syllabus">Try a sample outline</button><button class="btn btn-primary" data-action="parse-syllabus" ${ui.processing?'disabled':''}>${ui.processing?'<span class="import-spinner"></span>':icon('list-checks')}${ui.processing?'Reading file...':'Review assignments'}</button></div>
 ${ui.review&&ui.review.kind!=='canvas'?renderSyllabusReview():''}
 <div class="small-divider"></div><p class="small muted">Files are read on this device. Scanned PDFs need selectable text or a pasted transcript. Imported dates and estimates always get a review step.</p></div></section>
 <div><section class="panel canvas-import-card"><div class="panel-content"><div class="provider-top"><div class="provider-icon canvas-icon">${icon('graduation-cap')}</div><h2>Canvas coursework</h2><span class="pill pill-purple">New</span></div><p class="muted" style="margin-top:12px">Bring assignment titles, courses, and due dates straight from a Canvas calendar file.</p><p class="field-help">We add deadlines to Coursework. You can confirm due times and study estimates before building your week.</p><div class="provider-actions" style="margin-top:18px"><button class="btn btn-sm" data-action="browse-canvas">${icon('upload')}Import Canvas .ics</button><button class="text-link" data-action="canvas-help">Using a feed link</button></div><input class="visually-hidden" type="file" id="canvas-file" accept=".ics,.ical" aria-label="Choose a Canvas calendar file"><div class="small-divider"></div><h3 class="small">Add your submission history</h3><p class="field-help">Bring in the Grades page to confirm due times, submitted work, and graded attendance.</p><div class="provider-actions" style="margin-top:14px;flex-wrap:wrap"><button class="btn btn-sm" data-action="open-grade-import">${icon('clipboard-paste')}Paste grades</button><button class="text-link" data-action="browse-grades">Import status file</button></div><input class="visually-hidden" type="file" id="grade-file" accept=".json,.txt" aria-label="Choose a grade status file"></div></section><section class="panel" style="margin-top:20px"><div class="panel-content"><h2>Add your calendar commitments</h2><p class="muted">Bring in a calendar file to keep study blocks clear of busy time.</p><div class="provider-list">${[['google','Google Calendar','<span class="google-g">G</span>'],['apple','Apple Calendar',icon('calendar')]].map(([id,label,mark])=>`<div class="provider-card"><div class="provider-top"><div class="provider-icon">${mark}</div><h3>${label}</h3><span class="pill">File import</span></div><p>Import an exported .ics calendar. Reimport the same source when it changes.</p><div class="provider-actions"><button class="btn btn-sm" data-action="browse-calendar" data-provider="${id}">${icon('upload')}Import .ics</button><button class="text-link" data-action="calendar-help" data-provider="${id}">How to export</button></div></div>`).join('')}</div>
 <div class="provider-actions" style="margin-top:16px"><button class="text-link" data-action="browse-calendar" data-provider="ics">Import another .ics calendar</button></div><input class="visually-hidden" type="file" id="calendar-file" accept=".ics,.ical" aria-label="Choose a calendar file">
 <div class="connection-status">${icon('info')}<span>Calendar files are snapshots. Live Google and Apple account sync is not connected in this version. Study blocks update here; export them when you are ready.</span></div></div></section>
 <section class="panel source-panel" style="margin-top:20px"><div class="panel-heading"><h2>Your calendar sources</h2></div><div class="panel-content" style="padding-top:0">${state.sources.map(s=>`<div class="source-item">${icon(s.kind==='personal'?'heart':'calendar-days')}<div class="source-item-info"><strong>${h(s.name)}</strong><small>${state.events.filter(e=>e.sourceId===s.id).length} events${s.importedAt?` · ${state.demo?'Sample data':`Imported ${dateFmt(s.importedAt)}`}`:''}</small>${s.rangeEnd?`<small style="display:block">Includes occurrences through ${dateFmt(s.rangeEnd)}</small>`:''}</div><button class="btn-icon" data-action="delete-source" data-id="${h(s.id)}" aria-label="Remove ${h(s.name)}">${icon('trash-2')}</button></div>`).join('')||'<p class="small muted">No calendars imported yet.</p>'}</div></section>
 <section class="panel" style="margin-top:20px"><div class="panel-content"><h2>Take your workspace with you</h2><p class="muted">A backup includes your assignments, imported events, preferences, and study blocks.</p><div class="form-actions"><button class="text-link" data-action="restore-backup">Restore a backup</button><button class="text-link" data-action="sample-csv">Get CSV template</button></div><input class="visually-hidden" type="file" id="backup-file" accept=".json" aria-label="Choose a NextStep backup"></div></section></div></div>`;}
function renderSyllabusReview(){
 const review=ui.review,canvas=review.kind==='canvas',today=localDateKey(Date.now(),state.prefs.timezone);
 const rows=review.assignments.map((r,i)=>({r,i})).filter(({r})=>!canvas||review.showPast||!r._date||r._date>=today);
 const selected=review.assignments.filter(r=>!canvas||r._selected).length;
 const past=review.assignments.filter(r=>r._date&&r._date<today).length;
 return `<div class="review-wrap"><div class="panel-heading" style="padding:0 0 15px"><div><h3>${canvas?'Review your Canvas coursework':`Review ${review.assignments.length} assignment${review.assignments.length!==1?'s':''}`}</h3>${canvas?`<p class="field-help">${review.assignments.length} assignments found · ${selected} selected</p>`:''}</div><span class="pill pill-purple">Not added yet</span></div>
 ${review.warnings.length?`<div class="alert info">${icon('info')}<div>${review.warnings.map(w=>`<p>${h(w)}</p>`).join('')}</div></div>`:''}
 ${canvas?`<div class="canvas-review-controls"><label class="check-row"><input id="show-past-canvas" type="checkbox" ${review.showPast?'checked':''}>Show ${past} earlier assignment${past===1?'':'s'}</label><div class="provider-actions"><button class="text-link" data-action="select-visible-canvas">Select visible</button><button class="text-link" data-action="clear-canvas-selection">Clear selection</button></div></div><p class="small muted" style="margin-bottom:16px">Today and upcoming dates are selected initially. Choose only work you still need to do. A date without a due time stays in Needs review until you confirm the time in Canvas. Blank study estimates stay blank.</p>`:''}
 ${review.assignments.length?`${canvas?'':`<p class="small muted" style="margin-bottom:15px">Check the titles, dates, and minutes below. Blank estimates or dates can be saved for later. Matching assignments update their dates and estimates; use distinct module labels for repeated tasks.</p>`}<div class="table-scroll"><table class="data-table review-table ${canvas?'canvas-review-table':''}"><thead><tr>${canvas?'<th>Include</th>':''}<th>Assignment</th><th>Due date</th><th>Due time</th><th>Available from</th><th>Minutes</th><th></th></tr></thead><tbody>${rows.map(({r,i})=>`<tr>${canvas?`<td><input type="checkbox" aria-label="Include ${h(r.title)}" data-review-index="${i}" data-review-field="_selected" ${r._selected?'checked':''}></td>`:''}<td><label class="visually-hidden" for="review-title-${i}">Assignment ${i+1} title</label><input id="review-title-${i}" data-review-index="${i}" data-review-field="title" value="${h(r.title)}"><input aria-label="Module for ${h(r.title)}" data-review-index="${i}" data-review-field="module" placeholder="Module (optional)" value="${h(r.module||'')}" style="margin-top:7px">${r.course?`<p class="table-subtitle">${h(r.course)}</p>`:''}${r.sourceUrl?`<a class="text-link source-link" href="${h(r.sourceUrl)}" target="_blank" rel="noopener noreferrer">View in Canvas</a>`:''}${r.issues?.length?`<p class="review-note">${r.issues.map(h).join(' ')}</p>`:''}</td><td><input aria-label="Due date for ${h(r.title)}" type="date" data-review-index="${i}" data-review-field="date" value="${h(r._date||'')}"></td><td><input aria-label="Due time for ${h(r.title)}" type="time" data-review-index="${i}" data-review-field="time" value="${h(r._time??'23:59')}">${canvas&&!r._time?'<p class="field-help">Confirm in Canvas</p>':''}</td><td><input aria-label="Available date for ${h(r.title)}" type="date" data-review-index="${i}" data-review-field="availableDate" value="${h(r._availableDate||'')}"><input aria-label="Available time for ${h(r.title)}" type="time" data-review-index="${i}" data-review-field="availableTime" value="${h(r._availableTime||'00:00')}" style="margin-top:6px"></td><td><input aria-label="Estimated minutes for ${h(r.title)}" type="number" min="1" max="60000" data-review-index="${i}" data-review-field="estimateMinutes" value="${r.estimateMinutes??''}"></td><td><button class="btn-icon" data-action="remove-review-row" data-index="${i}" aria-label="Remove ${h(r.title)} from import">${icon('x')}</button></td></tr>`).join('')||`<tr><td colspan="${canvas?7:6}" class="empty-table">No current or upcoming assignments in this file. Turn on earlier assignments to review them.</td></tr>`}</tbody></table></div>${state.demo?`<label class="check-row"><input id="replace-demo" type="checkbox" ${review.replaceDemo!==false?'checked':''}>Replace the sample workspace with these assignments</label>`:''}<div class="form-actions"><button class="btn btn-quiet" data-action="cancel-review">Cancel review</button><button class="btn btn-primary" data-action="confirm-syllabus" ${!selected?'disabled':''}>${icon('check')}Add ${canvas?`${selected} selected`:'to coursework'}</button></div>`:`<div class="empty-state">${icon('file-search')}<h3>No assignment rows found yet.</h3><p>${canvas?'This file has no supported Canvas assignment entries. Try a newer Canvas calendar export.':'Try pasting the assignment section, one task per line, with a due date or an estimated duration. You can also add assignments manually.'}</p></div>`}</div>`;
}
function courseTargetForWeek(course,week){
 const start=Date.parse(zonedDateTime(week,'00:00',state.prefs.timezone)),end=Date.parse(zonedDateTime(addDays(week,7),'00:00',state.prefs.timezone));
 const from=course.studyFrom?Date.parse(zonedDateTime(course.studyFrom,'00:00',state.prefs.timezone)):-Infinity;
 const through=course.studyThrough?Date.parse(zonedDateTime(addDays(course.studyThrough,1),'00:00',state.prefs.timezone)):Infinity;
 return Math.min(through,courseStudyCutoff(course),end)>Math.max(from,start)?weeklyTargetFor(course,week):0;
}
function courseGoalLabel(course){
 if(!course.finishBy)return '';
 const date=localDateKey(course.finishBy,state.prefs.timezone);
 return timeInput(course.finishBy)==='00:00'?`${prettyDate(addDays(date,-1))} at midnight`:`${prettyDate(date)} at ${timeFmt(course.finishBy)}`;
}
function renderCourseWeekTargets(week){
 return state.courses.filter(c=>courseTargetForWeek(c,week)>0).map(c=>`${h(c.name)}: ${duration(courseTargetForWeek(c,week))} weekly target${c.finishBy?` · Finish goal: ${h(courseGoalLabel(c))}`:''}`).join(' · ');
}
function renderCourseWorkloadNote(course){
 const parts=[];
 if(course.studyCompletedAt)parts.push(`Study completed ${dateFmt(course.studyCompletedAt)}.`);
 if(course.weeklyTargetOverrides?.length)parts.push(course.weeklyTargetOverrides.map(x=>`${duration(x.minutes)} for the week of ${prettyDate(x.weekStart)}`).join('; ')+'.');
 if(course.finishBy)parts.push(`Finish goal: ${courseGoalLabel(course)}.`);
 return parts.length?`<small class="course-workload-note">${h(parts.join(' '))}</small>`:'';
}
function studyRecordsForDay(day){
 const today=localDateKey(Date.now(),state.prefs.timezone);
 if(day>today)return [];
 if(ui.view==='history'){const range=historyRange();if(day<range.startDate||day>range.endDate)return [];}
 return (state.studyRecords||[]).filter(record=>record.date===day);
}
function renderStudyRecords(day){
 return studyRecordsForDay(day).map(record=>`<button class="reported-study-card" data-action="edit-study-record" data-id="${h(record.id)}" title="${h(record.title)}"><strong>${h(courseById(record.courseId).name)} · ${duration(record.durationMinutes)}</strong><span>Recorded study</span></button>`).join('');
}
function renderWeeklyBalance(){
 if(!(state.routines||[]).length&&!state.courses.some(c=>c.weeklyTargetMinutes>0))return '';
 const cap=weeklyCapacity({routines:state.routines||[],events:state.events,prefs:state.prefs,weekStart:state.weekStart});
 const target=state.courses.reduce((n,c)=>n+courseTargetForWeek(c,state.weekStart),0),gap=Math.max(0,target-cap.usableMinutes);
 return `<section class="weekly-balance ${gap?'has-shortfall':''}"><div><span class="eyebrow">Your weekly balance</span><h2>${gap?`${duration(gap)} more study requested than fits`:'A week built around your commitments'}</h2><p>${duration(cap.availableMinutes)} available before breaks · ${duration(cap.usableMinutes)} usable study time · ${duration(target)} course targets</p><p class="course-week-targets">${renderCourseWeekTargets(state.weekStart)}</p><p class="field-help">${gap?'The planner will keep work, family time, class, and your stop times protected. Unscheduled study remains visible.':'Assignment blocks count toward course targets. Extra study fills the remaining target where there is room.'}</p></div><button class="btn" data-action="nav" data-view="rules">Adjust my routine</button></section>`;
}
function renderWeeklyShortfall(plan){
 const rows=plan.weeklyUnscheduled||[];if(!rows.length)return '';
 return `<div class="alert info"><div><strong>Some weekly study does not fit</strong><p>These hours stay unscheduled rather than spilling into your commitments or past your study cutoff.</p><ul class="unscheduled-list">${rows.slice(0,18).map(r=>`<li><strong>${h(courseById(r.courseId).name)} · week of ${prettyDate(r.weekStart)}</strong><p>${duration(r.minutes)} still unplanned. ${h(r.reason)}</p></li>`).join('')}</ul>${rows.length>18?`<p>${rows.length-18} additional course weeks also have a shortfall.</p>`:''}</div></div>`;
}
function renderRoutineFields(){
 const routines=ui.routinesDraft||state.routines||[],goals=ui.courseGoalsDraft||{};
 return `<section class="panel routine-panel"><div class="panel-content"><div class="routine-heading"><div><h2>Protect your commitments first</h2><p class="muted">Work, family, travel, and class repeat every week. Study blocks fit around them.</p></div><button type="button" class="btn" data-action="add-routine">${icon('plus')}Add recurring time</button></div>${routines.length?`<div class="routine-list">${routines.map(r=>`<div class="routine-row" data-routine-id="${h(r.id)}"><div class="routine-identity"><label class="check-row"><input type="checkbox" data-routine-field="enabled" ${r.enabled!==false?'checked':''}>Enabled</label><label>Commitment<input data-routine-field="title" required maxlength="120" value="${h(r.title)}"></label><label>Type<select data-routine-field="kind">${[['work','Work'],['personal','Family / personal'],['commute','Travel'],['class','Class'],['other','Other']].map(([k,label])=>`<option value="${k}" ${r.kind===k?'selected':''}>${label}</option>`).join('')}</select></label></div><div><span class="field-label">Repeats on</span><div class="weekday-checks">${DAY_ORDER.map(d=>`<label><input type="checkbox" data-routine-day="${d}" ${r.days.includes(d)?'checked':''}><span>${DAY_NAMES[d].slice(0,3)}</span></label>`).join('')}</div><div class="routine-times"><label>From<input data-routine-field="start" type="time" required value="${r.start}"></label><label>Until<input data-routine-field="end" type="text" inputmode="numeric" pattern="(?:[01][0-9]|2[0-3]):[0-5][0-9]|24:00" required value="${r.end}" placeholder="17:30"></label><button type="button" class="btn-icon" data-action="remove-routine" data-id="${h(r.id)}" aria-label="Remove ${h(r.title)}">${icon('trash-2')}</button></div><div class="routine-times"><label>Starts <small>(optional)</small><input data-routine-field="startDate" type="date" value="${r.startDate||''}"></label><label>Ends <small>(optional)</small><input data-routine-field="endDate" type="date" value="${r.endDate||''}"></label></div></div></div>`).join('')}</div>`:'<p class="routine-empty">Add the times you already owe to work, family, class, and travel. Give Wednesday its own work hours if you leave early for class.</p>'}<div class="small-divider"></div><div class="routine-heading"><div><h2>Weekly course study targets</h2><p class="muted">Total time outside class, including assignments, reading, and review. Use 0 to pause a course.</p></div></div><div class="weekly-targets">${state.courses.map(c=>`<label>${h(c.name)}<span><input type="number" min="0" max="168" step="0.25" data-course-goal="${h(c.id)}" value="${(goals[c.id]??c.weeklyTargetMinutes??0)/60}"> hours / week</span>${renderCourseWorkloadNote(c)}</label>`).join('')||'<p class="muted">Add a course to set its weekly study target.</p>'}</div><p class="field-help">Assignment blocks count toward this total. The planner adds general study only for the remaining target, and shows any hours it cannot fit. Dated targets apply only to their listed weeks. General study stops when a course is finished or reaches its finish goal.</p><div class="form-actions"><button type="button" class="text-link" data-action="browse-planning">Import a weekly routine file</button><input id="planning-file" class="visually-hidden" type="file" accept=".json" aria-label="Choose a weekly routine file"></div></div></section>`;
}
function collectRoutineFields(){
 const rows=[...document.querySelectorAll('[data-routine-id]')];
 if(document.getElementById('rules-form'))ui.routinesDraft=rows.map(el=>{const old=(ui.routinesDraft||state.routines||[]).find(r=>r.id===el.dataset.routineId)||{};const field=name=>el.querySelector(`[data-routine-field="${name}"]`);return {...old,id:el.dataset.routineId,title:field('title').value.trim(),kind:field('kind').value,enabled:field('enabled').checked,days:[...el.querySelectorAll('[data-routine-day]:checked')].map(d=>Number(d.dataset.routineDay)),start:field('start').value,end:field('end').value.trim(),startDate:field('startDate').value||undefined,endDate:field('endDate').value||undefined};}).map(r=>{if(!r.startDate)delete r.startDate;if(!r.endDate)delete r.endDate;return r;});
 ui.courseGoalsDraft=Object.fromEntries([...document.querySelectorAll('[data-course-goal]')].map(el=>[el.dataset.courseGoal,Math.round(Number(el.value||0)*60)]));
}
function planningSummary(setup){
 const rows=setup.routines.map(r=>`<li><strong>${h(r.title)}</strong><span>${r.days.map(d=>DAY_NAMES[d].slice(0,3)).join(', ')} · ${r.start} to ${r.end}</span></li>`).join('');
 return `<p class="modal-description">${h(setup.label||'Weekly commitments and study windows')} · ${h(setup.timezone)}</p><ul class="routine-import-summary">${rows}</ul><h3 style="margin-top:18px">Weekly study targets</h3><p>${setup.weeklyTargets.map(c=>`${h(c.course)}: ${duration(c.minutes)}`).join(' · ')||'No course targets'}</p><h3 style="margin-top:18px">Study windows</h3><p>${DAY_ORDER.map(d=>`${DAY_NAMES[d].slice(0,3)}: ${(setup.availability[d]||[]).map(w=>`${w.start} to ${w.end}`).join(', ')||'Off'}`).join('<br>')}</p>${setup.notes?.length?`<div class="alert info" style="margin-top:18px"><div>${setup.notes.map(n=>`<p>${h(n)}</p>`).join('')}</div></div>`:''}<p class="field-help">This replaces your recurring routine, study windows, daily caps, and matching course targets. Existing coursework, imported calendar events, and completed study history stay in place.</p>`;
}
function showImportWarnings(warnings){openModal('A few import details need attention',`<div class="alert info"><div>${warnings.map(w=>`<p>${h(w)}</p>`).join('')}</div></div>`,`<button class="btn btn-primary" data-action="close-modal">Got it</button>`);}
function showPlanningReview(setup){ui.planningDraft=setup;const checked=applyPlanningSetup(state,setup);openModal('Review your weekly routine',planningSummary(setup)+(checked.warnings.length?`<div class="alert"><div>${checked.warnings.map(w=>`<p>${h(w)}</p>`).join('')}</div></div>`:''),`<button class="btn" data-action="close-modal">Cancel</button><button class="btn btn-primary" data-action="confirm-planning">Apply weekly routine</button>`,true);}

function renderRules(){
 const p=ui.rulesDraft||state.prefs;
 return `${pageHeading('Make the plan fit your life.','Choose your study windows. We will work around the rest.',`<button class="btn btn-primary" data-action="save-rules">${icon('check')}Save preferences</button>`)}<form id="rules-form">${renderRoutineFields()}<div class="rules-layout"><section class="panel"><div class="panel-content"><h2>When do you want to study?</h2><p class="muted" style="margin-bottom:18px">These are possible study windows, not hours you have to fill. Imported busy time is always kept clear. Leave a daily limit blank to use the default.</p>
 ${DAY_ORDER.map(d=>`<div class="availability-row"><label class="day-toggle"><input type="checkbox" name="day-${d}-enabled" ${p.availability[d]?.length?'checked':''} data-day-toggle="${d}">${DAY_NAMES[d].slice(0,3)}</label><div class="day-windows">${p.availability[d]?.length?p.availability[d].map((w,j)=>`<div class="time-window"><input type="time" aria-label="${DAY_NAMES[d]} study start ${j+1}" name="day-${d}-start-${j}" value="${w.start}"><span>to</span><input type="text" inputmode="numeric" pattern="(?:[01][0-9]|2[0-3]):[0-5][0-9]|24:00" aria-label="${DAY_NAMES[d]} study end ${j+1}" name="day-${d}-end-${j}" value="${w.end}">${p.availability[d].length>1?`<button type="button" class="btn-icon" data-action="remove-window" data-day="${d}" data-index="${j}" aria-label="Remove study window">${icon('x')}</button>`:''}</div>`).join(''):`<span class="day-off">Time off</span>`}${p.availability[d]?.length&&p.availability[d].length<3?`<button type="button" class="btn-icon" data-action="add-window" data-day="${d}" aria-label="Add another ${DAY_NAMES[d]} study window">${icon('plus')}</button>`:''}<label class="day-cap">Daily limit <input type="number" min="0" max="12" step="0.25" name="day-${d}-cap" aria-label="${DAY_NAMES[d]} daily study limit in hours" value="${p.dailyMaxByDay?.[d]!=null?p.dailyMaxByDay[d]/60:''}" placeholder="${p.dailyMaxMinutes/60}"> hours</label></div></div>`).join('')}
 </div></section><div><section class="rules-summary"><h3>Leave a little breathing room.</h3><p>A three-hour assignment can become three smaller sessions. Choose a pace you can sustain and a finish target that leaves room for changes.</p></section><section class="panel"><div class="panel-content"><h2>Your planning rhythm</h2>
 <div class="setting-item"><div><label for="session-minutes">Study block length</label><small>Long assignments are split into smaller sessions.</small></div><select id="session-minutes" name="sessionMinutes">${[30,45,60,90,120].map(n=>`<option value="${n}" ${p.sessionMinutes===n?'selected':''}>${duration(n)}</option>`).join('')}</select></div>
 <div class="setting-item"><div><label for="break-minutes">Break between blocks</label><small>A little space to reset.</small></div><select id="break-minutes" name="breakMinutes">${[0,5,10,15,20,30].map(n=>`<option value="${n}" ${p.breakMinutes===n?'selected':''}>${n} minutes</option>`).join('')}</select></div>
 <div class="setting-item"><div><label for="daily-max">Default daily limit</label><small>The limits beside each day’s study windows take priority.</small></div><select id="daily-max" name="dailyMaxMinutes">${[60,90,120,180,240,300,360,480].map(n=>`<option value="${n}" ${p.dailyMaxMinutes===n?'selected':''}>${duration(n)}</option>`).join('')}</select></div>
 <div class="setting-item"><div><label for="finish-early">Finish ahead by</label><small>Plan to finish this long before the official deadline.</small></div><select id="finish-early" name="finishEarlyHours">${[[0,'No buffer'],[6,'6 hours'],[12,'12 hours'],[24,'1 day'],[48,'2 days'],[72,'3 days']].map(([n,label])=>`<option value="${n}" ${p.finishEarlyHours===n?'selected':''}>${label}</option>`).join('')}</select></div>
 <div class="setting-item"><div><label for="auto-plan">Keep my plan up to date</label><small>Rebuild unfinished, unpinned blocks when assignments or commitments change.</small></div><label class="toggle"><input id="auto-plan" name="autoPlan" type="checkbox" ${p.autoPlan?'checked':''}><span class="toggle-track"></span></label></div>
 </div></section><section class="panel" style="margin-top:20px"><div class="panel-content"><div class="field"><label for="plan-start">Planning starts</label><input id="plan-start" name="planStart" type="date" value="${p.planStart}"></div><div class="field"><label for="timezone">Timezone</label><select id="timezone" name="timezone">${[...new Set([p.timezone,...TIMEZONES])].map(tz=>`<option value="${tz}" ${p.timezone===tz?'selected':''}>${tz.replaceAll('_',' ')}</option>`).join('')}</select></div><div class="field" style="margin-bottom:0"><label for="horizon">Plan how far ahead?</label><select id="horizon" name="horizonDays">${[[7,'1 week'],[14,'2 weeks'],[21,'3 weeks'],[28,'4 weeks'],[56,'8 weeks']].map(([n,label])=>`<option value="${n}" ${p.horizonDays===n?'selected':''}>${label}</option>`).join('')}</select></div></div></section></div></div></form><div class="danger-zone"><div><h3 class="small">Your workspace, your data</h3><p>Back up your work or return to the sample week.</p></div><div class="heading-actions"><button class="btn" data-action="export-backup">${icon('download')}Download backup</button><button class="btn btn-quiet" data-action="reset-demo">Load sample week</button></div></div>`;
}
function openModal(title,body,footer='',wide=false){
 lastFocus=document.activeElement;document.getElementById('app').inert=true;
 document.getElementById('modal-root').innerHTML=`<div class="modal-backdrop"><section class="modal ${wide?'wide':''}" role="dialog" aria-modal="true" aria-labelledby="modal-title"><header class="modal-header"><h2 id="modal-title">${h(title)}</h2><button class="btn-icon" data-action="close-modal" aria-label="Close dialog">${icon('x')}</button></header><div class="modal-body">${body}</div>${footer?`<footer class="modal-footer">${footer}</footer>`:''}</section></div>`;
 document.body.style.overflow='hidden';refreshIcons();document.querySelector('.modal [autofocus],.modal input,.modal button')?.focus();
}
function closeModal(){ui.planDraft=null;document.getElementById('modal-root').innerHTML='';document.getElementById('app').inert=false;document.body.style.overflow='';lastFocus?.isConnected&&lastFocus.focus();}
function confirmModal(title,body,action,id='',label='Confirm'){openModal(title,`<p class="modal-description">${body}</p>`,`<button class="btn" data-action="close-modal">Cancel</button><button class="btn btn-primary" data-action="${action}" data-id="${h(id)}">${label}</button>`);}
function openTask(id){
 if(!state.courses.length){openCourse(true);return;}
 const t=id?taskById(id):null;
 openModal(t?'Edit assignment':'Add an assignment',`${t?.submittedAt||t?.submissionStatus?`<div class="alert ${t?.completed?'success':'info'}">${icon('clipboard-check')}<div><strong>${recordStatus(t)}</strong>${t.submittedAt?`<p>${dateFmt(t.submittedAt,{month:'short',day:'numeric',year:'numeric'})} at ${timeFmt(t.submittedAt)}</p>`:t.submissionStatus==='graded'||t.submissionStatus==='complete'?'<p>Recorded without a submission timestamp.</p>':''}${t.scoreText?`<p>Result shown: ${h(t.scoreText)}</p>`:''}</div></div>`:''}<form id="task-form"><input type="hidden" name="id" value="${h(t?.id||'')}"><div class="field"><label for="task-title">Assignment or section name</label><input autofocus id="task-title" name="title" required maxlength="200" placeholder="e.g. Read chapter 4 and take notes" value="${h(t?.title||'')}"></div><div class="field-row"><div class="field"><label for="task-course">Course</label><select id="task-course" name="courseId">${state.courses.map(c=>`<option value="${h(c.id)}" ${t?.courseId===c.id?'selected':''}>${h(c.name)}</option>`).join('')}</select></div><div class="field"><label for="task-module">Module <small>(optional)</small></label><input id="task-module" name="module" placeholder="e.g. Module 12" value="${h(t?.module||'')}"></div></div><div class="field-row"><div class="field"><label for="task-due">Official due date</label><input id="task-due" name="dueDate" type="date" value="${t?.dueAt?localDateKey(t.dueAt,state.prefs.timezone):t?.dueDate||''}"></div><div class="field"><label for="task-due-time">Due time</label><input id="task-due-time" name="dueTime" type="time" value="${t?.dueAt?timeInput(t.dueAt):t?'':'23:59'}"></div></div><div class="field-row"><div class="field"><label for="task-minutes">Estimated minutes</label><input id="task-minutes" name="estimateMinutes" type="number" min="1" max="60000" placeholder="e.g. 180 for 3 hours" value="${t?.estimateMinutes??''}"><p class="field-help">Use the estimate from your module, or your own best estimate.</p></div><div class="field"><label for="task-release">Available from <small>(optional)</small></label><input id="task-release" name="availableDate" type="date" value="${t?.availableAt?localDateKey(t.availableAt,state.prefs.timezone):''}"><label for="task-release-time" style="margin:8px 0 5px">Available time</label><input id="task-release-time" name="availableTime" type="time" value="${t?.availableAt?timeInput(t.availableAt):'00:00'}"><p class="field-help">We will not schedule it before this date and time.</p></div></div><p class="small muted">Dates use ${h(state.prefs.timezone.replaceAll('_',' '))}. Assignments without a confirmed due date, time, or estimate can be saved for review.</p>${t?.sourceUrl?`<p style="margin-top:12px"><a class="text-link" href="${h(t.sourceUrl)}" target="_blank" rel="noopener noreferrer">View original assignment in Canvas</a></p>`:''}</form>`,`<button class="btn" data-action="close-modal">Cancel</button><button class="btn btn-primary" data-action="save-task">${icon('check')}Save assignment</button>`);
}
function openCourse(thenTask=false){openModal('Add a course',`<form id="course-form"><input type="hidden" name="thenTask" value="${thenTask?'yes':'no'}"><div class="field"><label for="course-name">Course name</label><input autofocus id="course-name" name="name" required maxlength="100" placeholder="e.g. Organizational Leadership"></div><p class="small muted">Each course gets its own color on your calendar.</p></form>`,`<button class="btn" data-action="close-modal">Cancel</button><button class="btn btn-primary" data-action="save-course">Add course</button>`);}
function openPlan(){
 ui.planDraft=buildStudyPlan({...state,nowISO:new Date().toISOString()});const plan=ui.planDraft;
 const blocks=plan.blocks.filter(b=>b.status==='planned'&&!b.pinned).sort((a,b)=>Date.parse(a.start)-Date.parse(b.start));
 let lastDay='';const list=blocks.slice(0,50).map(b=>{const day=localDateKey(b.start,state.prefs.timezone);const heading=day!==lastDay?`<div class="plan-day">${dateLabel(day)}</div>`:'';lastDay=day;return `${heading}<div class="plan-block"><span class="plan-time">${timeFmt(b.start)}<br><span class="muted">to ${timeFmt(b.end)}</span></span><span class="plan-task">${h(taskById(b.taskId)?.title||b.title||'Study block')}</span><span class="plan-duration">${duration(minutesBetween(b.start,b.end))}</span></div>`;}).join('');
 const unplaced=plan.unscheduled.length?`<div class="alert"><div style="width:100%"><strong>Some work still needs attention</strong><ul class="unscheduled-list">${plan.unscheduled.map(u=>`<li><strong>${h(taskById(u.taskId)?.title||'Assignment')}${u.minutes!=null?` · ${duration(u.minutes)} unplanned`:''}</strong><p>${h(u.reason)}</p></li>`).join('')}</ul><p class="small" style="margin-top:10px">You can add availability, adjust estimates, or reduce your finish-ahead goal in Preferences.</p></div></div>`:'';
 const warnings=plan.warnings.length?`<div class="alert info">${icon('info')}<div>${plan.warnings.slice(0,10).map(w=>`<p>${h(w)}</p>`).join('')}</div></div>`:'';
 openModal('Review your study plan.',`<p class="modal-description">Assignments are planned by deadline first. Additional course study fills the remaining weekly targets where time is available. Completed and pinned blocks stay in place.</p><div class="plan-summary"><div><strong>${duration(plan.stats.scheduledMinutes)}</strong><span>new study time</span></div><div><strong>${plan.stats.blockCount}</strong><span>new blocks</span></div><div><strong>${plan.unscheduled.length}</strong><span>tasks to review</span></div></div>${unplaced}${renderWeeklyShortfall(plan)}${warnings}${list||`<div class="empty-state">${icon('calendar-heart')}<h3>${activeTasks().length?'No new blocks fit yet.':'Your next step is a little coursework.'}</h3><p>${activeTasks().length?'Review the dates, estimates, and study windows above.':'Add an assignment or import a syllabus, then build your week.'}</p></div>`}${blocks.length>50?`<p class="small muted">Showing the first 50 of ${blocks.length} new blocks. All are included when you apply the plan.</p>`:''}<label class="check-row"><input id="plan-auto" type="checkbox" ${state.prefs.autoPlan?'checked':''}>Keep this plan updated when coursework or commitments change</label><p class="field-help">Applies to this planner. Google and Apple calendars change only when you import an exported file.</p>`,`<button class="btn" data-action="close-modal">Keep current plan</button><button class="btn btn-primary" data-action="apply-plan" ${!state.tasks.length&&!state.courses.some(c=>c.weeklyTargetMinutes>0)?'disabled':''}>${icon('calendar-check')}Apply study blocks</button>`,true);
}
function openBlock(id){const b=state.blocks.find(x=>x.id===id);if(!b)return;if(b.manual){openCalendarItem(id);return;}const t=taskById(b.taskId);openModal('Your study block',`<p class="modal-description"><strong>${h(t?.title||b.title||'Study block')}</strong><br>${h(courseById(t?.courseId||b.courseId).name)}</p><form id="block-form"><input type="hidden" name="id" value="${h(b.id)}"><div class="field"><label for="block-date">Date</label><input id="block-date" name="date" type="date" required value="${localDateKey(b.start,state.prefs.timezone)}"></div><div class="field-row"><div class="field"><label for="block-start">Start time</label><input id="block-start" name="start" type="time" required value="${timeInput(b.start)}"></div><div class="field"><label for="block-end">End time</label><input id="block-end" name="end" type="time" required value="${timeInput(b.end)}"></div></div><label class="check-row"><input name="pinned" type="checkbox" checked>Keep this block fixed when the plan updates</label><p class="small muted">A manual change can be outside your usual study windows, but it must stay clear of busy time and other study blocks.</p></form><div class="form-actions"><button class="text-link" data-action="block-done" data-id="${h(id)}">${b.status==='done'?'Mark as unfinished':'Mark this session complete'}</button><button class="btn btn-quiet btn-sm" data-action="remove-block" data-id="${h(id)}">Remove block</button></div>`,`<button class="btn" data-action="close-modal">Cancel</button><button class="btn btn-primary" data-action="save-block">Save block</button>`);}
function defaultCalendarDate(day){
 const today=localDateKey(Date.now(),state.prefs.timezone),week=ui.view==='history'?historyWeek():state.weekStart;
 if(day)return day;let chosen=today>=week&&today<=addDays(week,6)?today:week;
 if(ui.view==='history'){const range=historyRange();if(chosen<range.startDate)chosen=range.startDate;if(chosen>range.endDate)chosen=range.endDate;}
 return chosen;
}
function calendarItemById(id){
 const saved=state.events.find(e=>e.id===id)||state.blocks.find(b=>b.id===id)||(state.studyRecords||[]).find(r=>r.id===id);if(saved)return saved;
 const context=calendarData();return context.blocks.find(b=>b.id===id)||context.breaks.find(b=>b.id===id)||expandRoutines(state.routines||[],{startDate:context.weekStart,days:7,timezone:state.prefs.timezone}).find(e=>e.id===id);
}
function openStudyRecord(id){
 const record=(state.studyRecords||[]).find(r=>r.id===id);if(!record)return;
 openModal('Recorded study',`<form id="study-record-form"><input type="hidden" name="id" value="${h(id)}"><div class="field"><label for="study-record-title">Title</label><input id="study-record-title" name="title" required maxlength="120" value="${h(record.title)}"></div><div class="field"><label for="study-record-course">Course</label><select id="study-record-course" name="courseId">${state.courses.map(c=>`<option value="${h(c.id)}" ${c.id===record.courseId?'selected':''}>${h(c.name)}</option>`).join('')}</select></div><div class="field-row"><div class="field"><label for="study-record-date">Date</label><input id="study-record-date" name="date" type="date" required max="${localDateKey(Date.now(),state.prefs.timezone)}" value="${record.date}"></div><div class="field"><label for="study-record-hours">Recorded hours</label><input id="study-record-hours" name="hours" type="number" required min="0.0167" max="24" step="any" value="${record.durationMinutes/60}"></div></div><p class="field-help">Your reported study time for this day. Add exact times below if you want it placed on the hourly calendar.</p><div class="field-row"><div class="field"><label for="study-record-start">Start time (optional)</label><input id="study-record-start" name="start" type="time"></div><div class="field"><label for="study-record-end">End time (optional)</label><input id="study-record-end" name="end" type="text" inputmode="numeric" pattern="(?:[01][0-9]|2[0-3]):[0-5][0-9]|24:00" placeholder="22:30 or 24:00"></div></div></form>`,`<div class="calendar-modal-actions"><button class="btn btn-danger" data-action="delete-calendar-item" data-id="${h(id)}">${icon('trash-2')}Delete item</button><button class="btn btn-primary" data-action="save-study-record">Save changes</button></div>`);
}
function saveStudyRecord(){
 const form=document.getElementById('study-record-form');if(!form?.reportValidity())return;
 const data=new FormData(form),id=String(data.get('id')),old=(state.studyRecords||[]).find(r=>r.id===id);if(!old)throw new Error('This study record is no longer available.');
 const date=addDays(String(data.get('date')),0),title=String(data.get('title')||'').trim(),courseId=String(data.get('courseId')),durationMinutes=Math.round(Number(data.get('hours'))*60),startTime=String(data.get('start')||''),endTime=String(data.get('end')||'');
 if(!title||!state.courses.some(c=>c.id===courseId)||!Number.isFinite(durationMinutes)||durationMinutes<1||durationMinutes>1440)throw new Error('Enter a title, course, and valid recorded duration.');
 if(date>localDateKey(Date.now(),state.prefs.timezone))throw new Error('A recorded study session cannot be in the future.');
 if(!!startTime!==!!endTime)throw new Error('Enter both a start and end time, or leave both blank.');
 if(startTime){
  if(endTime<=startTime)throw new Error('Use an end time after the start time. Enter 24:00 for midnight.');
  const start=zonedDateTime(date,startTime,state.prefs.timezone),end=zonedDateTime(date,endTime,state.prefs.timezone);
  if(Date.parse(end)>Date.now())throw new Error('A recorded study session must have ended.');
  if(Math.round(minutesBetween(start,end))!==durationMinutes)throw new Error('The start and end times must match the recorded hours.');
  if(state.blocks.some(b=>b.id!==id&&(b.manual||b.status==='done'||b.pinned)&&intervalsOverlap(start,end,b.start,b.end)))throw new Error('These times overlap another fixed study session.');
  state.blocks=state.blocks.filter(b=>b.manual||b.pinned||b.status==='done'||!intervalsOverlap(start,end,b.start,b.end));
  state.blocks.push({id,title,taskId:null,kind:'course-study',courseId,weekStart:startOfWeek(date),start,end,status:'done',pinned:true,manual:true,provenance:'logged'});
  state.studyRecords=state.studyRecords.filter(r=>r.id!==id);
 }else state.studyRecords=state.studyRecords.map(r=>r.id===id?{...r,title,date,courseId,durationMinutes}:r);
 ui.calendarUndo=null;focusCalendarDate(date);closeModal();changed('Recorded study updated.');
}
function openCalendarItem(id=null,day){
 const item=id?calendarItemById(id):null;if(id&&!item)return;
 const study=!!item&&(item.kind==='course-study'||!!item.taskId),source=state.sources.find(s=>s.id===item?.sourceId);
 const kind=study?'study':item?.calendarKind||(source?.kind==='personal'?'personal':source?.kind==='work'?'work':'other');
 const date=item?localDateKey(item.start,state.prefs.timezone):defaultCalendarDate(day),start=item?timeInput(item.start):'18:30',end=item?(localDateKey(item.end,state.prefs.timezone)>date&&timeInput(item.end)==='00:00'?'24:00':timeInput(item.end)):'19:30';
 openModal(item?'Edit calendar item':'Add calendar item',`<form id="calendar-item-form"><input type="hidden" name="id" value="${h(item?.id||'')}"><div class="field"><label for="calendar-item-title">Title</label><input id="calendar-item-title" name="title" required maxlength="120" value="${h(item?.title||'')}" placeholder="Reading, family time, an appointment..."></div><div class="field-row"><div class="field"><label for="calendar-item-kind">Type</label><select id="calendar-item-kind" name="kind">${[['study','Study session'],['work','Work'],['personal','Family / personal'],['break','Break'],['other','Other commitment']].map(([value,label])=>`<option value="${value}" ${value===kind?'selected':''}>${label}</option>`).join('')}</select></div><div class="field"><label for="calendar-item-date">Date</label><input id="calendar-item-date" name="date" type="date" required value="${date}"></div></div><div class="field ${kind==='study'?'':'hidden'}" id="calendar-item-course-field"><label for="calendar-item-course">Course</label><select id="calendar-item-course" name="courseId" ${kind==='study'?'required':''}><option value="">Choose a course</option>${state.courses.map(c=>`<option value="${h(c.id)}" ${c.id===(item?.courseId||taskById(item?.taskId)?.courseId)?'selected':''}>${h(c.name)}</option>`).join('')}</select></div><div class="field-row"><div class="field"><label for="calendar-item-start">Start time</label><input id="calendar-item-start" name="start" type="time" required value="${start}"></div><div class="field"><label for="calendar-item-end">End time</label><input id="calendar-item-end" name="end" type="text" inputmode="numeric" pattern="(?:[01][0-9]|2[0-3]):[0-5][0-9]|24:00" placeholder="22:30 or 24:00" required value="${end}"></div></div>${!item?`<div class="field"><label for="calendar-item-repeat">Repeat</label><select id="calendar-item-repeat" name="repeat"><option value="none">Just this date</option><option value="weekly">Every week for 4 weeks</option><option value="weekdays">Weekdays for 4 weeks</option></select></div>`:''}<p class="field-help">Use any date, including a past date. Manually added study sessions stay fixed when your plan updates.</p></form>`,`<div class="calendar-modal-actions">${item?`<button class="btn btn-danger" data-action="delete-calendar-item" data-id="${h(item.id)}">${icon('trash-2')}Delete item</button>`:'<button class="btn" data-action="close-modal">Cancel</button>'}<button class="btn btn-primary" data-action="save-calendar-item">${item?'Save changes':'Add to calendar'}</button></div>`);
}
function focusCalendarDate(date){
 const today=localDateKey(Date.now(),state.prefs.timezone);
 if(ui.view==='history'&&date<=today){const range=historyRange();ui.historyWeek=startOfWeek(date);const first=date<range.startDate?date:range.startDate,last=date>range.endDate?date:range.endDate;if((Date.parse(last)-Date.parse(first))/86400000>365){ui.historyStart=ui.historyWeek;ui.historyEnd=addDays(ui.historyWeek,6)>today?today:addDays(ui.historyWeek,6);}else{ui.historyStart=first;ui.historyEnd=last;}}
 else{state.weekStart=startOfWeek(date);if(ui.view==='history'){ui.view='week';location.hash='week';}}
}
function saveCalendarItem(){
 const form=document.getElementById('calendar-item-form');if(!form?.reportValidity())return;
 const data=new FormData(form),id=String(data.get('id')||''),title=String(data.get('title')||'').trim(),kind=String(data.get('kind')),date=String(data.get('date')),startTime=String(data.get('start')),endTime=String(data.get('end')),courseId=String(data.get('courseId')||'');
 if(!title)throw new Error('Give this calendar item a title.');
 if(!['study','work','personal','break','other'].includes(kind))throw new Error('Choose a calendar item type.');
 if(endTime<=startTime)throw new Error('Choose an end time after the start time on the same date.');
 if(kind==='study'&&!state.courses.some(c=>c.id===courseId))throw new Error('Choose a course for this study session.');
 const old=id?calendarItemById(id):null;if(id&&!old)throw new Error('This item is no longer on your calendar.');
 const repeat=String(data.get('repeat')||'none'),dates=repeat==='weekly'?Array.from({length:4},(_,i)=>addDays(date,i*7)):repeat==='weekdays'?Array.from({length:28},(_,i)=>addDays(date,i)).filter(d=>![0,6].includes(dow(d))):[date];
 const additions=dates.map(d=>{const eventId=id||uid(kind==='study'?'manual-study':'manual-event');return {id:eventId,title,start:zonedDateTime(d,startTime,state.prefs.timezone),end:zonedDateTime(d,endTime,state.prefs.timezone),date:d};});
 for(const item of additions){
  if(kind==='study'){
   const busy=[...state.events,...expandRoutines(state.routines||[],{startDate:item.date,days:1,timezone:state.prefs.timezone})].filter(e=>e.id!==id&&!e.transparent);
   if(busy.some(e=>intervalsOverlap(item.start,item.end,e.start,e.end)))throw new Error('This study session overlaps a commitment. Choose another time or delete that occurrence first.');
   if(state.blocks.some(b=>b.id!==id&&calendarVisible(b)&&(b.manual||b.pinned||b.status==='done')&&intervalsOverlap(item.start,item.end,b.start,b.end)))throw new Error('This time overlaps a fixed study session. Choose another time or edit that session first.');
  }
  if(old?.status==='done'&&Date.parse(item.end)>Date.now())throw new Error('A completed session must stay in the past.');
 }
 if(state.blocks.length+additions.length>20000||state.events.length+additions.length>20000)throw new Error('This calendar has reached its saved-item limit. Remove unused items first.');
 const sources=[...state.sources],sourceId=`manual-${kind}`;
 if(kind!=='study'&&!sources.some(s=>s.id===sourceId)){if(sources.length>=100)throw new Error('This workspace has reached its calendar-source limit. Remove an unused source first.');sources.push({id:sourceId,name:kind==='personal'?'Personal commitments':kind==='break'?'Manual breaks':'Manual calendar items',provider:'manual',kind:kind==='personal'?'personal':kind==='work'?'work':'other',importedAt:new Date().toISOString(),fileName:''});}
 const keptBlocks=state.blocks.filter(b=>b.id!==id&&(b.manual||b.pinned||b.status==='done'||!additions.some(item=>intervalsOverlap(item.start,item.end,b.start,b.end))));
 const keptEvents=state.events.filter(e=>e.id!==id);
 if(kind==='study')keptBlocks.push(...additions.map(item=>({id:item.id,title,taskId:null,kind:'course-study',courseId,weekStart:startOfWeek(item.date),start:item.start,end:item.end,status:old?.status==='done'?'done':'planned',pinned:true,manual:true,provenance:'manual'})));
 else keptEvents.push(...additions.map(item=>({id:item.id,uid:item.id,sourceId,title,start:item.start,end:item.end,allDay:false,transparent:false,manual:true,calendarKind:kind})));
 state.blocks=keptBlocks;state.events=keptEvents;state.sources=sources;ui.calendarUndo=null;ui.historyCache=null;focusCalendarDate(date);closeModal();changed(id?'Calendar item updated.':`${additions.length===1?'Calendar item':`${additions.length} calendar items`} added.`);
}
function deleteCalendarItem(id){
 const item=calendarItemById(id);if(!item)return;
 let undo;
 if((state.studyRecords||[]).some(r=>r.id===id)){
  undo={type:'study-record',item:structuredClone(item)};state.studyRecords=state.studyRecords.filter(r=>r.id!==id);
 }else if(item.routineId){
  const routine=state.routines.find(r=>r.id===item.routineId),date=localDateKey(item.start,state.prefs.timezone);if(!routine)return;
  if((routine.excludedDates||[]).length>=1000)throw new Error('This routine has reached its date-exclusion limit. Edit the series in Preferences.');
  routine.excludedDates=[...new Set([...(routine.excludedDates||[]),date])].sort();undo={type:'routine',routineId:routine.id,date};
 }else if(state.events.some(e=>e.id===id)){
  undo={type:'event',item:structuredClone(item)};state.events=state.events.filter(e=>e.id!==id);
 }else{
  const saved=state.blocks.find(b=>b.id===id);
  const hidden=!saved||!saved.manual&&saved.status!=='done';
  if(hidden&&(state.calendarHiddenIds||[]).length>=20000)throw new Error('The calendar has reached its removal limit.');
  undo={type:'block',item:saved?structuredClone(saved):null,hiddenId:hidden?id:null};
  if(hidden)state.calendarHiddenIds=[...new Set([...(state.calendarHiddenIds||[]),id])];
  if(saved)state.blocks=state.blocks.filter(b=>b.id!==id);
 }
 ui.calendarUndo=undo;closeModal();changed(item.routineId?'This occurrence was deleted. Other dates are unchanged.':'Calendar item deleted.',{plan:undo.type==='routine'||undo.type==='event'||undo.type==='study-record'});
 clearTimeout(toastTimer);document.getElementById('toast-root').innerHTML=`<div class="toast">${icon('circle-check')}<span>${item.routineId?'This occurrence was deleted.':'Calendar item deleted.'}</span><button class="toast-undo" data-action="undo-calendar-delete">Undo</button></div>`;refreshIcons();toastTimer=setTimeout(()=>document.getElementById('toast-root').innerHTML='',8000);
}
function undoCalendarDelete(){
 const undo=ui.calendarUndo;if(!undo)return;
 if(undo.type==='study-record'){
  if(!(state.studyRecords||[]).some(r=>r.id===undo.item.id))state.studyRecords=[...(state.studyRecords||[]),undo.item];
 }else if(undo.type==='routine'){
  const routine=state.routines.find(r=>r.id===undo.routineId);if(!routine)throw new Error('This recurring series has been removed. Add it again in Preferences.');
  routine.excludedDates=(routine.excludedDates||[]).filter(date=>date!==undo.date);
 }else if(undo.type==='event'){
  if(!state.events.some(e=>e.id===undo.item.id))state.events.push(undo.item);
 }else{
  if(undo.hiddenId)state.calendarHiddenIds=(state.calendarHiddenIds||[]).filter(id=>id!==undo.hiddenId);
  if(undo.item&&!state.blocks.some(b=>b.id===undo.item.id))state.blocks.push(undo.item);
 }
 ui.calendarUndo=null;changed('Calendar item restored.',{plan:undo.type==='routine'||undo.type==='event'||undo.type==='study-record'});
}
function openEvent(id){
 const e=calendarItemById(id);if(!e)return;
 if(e.manual){openCalendarItem(id);return;}
 const source=state.sources.find(s=>s.id===e.sourceId);
 openModal(e.routineId?'Recurring calendar item':'Calendar item',`<p class="modal-description"><strong>${h(e.title)}</strong><br>${dateFmt(e.start,{weekday:'long',month:'long',day:'numeric'})}<br>${e.allDay?'All day':`${timeFmt(e.start)} to ${timeFmt(e.end)}`}</p><p class="field-help">${e.routineId?'Delete this date only, or edit the full series in Preferences.':`Source: ${h(source?.name||'Manual entry')}. Deleting it here only changes this planner.`}</p>`,`<div class="calendar-modal-actions"><button class="btn btn-danger" data-action="delete-calendar-item" data-id="${h(e.id)}">${icon('trash-2')}${e.routineId?'Delete this occurrence':'Delete item'}</button><div>${e.routineId?'<button class="btn" data-action="edit-routine-settings">Edit series</button>':''}<button class="btn btn-primary" data-action="close-modal">Done</button></div></div>`);
}
function openGuide(){openModal('A little ahead, one step at a time.',`<p class="modal-description">NextStep turns the weekly planning toolkit into a working calendar for students balancing school and a job.</p>${[['folder-input','Bring in the details','Import a syllabus or module outline, then review each task, due date, and time estimate. Add an .ics calendar file for work and personal commitments.'],['sliders-horizontal','Choose when you want to study','Set realistic study windows, a daily limit, breaks, and a finish-ahead goal. Keep days off when you want them.'],['wand-sparkles','Build your week','We split larger assignments into sessions and schedule them around your busy time. Anything that cannot fit stays visible for review.'],['calendar-check','Adjust as life happens','Move or pin a block, mark completed work, and rebuild what is left. Turn on automatic plan updates in Preferences.'],['download','Take the plan with you','Export a calendar file to Google or Apple Calendar, or download a full workspace backup. Files are snapshots, not live account sync.']].map(([i,title,copy])=>`<div class="guide-step">${icon(i)}<div><h3>${title}</h3><p>${copy}</p></div></div>`).join('')}<div class="alert info">${icon('laptop')}<p>Your workspace is stored in this browser. Download a backup to move it to another device or keep a copy.</p></div>`,`<button class="btn btn-quiet" data-action="research">Research behind the toolkit</button><button class="btn btn-primary" data-action="close-modal">Got it</button>`);}
function openResearch(){openModal('Why this approach?',`<p class="modal-description">This app grew from Victor Terrazas’s Weekly Planning Toolkit for Working Students and his Next Step action research project.</p><div class="guide-step">${icon('calendar-check')}<div><h3>Start earlier and leave room.</h3><p>In the project, starting assignments when they became available and reserving weekday study time helped Victor finish most work before its deadline and keep most weekends free. He evaluated the routine through assignment completion and his own observations, without detailed session logs.</p></div></div><div class="guide-step">${icon('heart')}<div><h3>Consider progress and pressure.</h3><p>Aeon et al. (2021) found associations between time management, academic achievement, and well-being. Macan et al. (1990) found that students who perceived more control over time reported less overload and tension. These findings do not establish that this app will cause better grades.</p></div></div><div class="guide-step">${icon('sliders-horizontal')}<div><h3>Use a plan you can adjust.</h3><p>Stanford’s Center for Teaching and Learning recommends realistic time blocks, specific tasks, and buffer time. Those principles informed the study windows, assignment estimates, and finish-ahead goal here. The software itself is a new extension of the toolkit.</p></div></div><h3 style="margin-bottom:14px">References</h3><div class="small" style="line-height:1.8"><p>Aeon, B., Faber, A., & Panaccio, A. (2021). Does time management work? A meta-analysis. <em>PLOS ONE, 16</em>(1), e0245066. <a href="https://doi.org/10.1371/journal.pone.0245066" target="_blank" rel="noopener noreferrer">Read the study</a>.</p><p style="margin-top:13px">Macan, T. H., Shahani, C., Dipboye, R. L., & Phillips, A. P. (1990). College students’ time management: Correlations with academic performance and stress. <em>Journal of Educational Psychology, 82</em>(4), 760-768. <a href="https://doi.org/10.1037/0022-0663.82.4.760" target="_blank" rel="noopener noreferrer">Read the study</a>.</p><p style="margin-top:13px">Stanford University, Center for Teaching and Learning. (n.d.). <em>Weekly planning: Time blocking method</em>. <a href="https://ctl.stanford.edu/weekly-planning-time-blocking-method" target="_blank" rel="noopener noreferrer">Read the guide</a>.</p></div>`,`<button class="btn btn-primary" data-action="close-modal">Done</button>`);}
function calendarExportItems(){const blocks=state.blocks.filter(b=>b.status==='planned'&&calendarVisible(b));const breaks=[...deriveStudyBreaks({...state,blocks}),...state.events.filter(e=>e.manual&&e.calendarKind==='break').map(e=>({...e,kind:'break',provenance:'planned'}))].filter(calendarVisible);return {blocks,breaks};}
function openExport(){const {blocks,breaks}=calendarExportItems();openModal('Take your study plan with you.',`<p class="modal-description">Download ${blocks.length} planned study block${blocks.length===1?'':'s'} and ${breaks.length} breaks as a standard .ics calendar file. Your imported work and personal events are not included.</p><div class="alert info">${icon('info')}<div><strong>This is a calendar file, not a live connection.</strong><p>Import it into a separate study calendar in Google or Apple Calendar. A later export does not update or remove earlier imports, so replace your previous imported plan to avoid duplicates.</p></div></div><p class="small muted">The dates include timezone information. The file preserves your block names, start times, and durations.</p>`,`<button class="btn" data-action="close-modal">Cancel</button><button class="btn btn-primary" data-action="download-calendar" ${blocks.length+breaks.length?'':'disabled'}>${icon('download')}Download .ics</button>`);}
function calendarHelp(provider){const google=provider==='google';openModal(`Export from ${google?'Google':'Apple'} Calendar`,`<p class="modal-description">Bring your existing commitments into NextStep with a calendar file.</p><ol class="instructions-list">${google?'<li>Open Google Calendar on a computer and go to Settings.</li><li>Under Import & export, choose Export. Unzip the download.</li><li>Return here and import the .ics file for the calendar you want to include.</li>':'<li>Open Calendar on your Mac and select the calendar you want to export.</li><li>Choose File, Export, then Export to save an .ics file.</li><li>Return here and import that file. Export individual calendars rather than a Calendar Archive.</li>'}</ol><p class="small muted" style="margin-top:20px">Only exported events are imported. Refresh your file when commitments change. Events marked as available will not block study time.</p><div class="link-list"><a href="${google?'https://support.google.com/calendar/answer/37111':'https://support.apple.com/guide/calendar/import-or-export-calendars-icl1023/mac'}" target="_blank" rel="noopener noreferrer">Open ${google?'Google':'Apple'}’s export instructions</a></div>`,`<button class="btn btn-primary" data-action="close-modal">Done</button>`);}
function download(name,content,type='text/plain'){const url=URL.createObjectURL(new Blob([content],{type}));const a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}
function collectRules(){
 const form=document.getElementById('rules-form');if(!form)return structuredClone(ui.rulesDraft||state.prefs);collectRoutineFields();const data=new FormData(form),p=structuredClone(ui.rulesDraft||state.prefs);p.dailyMaxByDay={};for(let d=0;d<7;d++){const value=data.get(`day-${d}-cap`);if(value!==null&&value!=='')p.dailyMaxByDay[d]=Math.round(Number(value)*60);}
 for(const key of ['sessionMinutes','breakMinutes','dailyMaxMinutes','finishEarlyHours','horizonDays'])p[key]=Number(data.get(key));
 p.timezone=String(data.get('timezone'));p.planStart=String(data.get('planStart'));p.autoPlan=data.has('autoPlan');
 for(let d=0;d<7;d++){p.availability[d]=[];if(!data.has(`day-${d}-enabled`))continue;for(let j=0;j<3;j++){const start=data.get(`day-${d}-start-${j}`),end=data.get(`day-${d}-end-${j}`);if(start&&end)p.availability[d].push({start:String(start),end:String(end)});}if(!p.availability[d].length)p.availability[d]=[{start:'19:00',end:'22:00'}];}
 return p;
}
function checkBlock(block,excludeId){
 const start=Date.parse(block.start),end=Date.parse(block.end),t=taskById(block.taskId);
 if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start)throw new Error('Choose an end time after the start time.');
 if(!block.manual&&block.status!=='done'&&start<Date.now())throw new Error('Choose a study block that starts in the future.');
 if(t?.availableAt&&start<Date.parse(t.availableAt))throw new Error('This assignment is not available at that time.');
 if(t?.dueAt&&end>Date.parse(t.dueAt))throw new Error('This block would finish after the assignment deadline.');
 if([...state.events,...expandRoutines(state.routines||[],{startDate:localDateKey(block.start,state.prefs.timezone),days:2,timezone:state.prefs.timezone})].some(e=>!e.transparent&&intervalsOverlap(block.start,block.end,e.start,e.end)))throw new Error('That time overlaps a calendar commitment. Choose another window.');
 if(state.blocks.some(b=>b.id!==excludeId&&intervalsOverlap(block.start,block.end,b.start,b.end)))throw new Error('That time overlaps another study block. Choose another window.');
}
function sampleOutline(){
 const monday=state.prefs.planStart;const us=offset=>{const d=addDays(monday,offset);return `${d.slice(5,7)}/${d.slice(8,10)}/${d.slice(0,4)}`;};
 return `Module 12: Building resilience\nResilience reading and notes | Due: ${us(3)} | Estimated time: 1 hour\nDiscussion questions | Due: ${us(4)} | Estimated time: 30 minutes\n\nModule 13: Next Step Project\nCreate the project resource | Due: ${us(6)} | Estimated time: 3 hours\nFinal review and revisions | Due: ${us(6)} | Estimated time: 1 hour`;
}
async function parseSyllabusInput(extraWarnings=[]){
 ui.gradeReview=null;
 ui.importText=document.getElementById('syllabus-text')?.value??ui.importText;
 ui.importCourse=document.getElementById('import-course')?.value.trim()??ui.importCourse;
 ui.importYear=Number(document.getElementById('import-year')?.value||ui.importYear);
 if(!ui.importText.trim())throw new Error('Choose a file or paste your assignment details first.');
 if(ui.importYear<2000||ui.importYear>2100)throw new Error('Choose a year between 2000 and 2100.');
 const result=parseSyllabus(ui.importText,{year:ui.importYear,timezone:state.prefs.timezone});
 ui.review={...result,warnings:[...extraWarnings,...result.warnings],assignments:result.assignments.map(a=>({...a,_date:a.dueAt?localDateKey(a.dueAt,state.prefs.timezone):'',_time:a.dueAt?timeInput(a.dueAt):'23:59',_availableDate:a.availableAt?localDateKey(a.availableAt,state.prefs.timezone):'',_availableTime:a.availableAt?timeInput(a.availableAt):'00:00'}))};
 ui.processing=false;render();document.querySelector('.review-wrap')?.scrollIntoView({behavior:'smooth',block:'start'});
}
async function handleCourseFile(file){if(!file)return;if(/\.(ics|ical)$/i.test(file.name)){await handleCanvasFile(file);return;}ui.importCourse=document.getElementById('import-course')?.value.trim()||ui.importCourse;ui.processing=true;ui.review=null;render();try{const result=await readCourseFile(file);ui.importText=result.text;if(!ui.importCourse)ui.importCourse=file.name.replace(/\.[^.]+$/,'').replaceAll('_',' ');render();await parseSyllabusInput(result.warnings);}catch(error){ui.processing=false;render();throw error;}}
async function handleCalendarFile(file){
 if(!file)return;if(file.size>12*1024*1024)throw new Error('Choose a calendar file smaller than 12 MB.');
 const text=await file.text();if(!text.includes('BEGIN:VCALENDAR'))throw new Error('Choose an .ics calendar file. Unzip Google Calendar exports before importing.');
 const canvas=parseCanvasCalendar(text,{timezone:state.prefs.timezone});if(canvas.recognized){showCanvasReview(canvas);return;}
 const provider=ui.calendarProvider||'ics',sourceId=uid('calendar');
 const begin=localDateKey(Date.now(),state.prefs.timezone),rangeStart=zonedDateTime(begin,'00:00',state.prefs.timezone),rangeEnd=zonedDateTime(addDays(begin,90),'00:00',state.prefs.timezone);
 const parsed=parseCalendar(text,{sourceId,rangeStart,rangeEnd,timezone:state.prefs.timezone});
 const calendarName=(text.match(/^X-WR-CALNAME(?:;[^:]*)?:(.*)$/mi)?.[1]||file.name.replace(/\.[^.]+$/,'')).trim();
 ui.calendarDraft={text,provider,sourceId,fileName:file.name,name:calendarName,rangeStart,rangeEnd,...parsed};
 const existing=state.sources.filter(s=>s.provider!=='demo'&&s.id!=='manual');const match=existing.find(s=>s.provider===provider&&s.fileName===file.name);
 openModal('Review your calendar import',`<p class="modal-description">${parsed.events.length} occurrences found from ${dateFmt(rangeStart)} through ${dateFmt(rangeEnd)}. Recurring events are expanded within this 90-day window.</p>${parsed.warnings.length?`<div class="alert info">${icon('info')}<div>${parsed.warnings.map(w=>`<p>${h(w)}</p>`).join('')}</div></div>`:''}<form id="calendar-import-form"><div class="field"><label for="calendar-name">Calendar name</label><input id="calendar-name" name="name" required value="${h(calendarName)}"></div><div class="field"><label for="calendar-target">Where should these events go?</label><select id="calendar-target" name="target"><option value="">Add as a new calendar</option>${existing.map(s=>`<option value="${h(s.id)}" ${s.id===match?.id?'selected':''}>Replace ${h(s.name)}</option>`).join('')}</select><p class="field-help">Replacing a source removes its previously imported occurrences here and uses this file instead. Other calendars and your original provider are unchanged.</p></div><label class="check-row"><input name="personal" type="checkbox">Show these as personal time</label>${state.demo?'<label class="check-row"><input name="replaceDemo" type="checkbox" checked>Replace the sample workspace with this calendar</label>':''}</form><div class="small-divider"></div><p class="small muted">${parsed.events.filter(e=>!e.transparent).length} busy occurrences will be kept clear. ${parsed.events.filter(e=>e.transparent).length} available occurrences will not block study time.</p><div style="max-height:180px;overflow:auto;margin-top:12px">${parsed.events.slice(0,8).map(e=>`<div class="plan-block"><span class="plan-time">${dateFmt(e.start)}<br>${e.allDay?'All day':timeFmt(e.start)}</span><span class="plan-task">${h(e.title)}</span></div>`).join('')||'<p class="small muted">No events were found in the next 90 days. Check the file and date range before replacing a source.</p>'}</div>`,`<button class="btn" data-action="close-modal">Cancel</button><button class="btn btn-primary" data-action="confirm-calendar">${icon('calendar-plus')}Import calendar</button>`);
}
function showCanvasReview(result){
 ui.gradeReview=null;
 const today=localDateKey(Date.now(),state.prefs.timezone);
 ui.review={...result,kind:'canvas',showPast:false,replaceDemo:state.demo,assignments:result.assignments.map(a=>{
   const existing=a.sourceKey?state.tasks.find(t=>t.sourceKey===a.sourceKey):null;
   const date=a.dueAt?localDateKey(a.dueAt,state.prefs.timezone):a.dueDate||'';
   const previousDate=existing?.dueAt?localDateKey(existing.dueAt,state.prefs.timezone):existing?.dueDate;
   const time=a.dueAt?timeInput(a.dueAt):existing?.dueAt&&date===previousDate?timeInput(existing.dueAt):'';
   const issues=[...(a.issues||[])];if(existing?.estimateMinutes!=null&&a.estimateMinutes!=null&&existing.estimateMinutes!==a.estimateMinutes)issues.push(`Canvas lists ${a.estimateMinutes} minutes. Your saved ${existing.estimateMinutes}-minute estimate is kept below for review.`);
   return {...a,issues,estimateMinutes:existing?.estimateMinutes??a.estimateMinutes??null,_selected:(!date||date>=today)&&!existing?.completed,_date:date,_time:time,_availableDate:existing?.availableAt?localDateKey(existing.availableAt,state.prefs.timezone):'',_availableTime:existing?.availableAt?timeInput(existing.availableAt):'00:00'};
 })};
 ui.processing=false;ui.calendarDraft=null;go('imports');render();document.querySelector('.canvas-review-panel')?.scrollIntoView({behavior:'smooth',block:'start'});
}
async function handleCanvasFile(file){
 if(!file)return;if(file.size>12*1024*1024)throw new Error('Choose a Canvas calendar file smaller than 12 MB.');
 const result=parseCanvasCalendar(await file.text(),{timezone:state.prefs.timezone});
 if(!result.recognized)throw new Error('This does not look like a Canvas assignment calendar. Import work and personal calendars under Calendar commitments.');
 showCanvasReview(result);
}
function openGradeImport(){
 openModal('Bring in submission history',`<p class="modal-description">Copy the Grades page from Canvas, including the course name and the Name, Due, Submitted, Status, and Score columns. You can paste several courses together.</p><div class="field"><label for="grade-year">Course year</label><input id="grade-year" type="number" min="2000" max="2100" value="${ui.importYear}"></div><div class="field"><label for="grade-text">Canvas Grades text</label><textarea id="grade-text" rows="12" placeholder="Paste your Canvas grade table here">${h(ui.gradeText)}</textarea></div><p class="field-help">Dates use ${h(state.prefs.timezone.replaceAll('_',' '))}. A submitted timestamp records completion. Graded attendance stays separate and receives no invented submission time. Blank scores stay unconfirmed.</p>`,`<button class="btn" data-action="close-modal">Cancel</button><button class="btn btn-primary" data-action="parse-grades">${icon('list-checks')}Review records</button>`,true);
}
function showGradeReview(result){
 const assignments=result.assignments.map(row=>({...row,_match:findGradeMatch(row,state)})).map(row=>({...row,_selected:row._match.status!=='ambiguous'}));
 ui.review=null;ui.gradeFilter='all';ui.gradeReview={...result,assignments,replaceDemo:state.demo,applyPlanning:!!result.planning};
 closeModal();go('imports');render();document.querySelector('.grade-review-panel')?.scrollIntoView({behavior:'smooth',block:'start'});
}
async function handleGradeFile(file){
 if(!file)return;if(file.size>12*1024*1024)throw new Error('Choose a grade status file smaller than 12 MB.');
 const text=await file.text();
 if(/\.json$/i.test(file.name)){
   const raw=JSON.parse(text),imported=validateGradeImport(raw);if(raw.planning)imported.planning=validatePlanningSetup(raw.planning);
   const warnings=[`Prepared for ${imported.year}, using ${imported.timezone}. Dates are shown in your workspace timezone.`];
   showGradeReview({...imported,warnings});
 }else{ui.gradeText=text;showGradeReview(parseCanvasGrades(text,{year:ui.importYear,timezone:state.prefs.timezone}));}
}
function renderGradeReview(){
 const review=ui.gradeReview,all=review.assignments,selected=all.filter(r=>r._selected);
 const rows=all.map((r,i)=>({r,i})).filter(({r})=>ui.gradeFilter==='all'||ui.gradeFilter==='open'&&!r.completed||ui.gradeFilter==='submitted'&&!!r.submittedAt||ui.gradeFilter==='graded'&&r.completed&&!r.submittedAt);
 const summary=[['Records found',all.length],['Submitted',all.filter(r=>r.submittedAt).length],['Graded / complete without a timestamp',all.filter(r=>r.completed&&!r.submittedAt).length],['No completion confirmed',all.filter(r=>!r.completed).length]];
 return `<section class="panel grade-review-panel"><div class="panel-content"><div class="panel-heading" style="padding:0 0 16px"><div><h2>Review your submission records</h2><p class="field-help">${selected.length} selected · Match existing coursework or add missing history.</p></div><span class="pill pill-purple">Not applied yet</span></div><div class="grade-summary">${summary.map(([label,n])=>`<div><strong>${n}</strong><span>${label}</span></div>`).join('')}</div>
 ${(review.warnings||[]).length?`<div class="alert info">${icon('info')}<div>${review.warnings.map(w=>`<p>${h(w)}</p>`).join('')}</div></div>`:''}<p class="small muted">Confirmed submissions and graded work are marked complete and removed from future study blocks. Existing estimates, completed study history, and other calendar commitments are preserved. Blank records do not reopen work you already marked complete.</p>
 ${review.planning?`<details class="planning-included"><summary>Weekly routine and study targets included</summary>${planningSummary(review.planning)}</details><label class="check-row"><input type="checkbox" id="grade-apply-planning" ${review.applyPlanning?'checked':''}>Apply the included weekly routine and study targets</label>`:''}<div class="grade-review-controls"><label>Show records<select id="grade-review-filter"><option value="all" ${ui.gradeFilter==='all'?'selected':''}>All records</option><option value="open" ${ui.gradeFilter==='open'?'selected':''}>No completion confirmed</option><option value="submitted" ${ui.gradeFilter==='submitted'?'selected':''}>Has submission timestamp</option><option value="graded" ${ui.gradeFilter==='graded'?'selected':''}>Graded without timestamp</option></select></label><div class="provider-actions"><button class="text-link" data-action="select-grade-records">Select all eligible</button><button class="text-link" data-action="clear-grade-records">Clear selection</button></div></div>
 <div class="table-scroll grade-review-scroll"><table class="data-table grade-table"><thead><tr><th>Include</th><th>Assignment</th><th>Due</th><th>Submitted</th><th>Record</th><th>Result shown</th><th>Import action</th></tr></thead><tbody>${rows.map(({r,i})=>`<tr><td><input type="checkbox" aria-label="Include grade record for ${h(r.title)}" data-grade-index="${i}" ${r._selected?'checked':''} ${r._match.status==='ambiguous'?'disabled':''}></td><td><strong>${h(r.title)}</strong><p class="table-subtitle">${h(r.course)}${r.category?` · ${h(r.category)}`:''}</p>${r.issues?.length?`<p class="review-note">${r.issues.map(h).join(' ')}</p>`:''}</td><td>${r.dueAt?`${dateFmt(r.dueAt)}<p class="table-subtitle">${timeFmt(r.dueAt)}</p>`:r.dueDate?prettyDate(r.dueDate):'Not recorded'}</td><td>${r.submittedAt?`${dateFmt(r.submittedAt)}<p class="table-subtitle">${timeFmt(r.submittedAt)}</p>`:'No timestamp'}</td><td><span class="pill ${r.completed?'pill-green':r.submissionStatus==='missing'?'pill-orange':''}">${recordStatus(r)}</span></td><td>${h(r.scoreText||'Not recorded')}</td><td>${r._match.status==='matched'?'<span class="pill pill-purple">Update existing</span>':r._match.status==='ambiguous'?'<span class="pill pill-orange">Multiple matches</span><p class="field-help">Rename duplicate tasks before importing this row.</p>':'Add record'}</td></tr>`).join('')||'<tr><td colspan="7" class="empty-table">No records match this view.</td></tr>'}</tbody></table></div>${state.demo?`<label class="check-row"><input id="grade-replace-demo" type="checkbox" ${review.replaceDemo?'checked':''}>Replace the sample workspace with these records</label>`:''}<div class="form-actions"><button class="btn btn-quiet" data-action="cancel-grade-review">Cancel review</button><button class="btn btn-primary" data-action="confirm-grade-import" ${!selected.length?'disabled':''}>${icon('check')}Apply ${selected.length} records</button></div></div></section>`;
}
function canvasHelp(){openModal('Use your Canvas calendar feed',`<p class="modal-description">Canvas calendar files can bring assignment names, course labels, and due dates into your coursework.</p><ol class="instructions-list"><li>Open the calendar feed link provided by Canvas to download its .ics file. You can also find Calendar Feed in the Canvas calendar.</li><li>Choose Import Canvas .ics here and select the downloaded file.</li><li>Review the selected assignments. Check exact due times in Canvas and add the study estimates from your modules.</li><li>Import a newer file when assignments change. Previously imported assignments are matched by their Canvas identity.</li></ol><div class="alert info" style="margin-top:20px">${icon('info')}<p>This version imports a file snapshot. It does not subscribe to the feed or check Canvas in the background. Canvas feeds may omit study estimates, exact due times, and completion status.</p></div>`,`<button class="btn btn-primary" data-action="close-modal">Got it</button>`);}
function calendarSourceName(provider){return provider==='google'?'Google Calendar':provider==='apple'?'Apple Calendar':'Calendar';}
function removeDemoIfSelected(selected){if(state.demo&&selected){const prefs=structuredClone(state.prefs);prefs.autoPlan=false;state=createEmptyState(prefs);}}

async function perform(action,el){
 const id=el?.dataset?.id;
 switch(action){
 case 'nav':go(el.dataset.view);break;
 case 'guide':openGuide();break;
 case 'research':openResearch();break;
 case 'close-modal':closeModal();break;
 case 'prev-week':if(ui.view==='history')ui.historyWeek=addDays(historyWeek(),-7);else{state.weekStart=addDays(state.weekStart,-7);save();}render();break;
 case 'next-week':if(ui.view==='history')ui.historyWeek=addDays(historyWeek(),7);else{state.weekStart=addDays(state.weekStart,7);save();}render();break;
 case 'today':if(ui.view==='history')ui.historyWeek=startOfWeek(historyRange().endDate);else{state.weekStart=startOfWeek(localDateKey(Date.now(),state.prefs.timezone));save();}render();break;
 case 'full-day':ui.fullDay=!ui.fullDay;render();break;
 case 'filter':ui.filter=el.dataset.filter;render();break;
 case 'add-task':openTask();break;
 case 'edit-task':openTask(id);break;
 case 'add-course':openCourse();break;
 case 'save-course':{
   const form=document.getElementById('course-form');if(!form.reportValidity())return;const data=new FormData(form),name=String(data.get('name')).trim();if(!name)throw new Error('Enter a course name.');
   const existing=state.courses.find(c=>c.name.toLowerCase()===name.toLowerCase());if(!existing)state.courses.push({id:uid('course'),name,...PALETTE[state.courses.length%PALETTE.length]});
   const thenTask=data.get('thenTask')==='yes';closeModal();changed(existing?'That course is already in your workspace.':'Course added.',{plan:false});if(thenTask)openTask();break;
 }
 case 'save-task':{
   const form=document.getElementById('task-form');if(!form.reportValidity())return;const data=new FormData(form),title=String(data.get('title')).trim();if(!title)throw new Error('Give this assignment a title.');
   const taskId=String(data.get('id')||''),old=taskById(taskId),minutes=data.get('estimateMinutes')===''?null:Number(data.get('estimateMinutes'));
   const dueDate=String(data.get('dueDate')||'');if(dueDate)zonedDateTime(dueDate,'00:00',state.prefs.timezone);
   const due=dueDate&&data.get('dueTime')?zonedDateTime(dueDate,String(data.get('dueTime')),state.prefs.timezone):null;
   const available=data.get('availableDate')?zonedDateTime(String(data.get('availableDate')),String(data.get('availableTime')||'00:00'),state.prefs.timezone):null;
   if(available&&due&&available>=due)throw new Error('The available date must be before the deadline.');
   const t={...old,id:taskId||uid('task'),dueDate:dueDate||null,title,courseId:String(data.get('courseId')),module:String(data.get('module')).trim(),estimateMinutes:minutes,dueAt:due,availableAt:available,completed:old?.completed||false};
   if(old)state.tasks=state.tasks.map(x=>x.id===taskId?t:x);else state.tasks.push(t);
   closeModal();changed(state.prefs.autoPlan?'Assignment saved. Your study plan is up to date.':'Assignment saved. Build your week when you are ready.');break;
 }
 case 'complete-task':{
   const t=taskById(id);if(!t)return;const wasComplete=!!t.completed;t.completed=!wasComplete;
   if(t.completed)state.blocks=state.blocks.filter(b=>b.taskId!==id||b.status==='done');
   changed(wasComplete?'Assignment reopened. Increase its estimate if more study time is needed.':'Assignment complete. A little more breathing room.');break;
 }
 case 'delete-task':confirmModal('Remove this assignment?',`Remove <strong>${h(taskById(id)?.title)}</strong> and its study blocks from this workspace?`,'confirm-delete-task',id,'Remove assignment');break;
 case 'confirm-delete-task':state.tasks=state.tasks.filter(t=>t.id!==id);state.blocks=state.blocks.filter(b=>b.taskId!==id);closeModal();changed('Assignment removed.');break;
 case 'build-plan':openPlan();break;
 case 'apply-plan':{
   if(!ui.planDraft)return;state.blocks=ui.planDraft.blocks;state.planInfo={unscheduled:ui.planDraft.unscheduled,warnings:ui.planDraft.warnings,weeklyUnscheduled:ui.planDraft.weeklyUnscheduled||[]};state.prefs.autoPlan=!!document.getElementById('plan-auto')?.checked;
   const planned=state.blocks.filter(b=>b.status==='planned').sort((a,b)=>Date.parse(a.start)-Date.parse(b.start));if(planned.length)state.weekStart=startOfWeek(localDateKey(planned[0].start,state.prefs.timezone));
   closeModal();changed('Study blocks added to your planner.',{plan:false});go('week');break;
 }
 case 'history-select-week':ui.historyWeek=el.dataset.week;render();break;
 case 'history-show-model':ui.showReconstructed=!ui.showReconstructed;render();break;
 case 'history-update-range':{const start=document.getElementById('history-start').value,end=document.getElementById('history-end').value,today=localDateKey(Date.now(),state.prefs.timezone);if(!start||!end||start>end||end>today)throw new Error('Choose a valid date range ending today or earlier.');if((Date.parse(end)-Date.parse(start))/86400000>365)throw new Error('Review no more than one year at a time.');ui.historyStart=start;ui.historyEnd=end;ui.historyWeek=startOfWeek(end);ui.historyCache=null;render();break;}
 case 'history-block':openHistoryBlock(id);break;
 case 'view-break':openBreak(id);break;
 case 'history-day-submissions':openHistorySubmissions(el.dataset.day);break;
 case 'view-completed':ui.filter='done';ui.search='';go('coursework');break;
 case 'open-review-records':ui.filter='open';go('coursework');break;
 case 'refresh-reference':await syncReference();readView();render();break;
 case 'edit-block':openBlock(id);break;
 case 'save-block':{
   const form=document.getElementById('block-form');if(!form.reportValidity())return;const data=new FormData(form),block=state.blocks.find(b=>b.id===data.get('id'));if(!block)return;
   const date=String(data.get('date')),start=zonedDateTime(date,String(data.get('start')),state.prefs.timezone),end=zonedDateTime(date,String(data.get('end')),state.prefs.timezone);
   const next={...block,start,end,pinned:data.has('pinned'),...(block.kind==='course-study'?{weekStart:startOfWeek(date)}:{})};checkBlock(next,block.id);Object.assign(block,next);closeModal();changed('Study block updated.');break;
 }
 case 'block-done':{
   const b=state.blocks.find(x=>x.id===id);if(!b)return;const wasDone=b.status==='done';b.status=wasDone?'planned':'done';b.pinned=!!b.manual;
   const t=taskById(b.taskId);if(t&&wasDone)t.completed=false;
   closeModal();changed(wasDone?'Session marked unfinished.':'Session complete. Your remaining work has been updated.');break;
 }
 case 'remove-block':deleteCalendarItem(id);break;
 case 'view-event':openEvent(id);break;
 case 'remove-event':deleteCalendarItem(id);break;
 case 'add-commitment':openCalendarItem();break;
 case 'add-calendar-item':openCalendarItem(null,el.dataset.day);break;
 case 'edit-study-record':openStudyRecord(el.dataset.id);break;
 case 'save-study-record':saveStudyRecord();break;
 case 'edit-calendar-item':openCalendarItem(id);break;
 case 'save-calendar-item':saveCalendarItem();break;
 case 'delete-calendar-item':deleteCalendarItem(id);break;
 case 'undo-calendar-delete':undoCalendarDelete();break;
 case 'save-commitment':{
   const form=document.getElementById('commitment-form');if(!form.reportValidity())return;const data=new FormData(form),date=String(data.get('date')),start=String(data.get('start')),end=String(data.get('end')),title=String(data.get('title')).trim();
   if(!title)throw new Error('Give this commitment a name.');if(end<=start)throw new Error('Choose an end time after the start time.');
   const repeat=data.get('repeat'),personal=data.has('personal'),sourceId=personal?'manual-personal':'manual-work';
   if(!state.sources.some(s=>s.id===sourceId))state.sources.push({id:sourceId,name:personal?'Personal commitments':'Manual commitments',provider:'manual',kind:personal?'personal':'work',importedAt:new Date().toISOString(),fileName:''});
   const dates=repeat==='weekdays'?Array.from({length:28},(_,i)=>addDays(date,i)).filter(d=>![0,6].includes(dow(d))):repeat==='weekly'?Array.from({length:4},(_,i)=>addDays(date,i*7)):[date];
   dates.forEach(d=>{const eventId=uid('event');state.events.push({id:eventId,uid:eventId,sourceId,title,start:zonedDateTime(d,start,state.prefs.timezone),end:zonedDateTime(d,end,state.prefs.timezone),allDay:false,transparent:false});});
   closeModal();changed(`${dates.length===1?'Commitment':`${dates.length} commitments`} added.`);break;
 }
 case 'open-grade-import':openGradeImport();break;
 case 'browse-grades':document.getElementById('grade-file')?.click();break;
 case 'parse-grades':{
   ui.gradeText=document.getElementById('grade-text')?.value||'';ui.importYear=Number(document.getElementById('grade-year')?.value||ui.importYear);
   if(!ui.gradeText.trim())throw new Error('Paste the Canvas Grades table first.');
   showGradeReview(parseCanvasGrades(ui.gradeText,{year:ui.importYear,timezone:state.prefs.timezone}));break;
 }
 case 'select-grade-records':for(const r of ui.gradeReview?.assignments||[])r._selected=r._match.status!=='ambiguous';render();break;
 case 'clear-grade-records':for(const r of ui.gradeReview?.assignments||[])r._selected=false;render();break;
 case 'cancel-grade-review':ui.gradeReview=null;render();break;
 case 'confirm-grade-import':{
   if(!ui.gradeReview)return;const rows=ui.gradeReview.assignments.filter(r=>r._selected);
   if(!rows.length)throw new Error('Select at least one record to import.');
   const replace=state.demo&&ui.gradeReview.replaceDemo;
   const base=replace?createEmptyState({...state.prefs,autoPlan:false,planStart:localDateKey(Date.now(),state.prefs.timezone)}):state;
   const result=applyGradeRecords(base,rows,{idFactory:uid});
   state=result.state;let importWarnings=[...(result.warnings||[])];if(ui.gradeReview.planning&&ui.gradeReview.applyPlanning){const applied=applyPlanningSetup(state,ui.gradeReview.planning);state=applied.state;importWarnings.push(...applied.warnings);}ui.gradeReview=null;ui.gradeText='';ui.filter='open';
   changed(`${result.added} records added, ${result.updated} updated. Submission history is saved.`);go('coursework');if(importWarnings.length)showImportWarnings(importWarnings);break;
 }
 case 'browse-canvas':document.getElementById('canvas-file')?.click();break;
 case 'canvas-help':canvasHelp();break;
 case 'select-visible-canvas':{const today=localDateKey(Date.now(),state.prefs.timezone);for(const row of ui.review?.assignments||[])if(ui.review.showPast||!row._date||row._date>=today)row._selected=true;render();break;}
 case 'clear-canvas-selection':for(const row of ui.review?.assignments||[])row._selected=false;render();break;
 case 'browse-syllabus':document.getElementById('syllabus-file')?.click();break;
 case 'sample-syllabus':ui.importText=sampleOutline();ui.importCourse=ui.importCourse||'College Success';ui.review=null;render();break;
 case 'parse-syllabus':await parseSyllabusInput();break;
 case 'remove-review-row':ui.review.assignments.splice(Number(el.dataset.index),1);render();break;
 case 'cancel-review':ui.review=null;render();break;
 case 'confirm-syllabus':{
   if(!ui.review?.assignments.length)return;ui.importCourse=document.getElementById('import-course')?.value.trim()||ui.importCourse;
   const replaceDemo=state.demo&&!!document.getElementById('replace-demo')?.checked;
   const existingTasks=replaceDemo?[]:state.tasks,existingCourses=replaceDemo?[]:state.courses,usedMatches=new Set();
   const isCanvas=ui.review.kind==='canvas';
   const prepared=ui.review.assignments.filter(row=>!isCanvas||row._selected).map(row=>{
     const name=(row.course||ui.importCourse||'').trim();if(!name)throw new Error('Add a default course name above the upload area.');
     const title=row.title?.trim();if(!title)throw new Error('Every assignment needs a title.');
     const estimate=row.estimateMinutes==null?null:Number(row.estimateMinutes);
     if(estimate!=null&&(!Number.isFinite(estimate)||estimate<1||estimate>60000))throw new Error('Check the estimated minutes. Use a positive number or leave it blank.');
     if(row._date)zonedDateTime(row._date,'00:00',state.prefs.timezone);
     const dueAt=row._date&&(!isCanvas||row._time)?zonedDateTime(row._date,row._time||'23:59',state.prefs.timezone):null;
     const availableAt=row._availableDate?zonedDateTime(row._availableDate,row._availableTime||'00:00',state.prefs.timezone):null;
     if(availableAt&&dueAt&&Date.parse(availableAt)>=Date.parse(dueAt))throw new Error(`The available time for "${title}" must be before its deadline.`);
     const course=existingCourses.find(c=>c.name.toLowerCase()===name.toLowerCase());
     const candidates=row.sourceKey?existingTasks.filter(t=>t.sourceKey===row.sourceKey):course?existingTasks.filter(t=>t.courseId===course.id&&t.title.toLowerCase()===title.toLowerCase()&&(t.module||'')===(row.module||'')):[];
     let existing=candidates.length===1?candidates[0]:null;
     if(candidates.length>1){const exact=candidates.filter(t=>t.dueAt===dueAt);if(exact.length===1)existing=exact[0];else throw new Error(`Several assignments match "${title}". Give this row a distinct module or title before importing.`);}
     if(existing&&usedMatches.has(existing.id))throw new Error(`More than one row matches "${title}". Use distinct module labels for repeated assignments.`);
     if(existing)usedMatches.add(existing.id);
     return {name,title,module:row.module||'',estimateMinutes:estimate,dueAt,dueDate:row._date||null,availableAt,sourceKey:row.sourceKey||existing?.sourceKey,sourceUrl:row.sourceUrl||existing?.sourceUrl,sourceCourseCode:row.sourceCourseCode||existing?.sourceCourseCode,existingId:existing?.id};
   });
   if(!prepared.length)throw new Error('Select at least one assignment to import.');
   if(existingTasks.length+prepared.filter(row=>!row.existingId).length>5000)throw new Error('This workspace supports up to 5,000 assignments. Select fewer rows before importing.');
   removeDemoIfSelected(replaceDemo);let added=0,updated=0;
   for(const row of prepared){let course=state.courses.find(c=>c.name.toLowerCase()===row.name.toLowerCase());if(!course){course={id:uid('course'),name:row.name,...PALETTE[state.courses.length%PALETTE.length]};state.courses.push(course);}
     const existing=taskById(row.existingId);
     const task={...existing,...sanitizeTaskMetadata(row),id:existing?.id||uid('task'),title:row.title,courseId:course.id,module:row.module,estimateMinutes:row.estimateMinutes,dueAt:row.dueAt,dueDate:row.dueDate,availableAt:row.availableAt,completed:existing?.completed||false};
     if(existing){Object.assign(existing,task);updated++;}else{state.tasks.push(task);added++;}
   }
   ui.review=null;ui.importText='';changed(`${added} assignment${added!==1?'s':''} added${updated?`, ${updated} updated`:''}. ${state.prefs.autoPlan?'Your plan is up to date.':'Build your week when ready.'}`);go('coursework');break;
 }
 case 'browse-calendar':ui.calendarProvider=el.dataset.provider;document.getElementById('calendar-file')?.click();break;
 case 'calendar-help':calendarHelp(el.dataset.provider);break;
 case 'confirm-calendar':{
   const form=document.getElementById('calendar-import-form');if(!form.reportValidity()||!ui.calendarDraft)return;const data=new FormData(form),d=ui.calendarDraft,target=String(data.get('target')||d.sourceId),name=String(data.get('name')).trim();if(!name)throw new Error('Give this calendar a name.');
   const parsed=parseCalendar(d.text,{sourceId:target,rangeStart:d.rangeStart,rangeEnd:d.rangeEnd,timezone:state.prefs.timezone});removeDemoIfSelected(data.has('replaceDemo'));
   state.events=state.events.filter(e=>e.sourceId!==target).concat(parsed.events);state.sources=state.sources.filter(s=>s.id!==target);state.sources.push({id:target,name,provider:d.provider,kind:data.has('personal')?'personal':'work',fileName:d.fileName,importedAt:new Date().toISOString(),rangeStart:d.rangeStart,rangeEnd:d.rangeEnd});
   ui.calendarDraft=null;closeModal();changed(`${parsed.events.length} calendar occurrences imported.`);break;
 }
 case 'delete-source':confirmModal('Remove this calendar source?',`Remove <strong>${h(state.sources.find(s=>s.id===id)?.name)}</strong> and its imported events from this planner?`,'confirm-delete-source',id,'Remove source');break;
 case 'confirm-delete-source':state.events=state.events.filter(e=>e.sourceId!==id);state.sources=state.sources.filter(s=>s.id!==id);closeModal();changed('Calendar source removed.');break;
 case 'export-calendar':openExport();break;
 case 'download-calendar':{
   const {blocks,breaks}=calendarExportItems();download('nextstep-study-plan.ics',exportCalendar([...blocks,...breaks],state.tasks,{timezone:state.prefs.timezone}),'text/calendar;charset=utf-8');closeModal();toast('Study blocks and breaks downloaded. Import the file into your chosen calendar.');break;
 }
 case 'export-backup':download('nextstep-workspace.json',JSON.stringify(state,null,2),'application/json');toast('Workspace backup downloaded.');break;
 case 'restore-backup':document.getElementById('backup-file')?.click();break;
 case 'confirm-restore':if(ui.restoreDraft){state=ui.restoreDraft;ui.restoreDraft=null;ui.historyStart=null;ui.historyEnd=null;ui.historyWeek=null;closeModal();changed('Workspace restored.',{plan:false});go(state.historyStart?'history':'week');}break;
 case 'sample-csv':download('nextstep-coursework-template.csv',`title,course,module,due,estimated_hours\nReading and notes,College Success,Module 12,${addDays(state.prefs.planStart,3)},1\nDiscussion questions,College Success,Module 12,${addDays(state.prefs.planStart,4)},0.5\nProject resource,College Success,Final Project,${addDays(state.prefs.planStart,6)},3\n`,'text/csv;charset=utf-8');break;
 case 'add-window':ui.rulesDraft=collectRules();ui.rulesDraft.availability[Number(el.dataset.day)].push({start:'12:00',end:'13:00'});render();break;
 case 'remove-window':ui.rulesDraft=collectRules();ui.rulesDraft.availability[Number(el.dataset.day)].splice(Number(el.dataset.index),1);render();break;
 case 'add-routine':ui.rulesDraft=collectRules();ui.routinesDraft.push({id:uid('routine'),title:'New commitment',kind:'other',days:[1],start:'12:00',end:'13:00',enabled:true});render();break;
 case 'remove-routine':ui.rulesDraft=collectRules();ui.routinesDraft=ui.routinesDraft.filter(r=>r.id!==id);render();break;
 case 'edit-routine-settings':closeModal();go('rules');break;
 case 'browse-planning':document.getElementById('planning-file')?.click();break;
 case 'confirm-planning':if(ui.planningDraft){const result=applyPlanningSetup(state,ui.planningDraft);state=result.state;ui.planningDraft=null;ui.rulesDraft=structuredClone(state.prefs);ui.routinesDraft=structuredClone(state.routines||[]);ui.courseGoalsDraft=Object.fromEntries(state.courses.map(c=>[c.id,c.weeklyTargetMinutes??null]));closeModal();changed('Weekly routine and study targets saved.');go('week');if(result.warnings.length)showImportWarnings(result.warnings);}break;
 case 'save-rules':{
   const form=document.getElementById('rules-form');if(!form.reportValidity())return;const p=collectRules();if(!p.planStart)throw new Error('Choose a planning start date.');
   for(let d=0;d<7;d++){for(const w of p.availability[d])if(w.end<=w.start)throw new Error(`${DAY_NAMES[d]} has an end time before its start. Use separate days for overnight windows.`);const windows=[...p.availability[d]].sort((a,b)=>a.start.localeCompare(b.start));for(let i=1;i<windows.length;i++)if(windows[i].start<windows[i-1].end)throw new Error(`${DAY_NAMES[d]} has overlapping study windows.`);}
   const setup=validatePlanningSetup({type:'nextstep-planning-setup',version:1,timezone:p.timezone,routines:ui.routinesDraft||[],availability:p.availability,dailyMaxByDay:p.dailyMaxByDay,weeklyTargets:state.courses.map(c=>({course:c.name,minutes:ui.courseGoalsDraft?.[c.id]??0}))});const applied=applyPlanningSetup({...state,prefs:p},setup);state=applied.state;ui.rulesDraft=structuredClone(state.prefs);ui.routinesDraft=structuredClone(state.routines||[]);changed(p.autoPlan?'Preferences saved. Your remaining plan has been updated.':'Preferences saved. Build your week to apply them.');break;
 }
 case 'start-workspace':confirmModal('Make this workspace yours.',`This starts an empty planner on this device. Download a backup first if you want to keep the current workspace. Your study preferences stay in place, and you can import your own coursework and commitments.`,'confirm-start','','Start my workspace');break;
 case 'confirm-start':{const p=structuredClone(state.prefs);p.autoPlan=false;state=createEmptyState(p);ui.historyStart=null;ui.historyEnd=null;ui.historyWeek=null;closeModal();changed('Your workspace is ready for your own courses.',{plan:false});go('imports');break;}
 case 'reset-demo':confirmModal('Load the sample week?',`This replaces the workspace on this device. Download a backup first if you want to keep your current assignments and calendar.`,'confirm-reset','','Load sample week');break;
 case 'confirm-reset':state=createDemoState();if(PROJECT_CALENDAR_ENABLED)state.projectCalendarOptOut=true;ui.historyStart=null;ui.historyEnd=null;ui.historyWeek=null;closeModal();changed('Sample week loaded.',{plan:false});go('week');break;
 case 'load-project-calendar':if(PROJECT_CALENDAR_ENABLED)confirmModal('Open the semester project calendar?',`This replaces this browser’s workspace with the project calendar from October 1 through today. Download a backup first if you want to keep your current assignments and calendar.`,'confirm-project-calendar','','Open project calendar');break;
 case 'confirm-project-calendar':if(PROJECT_CALENDAR_ENABLED){state=initializeProjectCalendar(state,{force:true,idFactory:uid}).state;ui.historyStart=null;ui.historyEnd=null;ui.historyWeek=null;closeModal();changed('Semester project calendar loaded.');go('history');}break;
 }
}

// All user actions pass through one error boundary so an invalid import never looks successful.
document.addEventListener('click',async event=>{
 if(event.target.classList?.contains('modal-backdrop')){closeModal();return;}
 const button=event.target.closest('[data-action]');if(!button||button.disabled)return;
 if(button.tagName==='BUTTON')event.preventDefault();
 try{await perform(button.dataset.action,button);}catch(error){console.error(error);toast(error.message||'Something went wrong. Please try again.',true);}
});
document.addEventListener('submit',event=>{event.preventDefault();const action={'task-form':'save-task','course-form':'save-course','block-form':'save-block','commitment-form':'save-commitment','calendar-import-form':'confirm-calendar','rules-form':'save-rules'}[event.target.id];if(action)perform(action).catch(error=>toast(error.message,true));});
document.addEventListener('input',event=>{
 const t=event.target;
 if(t.id==='task-search'){ui.search=t.value;document.getElementById('coursework-table').innerHTML=renderCourseTable();refreshIcons();}
 if(t.id==='syllabus-text')ui.importText=t.value;
 if(t.id==='import-course')ui.importCourse=t.value;
 if(t.id==='import-year')ui.importYear=Number(t.value);
 if(t.id==='grade-text')ui.gradeText=t.value;
 if(t.dataset.reviewIndex!=null&&ui.review){const row=ui.review.assignments[Number(t.dataset.reviewIndex)];if(!row)return;const field=t.dataset.reviewField;if(field==='_selected')row._selected=t.checked;else if(field==='estimateMinutes')row.estimateMinutes=t.value===''?null:Number(t.value);else if(field==='date')row._date=t.value;else if(field==='time')row._time=t.value;else if(field==='availableDate')row._availableDate=t.value;else if(field==='availableTime')row._availableTime=t.value;else row[field]=t.value;}
});
document.addEventListener('change',async event=>{
 const t=event.target;
 try{
  if(t.id==='syllabus-file'){await handleCourseFile(t.files[0]);}
  if(t.id==='calendar-file'){await handleCalendarFile(t.files[0]);t.value='';}
  if(t.id==='canvas-file'){await handleCanvasFile(t.files[0]);t.value='';}
  if(t.id==='planning-file'){const file=t.files?.[0];if(file){if(file.size>1024*1024)throw new Error('Choose a planning file smaller than 1 MB.');showPlanningReview(validatePlanningSetup(JSON.parse(await file.text())));}t.value='';}
  if(t.id==='grade-file'){await handleGradeFile(t.files[0]);t.value='';}
  if(t.id==='calendar-item-kind'){const study=t.value==='study';document.getElementById('calendar-item-course-field').classList.toggle('hidden',!study);document.getElementById('calendar-item-course').required=study;}
  if(t.id==='grade-review-filter'){ui.gradeFilter=t.value;render();}
  if(t.id==='grade-apply-planning'&&ui.gradeReview)ui.gradeReview.applyPlanning=t.checked;
  if(t.id==='grade-replace-demo'&&ui.gradeReview)ui.gradeReview.replaceDemo=t.checked;
  if(t.dataset.gradeIndex!=null&&ui.gradeReview){ui.gradeReview.assignments[Number(t.dataset.gradeIndex)]._selected=t.checked;render();}
  if(t.id==='show-past-canvas'&&ui.review){ui.review.showPast=t.checked;render();}
  if(t.id==='replace-demo'&&ui.review)ui.review.replaceDemo=t.checked;
  if(t.dataset.reviewField==='_selected'&&ui.review)render();
  if(t.id==='backup-file'&&t.files[0]){if(t.files[0].size>20*1024*1024)throw new Error('This backup is too large to restore.');const parsed=validateBackup(JSON.parse(await t.files[0].text()));ui.restoreDraft=parsed;confirmModal('Restore this workspace?',`Replace this device’s current workspace with <strong>${parsed.tasks.length} assignments</strong>, <strong>${parsed.events.length} calendar events</strong>, and <strong>${parsed.blocks.length} study blocks</strong> from the backup?`,'confirm-restore','','Restore workspace');t.value='';}
  if(t.dataset.dayToggle!=null){const checked=t.checked,d=Number(t.dataset.dayToggle);ui.rulesDraft=collectRules();ui.rulesDraft.availability[d]=checked?(ui.rulesDraft.availability[d].length?ui.rulesDraft.availability[d]:[{start:'19:00',end:'22:00'}]):[];render();}
 }catch(error){console.error(error);toast(error.message||'The file could not be imported.',true);}
});
document.addEventListener('keydown',event=>{
 const modal=document.querySelector('.modal');if(!modal)return;
 if(event.key==='Escape'){event.preventDefault();closeModal();}
 if(event.key==='Tab'){const items=[...modal.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href]')].filter(e=>e.offsetParent!==null);const first=items[0],last=items.at(-1);if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}}
});
document.addEventListener('dragstart',event=>{const block=event.target.closest('.calendar-event.study');if(block){event.dataTransfer.setData('text/nextstep-block',block.dataset.id);event.dataTransfer.effectAllowed='move';}});
document.addEventListener('dragover',event=>{const zone=event.target.closest('#syllabus-drop,.day-column');if(zone){event.preventDefault();zone.classList.add(zone.id==='syllabus-drop'?'dragover':'drop-active');}});
document.addEventListener('dragleave',event=>{const zone=event.target.closest('#syllabus-drop,.day-column');if(zone&&!zone.contains(event.relatedTarget))zone.classList.remove('dragover','drop-active');});
document.addEventListener('drop',async event=>{
 const zone=event.target.closest('#syllabus-drop,.day-column');if(!zone)return;event.preventDefault();zone.classList.remove('dragover','drop-active');
 try{
  if(zone.id==='syllabus-drop'&&event.dataTransfer.files.length){await handleCourseFile(event.dataTransfer.files[0]);return;}
  const id=event.dataTransfer.getData('text/nextstep-block'),b=state.blocks.find(x=>x.id===id);if(!b)return;
  const rect=zone.getBoundingClientRect(),span=Number(zone.dataset.span),startHour=Number(zone.dataset.startHour);const mins=Math.round(((event.clientY-rect.top)/rect.height*span*60+startHour*60)/15)*15;
  const time=`${String(Math.floor(Math.max(0,Math.min(1439,mins))/60)).padStart(2,'0')}:${String(Math.max(0,Math.min(1439,mins))%60).padStart(2,'0')}`;
  const start=zonedDateTime(zone.dataset.day,time,state.prefs.timezone),end=new Date(Date.parse(start)+minutesBetween(b.start,b.end)*60000).toISOString();const next={...b,start,end,pinned:true,...(b.kind==='course-study'?{weekStart:startOfWeek(zone.dataset.day)}:{})};checkBlock(next,id);Object.assign(b,next);changed('Study block moved and pinned.');
 }catch(error){toast(error.message,true);}
});
window.addEventListener('hashchange',()=>{readView();render();window.scrollTo({top:0,behavior:'instant'});});
window.addEventListener('storage',event=>{if(event.key==='nextstep.workspace.v1'){if(ui.planDraft){closeModal();ui.planDraft=null;}state=loadState();ui.historyCache=null;ui.calendarUndo=null;render();toast('Workspace updated from another tab. Build a fresh plan to use the latest changes.');}});
boot();
