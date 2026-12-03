import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultPrefs, createEmptyState, createDemoState, validateBackup, sanitizeTaskMetadata, persistState, loadState } from '../dist/lib/state.mjs';
import { buildPlan } from '../dist/lib/planner.mjs';
import { localDateKey, zonedDateTime, startOfWeek } from '../dist/lib/dates.mjs';

const TZ='America/Phoenix';
const at=(date,time)=>zonedDateTime(date,time,TZ);
function fixture(){
  const state=createEmptyState({...defaultPrefs(),planStart:'2026-12-01'});
  state.courses=[{id:'course',name:'Course',color:'#7460cd',bg:'#eeeafb'}];
  state.tasks=[{id:'task',title:'Essay',courseId:'course',module:'One',estimateMinutes:120,
    dueAt:at('2026-12-10','23:59'),availableAt:at('2026-12-01','18:00'),completed:false}];
  state.events=[{id:'event',uid:'event',sourceId:'work',title:'Work',start:at('2026-12-01','09:00'),
    end:at('2026-12-01','17:00'),allDay:false,transparent:false}];
  state.blocks=[{id:'block',taskId:'task',start:at('2026-12-01','19:00'),end:at('2026-12-01','20:00'),status:'planned',pinned:true}];
  state.sources=[{id:'work',name:'Work',provider:'ics',kind:'work',fileName:'work.ics',importedAt:'2026-11-30T12:00:00Z'}];
  state.planInfo={unscheduled:[{taskId:'task',minutes:60,reason:'More available time is needed.'}],warnings:['A retained block needs review.']};
  return state;
}

test('real workspaces start today while the sample uses a coherent Monday',()=>{
  const originalNow=Date.now;
  Date.now=()=>Date.parse('2026-12-01T18:00:00Z'); // Tuesday in Phoenix.
  try{
    const prefs=defaultPrefs();
    assert.equal(prefs.planStart,'2026-12-01');
    assert.equal(createEmptyState(prefs).weekStart,'2026-11-30');
    const demo=createDemoState();
    assert.equal(demo.prefs.planStart,'2026-12-07');
    assert.equal(demo.weekStart,startOfWeek(demo.prefs.planStart));
    assert.equal(demo.demo,true);
  }finally{Date.now=originalNow;}
});

test('restoring a valid backup keeps progress, pins, and plan diagnostics',()=>{
  const source=fixture();
  source.blocks[0].status='done';
  const before=structuredClone(source);
  const restored=validateBackup(source);
  assert.deepEqual(restored.tasks,source.tasks);
  assert.deepEqual(restored.blocks,source.blocks);
  assert.deepEqual(restored.planInfo,source.planInfo);
  assert.equal(restored.weekStart,'2026-11-30');
  assert.deepEqual(source,before);
});

test('backup diagnostics retain unknown workload while sanitizing malformed entries',()=>{
  const source=fixture();
  source.planInfo={unscheduled:[
    {taskId:'task',minutes:null,reason:'Add an estimate.',extra:'discard'},
    {taskId:'task',minutes:-5,reason:'A malformed duration.'},
    {taskId:'gone-task',minutes:30,reason:'Orphaned diagnostic'},
    {taskId:'task',minutes:10,reason:{html:'invalid'}},
    null,
  ],warnings:['Visible warning',{html:'invalid'},null]};
  const restored=validateBackup(source);
  assert.deepEqual(restored.planInfo,{
    unscheduled:[
      {taskId:'task',minutes:null,reason:'Add an estimate.'},
      {taskId:'task',minutes:null,reason:'A malformed duration.'},
    ],warnings:['Visible warning'],
  });
  delete source.planInfo;
  assert.deepEqual(validateBackup(source).planInfo,{unscheduled:[],warnings:[]});
});

test('backup instants must carry explicit timezone offsets',()=>{
  for(const [list,key] of [['tasks','dueAt'],['tasks','availableAt'],['events','start'],['events','end'],['blocks','start'],['blocks','end']]){
    const source=fixture();
    source[list][0][key]='2026-12-01T19:00:00';
    assert.throws(()=>validateBackup(source),/invalid/);
  }
  const explicitOffset=fixture();
  explicitOffset.tasks[0].dueAt='2026-12-10T23:59:00-07:00';
  explicitOffset.tasks[0].availableAt=null;
  assert.equal(validateBackup(explicitOffset).tasks[0].dueAt,'2026-12-10T23:59:00-07:00');
});

test('backup calendar dates reject impossible month/day combinations',()=>{
  const badStart=fixture();badStart.prefs.planStart='2026-02-30';
  assert.throws(()=>validateBackup(badStart),/planning start date/);
  const badWeek=fixture();badWeek.weekStart='2026-04-31';
  assert.throws(()=>validateBackup(badWeek),/calendar week date/);
  const badDeadline=fixture();badDeadline.tasks[0].dueAt='2026-02-30T18:00:00Z';
  assert.throws(()=>validateBackup(badDeadline),/invalid assignment/);
});

test('an old planning start rolls to local today without changing saved preferences',()=>{
  const state=fixture();state.events=[];state.blocks=[];
  state.prefs.planStart='2026-01-01';state.prefs.horizonDays=2;
  state.tasks[0].estimateMinutes=60;
  const result=buildPlan({...state,nowISO:at('2026-12-01','10:00')});
  assert.equal(result.stats.scheduledMinutes,60);
  assert.equal(localDateKey(result.blocks[0].start,TZ),'2026-12-01');
  assert.equal(result.unscheduled.length,0);
  assert.equal(state.prefs.planStart,'2026-01-01');
});

test('the rolling horizon uses local today and respects a future requested start',()=>{
  const state=fixture();state.events=[];state.blocks=[];
  state.prefs.planStart='2026-01-01';state.prefs.horizonDays=1;
  state.tasks[0].availableAt=null;state.tasks[0].estimateMinutes=30;
  // Already December 1 in UTC, still Monday November 30 at 20:00 in Phoenix.
  const nowISO='2026-12-01T03:00:00Z';
  const todayResult=buildPlan({...state,nowISO});
  assert.equal(localDateKey(todayResult.blocks[0].start,TZ),'2026-11-30');
  state.prefs.planStart='2026-12-03';
  const futureResult=buildPlan({...state,nowISO});
  assert.equal(localDateKey(futureResult.blocks[0].start,TZ),'2026-12-03');
});

test('Canvas provenance and date-only deadlines survive JSON restore without inventing a time',()=>{
  const source=fixture();source.blocks=[];
  Object.assign(source.tasks[0],{
    dueAt:null,dueDate:'2026-12-10',sourceKey:'canvas:assignment_202',
    sourceUrl:'https://canvas.example.edu/courses/101/assignments/202',sourceCourseCode:'STUDY 101',
  });
  const restored=validateBackup(JSON.parse(JSON.stringify(source)));
  assert.deepEqual(restored.tasks,source.tasks);
  assert.equal(restored.tasks.length,1);
  const plan=buildPlan({...restored,nowISO:at('2026-12-01','10:00')});
  assert.equal(plan.blocks.length,0);
  assert.equal(plan.unscheduled.length,1);
  assert.equal(plan.unscheduled[0].minutes,120);
  assert.match(plan.unscheduled[0].reason,/valid deadline/);
});

test('optional task metadata survives local save and reload',()=>{
  const source=fixture();
  Object.assign(source.tasks[0],{
    dueDate:'2026-12-10',sourceKey:'canvas:assignment_202',
    sourceUrl:'https://canvas.example.edu/calendar?include_contexts=course_101&event_id=assignment_202',
    sourceCourseCode:'STUDY 101',submittedAt:'2026-12-09T20:15:00-07:00',submissionStatus:'graded',
    scoreText:'18 / 20',category:'Reflections',gradeKey:'canvas-grade:101:202',submissionLate:false,
  });
  const oldStorage=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  const store=new Map();
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:key=>store.get(key)??null,setItem:(key,value)=>store.set(key,String(value)),
  }});
  try{
    persistState(source);
    assert.deepEqual(loadState().tasks,source.tasks);
  }finally{
    if(oldStorage)Object.defineProperty(globalThis,'localStorage',oldStorage);
    else delete globalThis.localStorage;
  }
});

test('unsafe, credential-bearing, and subscription-feed URLs are omitted',()=>{
  const unsafe=[
    'http://canvas.example.edu/courses/101/assignments/202',
    'javascript:alert(1)',
    'data:text/html,example',
    '//canvas.example.edu/calendar',
    'https://user:example@canvas.example.edu/calendar',
    'https://user@canvas.example.edu/calendar',
    'https://canvas.example.edu/feeds/calendars/example.ics',
    'https://canvas.example.edu/feeds/calendars/example',
    'https://calendar.example.edu/public/calendar%2Eics',
    'https://calendar.example.edu/calendar/ical/example/basic',
    'https://canvas.example.edu/calendar?access_token=example',
    'https://canvas.example.edu/calendar?api_key=example',
    'https://canvas.example.edu/calendar?format=ical',
    'https://canvas.example.edu/calendar#access_token=example',
    'https://canvas.example.edu/\ncalendar',
    'https://canvas.example.edu/'+ 'a'.repeat(2100),
  ];
  for(const sourceUrl of unsafe){
    const source=fixture();source.tasks[0].sourceUrl=sourceUrl;
    const restored=validateBackup(source);
    assert.equal(Object.hasOwn(restored.tasks[0],'sourceUrl'),false,sourceUrl);
    assert.equal(restored.tasks.length,source.tasks.length);
  }
  assert.equal(sanitizeTaskMetadata({sourceUrl:'HTTPS://CANVAS.EXAMPLE.EDU/calendar'}).sourceUrl,'https://canvas.example.edu/calendar');
});

test('optional metadata drops invalid dates and identities without rejecting valid tasks',()=>{
  const source=fixture();
  Object.assign(source.tasks[0],{
    dueDate:'2026-02-29',sourceKey:'canvas:\nassignment_202',sourceUrl:{href:'https://canvas.example.edu/calendar'},
    sourceCourseCode:{code:'STUDY 101'},unexpectedMetadata:'discard',
  });
  assert.deepEqual(validateBackup(source).tasks[0],fixture().tasks[0]);
  assert.deepEqual(sanitizeTaskMetadata({dueDate:'2028-02-29'}),{dueDate:'2028-02-29'});
  for(const dueDate of ['2026-04-31','2026-13-01','2026-12-10T00:00:00Z',20261210,null]){
    assert.equal(Object.hasOwn(sanitizeTaskMetadata({dueDate}),'dueDate'),false);
  }
  assert.deepEqual(sanitizeTaskMetadata({sourceKey:'a'.repeat(501)}),{});
  assert.deepEqual(sanitizeTaskMetadata({sourceKey:'<script>example</script>'}),{});
  assert.deepEqual(sanitizeTaskMetadata({sourceKey:' canvas:assignment_202 '}),{sourceKey:'canvas:assignment_202'});
  assert.equal(sanitizeTaskMetadata({sourceCourseCode:'A'.repeat(150)}).sourceCourseCode.length,120);
  assert.deepEqual(sanitizeTaskMetadata({sourceCourseCode:'STUDY\u0000 101'}),{});
});

test('metadata support does not weaken task count or core assignment validation',()=>{
  const tooMany=fixture();
  tooMany.tasks=Array.from({length:5001},(_,index)=>({...tooMany.tasks[0],id:`task-${index}`}));
  assert.throws(()=>validateBackup(tooMany),/invalid assignments list/);
  const badCourse=fixture();badCourse.tasks[0].courseId='missing-course';badCourse.tasks[0].dueDate='2026-12-10';
  assert.throws(()=>validateBackup(badCourse),/invalid assignment/);
  const badConfirmedTime=fixture();badConfirmedTime.tasks[0].dueAt='2026-12-10T23:59:00';badConfirmedTime.tasks[0].dueDate='2026-12-10';
  assert.throws(()=>validateBackup(badConfirmedTime),/invalid assignment/);
});

test('valid grade metadata survives JSON restore without overriding manual completion',()=>{
  const source=fixture();
  const grade={submittedAt:'2026-12-09T20:15:37-07:00',submissionStatus:'graded',scoreText:'18 / 20 (90%)',
    category:'Reflections',gradeKey:'canvas-grade:101:202',submissionLate:true};
  Object.assign(source.tasks[0],grade,{completed:false});
  const restored=validateBackup(JSON.parse(JSON.stringify(source)));
  assert.deepEqual(restored.tasks[0],source.tasks[0]);
  assert.equal(restored.tasks[0].completed,false);
  for(const status of ['submitted','graded','complete','missing','unconfirmed']){
    source.tasks[0].submissionStatus=status;
    assert.equal(validateBackup(source).tasks[0].submissionStatus,status);
    assert.equal(validateBackup(source).tasks[0].completed,false);
  }
  source.tasks[0].completed=true;
  source.tasks[0].submissionStatus='missing';
  assert.equal(validateBackup(source).tasks[0].completed,true);
});

test('grade-only records never fabricate a submission timestamp',()=>{
  const source=fixture();
  Object.assign(source.tasks[0],{submissionStatus:'graded',scoreText:'A+',category:'Assignments',gradeKey:'grade:101:202'});
  let restored=validateBackup(JSON.parse(JSON.stringify(source)));
  assert.equal(Object.hasOwn(restored.tasks[0],'submittedAt'),false);
  assert.equal(Object.hasOwn(restored.tasks[0],'submissionLate'),false);
  assert.equal(restored.tasks[0].completed,false);
  source.tasks[0].submittedAt=null;
  restored=validateBackup(JSON.parse(JSON.stringify(source)));
  assert.equal(restored.tasks[0].submittedAt,null);
  assert.equal(restored.tasks[0].scoreText,'A+');
  assert.equal(restored.tasks[0].completed,false);
});

test('invalid grade dates and statuses are omitted without rejecting the assignment',()=>{
  for(const submittedAt of ['2026-12-09T20:15:00','2026-02-30T20:15:00Z','2026-12-09','yesterday','',123,true]){
    const source=fixture();
    Object.assign(source.tasks[0],{submittedAt,submissionStatus:'graded',scoreText:'18 / 20'});
    const restored=validateBackup(source);
    assert.equal(Object.hasOwn(restored.tasks[0],'submittedAt'),false);
    assert.equal(restored.tasks[0].submissionStatus,'graded');
    assert.equal(restored.tasks[0].completed,false);
  }
  for(const submissionStatus of ['Graded','passed','submitted late','',null,1,{status:'graded'}]){
    assert.equal(Object.hasOwn(sanitizeTaskMetadata({submissionStatus}),'submissionStatus'),false);
  }
  assert.equal(sanitizeTaskMetadata({submittedAt:'2028-02-29T10:00:00Z'}).submittedAt,'2028-02-29T10:00:00Z');
});

test('grade labels and identities are bounded plain metadata and late flags stay boolean',()=>{
  assert.deepEqual(sanitizeTaskMetadata({scoreText:' 18 / 20 ',category:' Quizzes & labs ',gradeKey:' grade:101:202 ',submissionLate:false}),{
    gradeKey:'grade:101:202',scoreText:'18 / 20',category:'Quizzes & labs',submissionLate:false,
  });
  for(const field of ['scoreText','category']){
    assert.equal(sanitizeTaskMetadata({[field]:'A'.repeat(150)})[field].length,120);
    for(const value of ['<script>example</script>','unsafe\u0000label',{value:'A+'},18]){
      assert.equal(Object.hasOwn(sanitizeTaskMetadata({[field]:value}),field),false);
    }
  }
  for(const gradeKey of ['a'.repeat(501),'grade:with spaces','grade:\n101','<grade>']){
    assert.equal(Object.hasOwn(sanitizeTaskMetadata({gradeKey}),'gradeKey'),false);
  }
  for(const submissionLate of ['true','false',1,0,null]){
    assert.equal(Object.hasOwn(sanitizeTaskMetadata({submissionLate}),'submissionLate'),false);
  }
});

test('recurring commitments, weekend budgets and weekly course targets survive backup round trips',()=>{
  const source=fixture();
  source.routines=[
    {id:'work-routine',title:'Work',kind:'work',days:[1,2,3,4,5],start:'08:00',end:'18:00',enabled:true},
    {id:'class-routine',title:'Evening class',kind:'class',days:[3],start:'19:00',end:'21:00',enabled:true,startDate:'2026-12-02',endDate:'2027-04-28'},
    {id:'paused-routine',title:'Optional commitment',kind:'other',days:[],start:'12:00',end:'13:00',enabled:false},
  ];
  source.prefs.dailyMaxByDay={0:360,3:0,6:360};
  source.courses[0].weeklyTargetMinutes=720;
  const original=structuredClone(source);
  const restored=validateBackup(JSON.parse(JSON.stringify(source)));
  assert.deepEqual(source,original);
  assert.deepEqual(restored.routines,source.routines);
  assert.deepEqual(restored.prefs.dailyMaxByDay,source.prefs.dailyMaxByDay);
  assert.equal(restored.courses[0].weeklyTargetMinutes,720);
  assert.equal(Object.hasOwn(restored.routines[0],'startDate'),false);
  assert.equal(Object.hasOwn(restored.routines[0],'endDate'),false);
  assert.deepEqual(restored.tasks,source.tasks,'course targets do not create assignment workload');
  assert.deepEqual(restored.blocks,source.blocks,'course targets do not fabricate study history');
});

test('older backups gain no recurring commitments or invented weekly workload',()=>{
  const source=fixture();
  delete source.routines;
  delete source.prefs.dailyMaxByDay;
  const restored=validateBackup(JSON.parse(JSON.stringify(source)));
  assert.deepEqual(restored.routines,[]);
  assert.deepEqual(restored.prefs.dailyMaxByDay,{});
  assert.equal(restored.prefs.dailyMaxMinutes,180);
  assert.equal(Object.hasOwn(restored.courses[0],'weeklyTargetMinutes'),false);
});

test('study availability ending at midnight survives backup restoration',()=>{
  const source=fixture();
  source.prefs.availability[6]=[{start:'18:00',end:'24:00'}];
  const restored=validateBackup(JSON.parse(JSON.stringify(source)));
  assert.deepEqual(restored.prefs.availability[6],[{start:'18:00',end:'24:00'}]);
  for(const window of [{start:'24:00',end:'24:00'},{start:'18:00',end:'24:01'},{start:'18:00',end:'00:00'}]){
    const invalid=fixture();invalid.prefs.availability[6]=[window];
    assert.throws(()=>validateBackup(invalid),/invalid study window/i);
  }
});

test('invalid weekday budgets and course targets cannot become inferred workloads',()=>{
  const source=fixture();
  source.prefs.dailyMaxByDay={0:0,1:'360',2:null,3:-1,4:721,5:Infinity,6:360,7:240};
  const restored=validateBackup(source);
  assert.deepEqual(restored.prefs.dailyMaxByDay,{0:0,6:360});
  for(const value of [null,0,10080,120.5]){
    source.courses[0].weeklyTargetMinutes=value;
    assert.equal(validateBackup(source).courses[0].weeklyTargetMinutes,value);
  }
  for(const value of ['720',-1,10081,Infinity,{},false]){
    source.courses[0].weeklyTargetMinutes=value;
    assert.equal(validateBackup(source).courses[0].weeklyTargetMinutes,null);
  }
});

test('invalid recurring commitments are rejected rather than silently losing busy time',()=>{
  const routine={id:'work-routine',title:'Work',kind:'work',days:[1,2,3],start:'08:00',end:'18:00',enabled:true};
  for(const changes of [{start:'25:00'},{end:'08:00'},{days:[8]},{startDate:'2026-02-30'},
    {startDate:'2026-12-10',endDate:'2026-12-01'}]){
    const source=fixture();source.routines=[{...routine,...changes}];
    assert.throws(()=>validateBackup(source));
  }
  const duplicate=fixture();duplicate.routines=[{...routine},{...routine}];
  assert.throws(()=>validateBackup(duplicate),/duplicate recurring commitment/i);
  const tooMany=fixture();tooMany.routines=Array.from({length:101},(_,index)=>({...routine,id:`routine-${index}`}));
  assert.throws(()=>validateBackup(tooMany),/invalid recurring commitments list/i);
  const normalized=fixture();normalized.routines=[{...routine,days:[3,1,3,2]}];
  assert.deepEqual(validateBackup(normalized).routines[0].days,[1,2,3]);
});

test('generic course study blocks and weekly shortfalls persist independently of assignments',()=>{
  const source=fixture();
  const block={id:'weekly-study',taskId:null,kind:'course-study',courseId:'course',title:'Course reading',weekStart:'2026-11-30',
    start:at('2026-12-02','19:00'),end:at('2026-12-02','20:00'),status:'done',pinned:false};
  source.blocks.push(block);
  source.planInfo.weeklyUnscheduled=[{courseId:'course',weekStart:'2026-11-30',minutes:60,reason:'The weekly target exceeds available study time.'}];
  const restored=validateBackup(JSON.parse(JSON.stringify(source)));
  assert.deepEqual(restored.blocks[1],block);
  assert.deepEqual(restored.planInfo.weeklyUnscheduled,source.planInfo.weeklyUnscheduled);
  for(const changes of [{courseId:'missing'},{weekStart:'2026-02-30'},{taskId:'missing'}]){
    const invalid=structuredClone(source);Object.assign(invalid.blocks[1],changes);
    assert.throws(()=>validateBackup(invalid),/invalid study block/i);
  }
  const invalidAssignment=fixture();invalidAssignment.blocks[0].taskId=null;
  assert.throws(()=>validateBackup(invalidAssignment),/invalid study block/i);
  source.planInfo.weeklyUnscheduled.push({courseId:'missing',weekStart:'2026-11-30',minutes:60,reason:'Invalid course'},
    {courseId:'course',weekStart:'2026-02-30',minutes:60,reason:'Invalid week'},
    {courseId:'course',weekStart:'2026-11-30',minutes:null,reason:'Unknown workload'},
    {courseId:'course',weekStart:'2026-11-30',minutes:-1,reason:'Invalid workload'});
  assert.equal(validateBackup(source).planInfo.weeklyUnscheduled.length,1);
});

test('reference revision and optional history/course dates persist without re-completing a task',()=>{
  const source=fixture();
  Object.assign(source,{referenceRevision:'grade-reference-v2',referenceAppliedAt:'2026-12-03T08:30:00-07:00',
    historyStart:'2026-10-01',historyEnd:'2026-12-03'});
  Object.assign(source.courses[0],{studyFrom:'2026-10-14',studyThrough:'2026-12-11'});
  Object.assign(source.tasks[0],{completed:false,submissionStatus:'submitted',submittedAt:'2026-12-02T20:00:00-07:00'});
  const restored=validateBackup(JSON.parse(JSON.stringify(source)));
  for(const field of ['referenceRevision','referenceAppliedAt','historyStart','historyEnd'])assert.equal(restored[field],source[field]);
  assert.equal(restored.courses[0].studyFrom,'2026-10-14');
  assert.equal(restored.courses[0].studyThrough,'2026-12-11');
  assert.equal(restored.tasks[0].completed,false,'reference metadata must not override a manual reopening on restore');
  assert.deepEqual(restored.tasks,source.tasks);
});

test('history and course dates stay optional and reject impossible or reversed ranges',()=>{
  const restored=validateBackup(fixture());
  for(const field of ['referenceRevision','referenceAppliedAt','historyStart','historyEnd'])assert.equal(Object.hasOwn(restored,field),false);
  for(const field of ['studyFrom','studyThrough'])assert.equal(Object.hasOwn(restored.courses[0],field),false);
  for(const field of ['historyStart','historyEnd']){
    const source=fixture();source[field]='2026-02-30';
    assert.throws(()=>validateBackup(source),/invalid history date/i);
  }
  for(const field of ['studyFrom','studyThrough']){
    const source=fixture();source.courses[0][field]='2026-04-31';
    assert.throws(()=>validateBackup(source),/invalid course study date/i);
  }
  const reversedHistory=fixture();Object.assign(reversedHistory,{historyStart:'2026-12-03',historyEnd:'2026-10-01'});
  assert.throws(()=>validateBackup(reversedHistory),/reversed history date range/i);
  const reversedCourse=fixture();Object.assign(reversedCourse.courses[0],{studyFrom:'2026-12-11',studyThrough:'2026-10-14'});
  assert.throws(()=>validateBackup(reversedCourse),/reversed course study date range/i);
  const oneBound=fixture();oneBound.courses[0].studyThrough='2026-12-11';oneBound.historyStart='2026-10-01';
  const partial=validateBackup(oneBound);
  assert.equal(Object.hasOwn(partial,'historyEnd'),false);
  assert.equal(Object.hasOwn(partial.courses[0],'studyFrom'),false);
});

test('reference metadata rejects unsafe identities and never fabricates application timestamps',()=>{
  for(const referenceRevision of ['A'.repeat(201),'<reference>','reference\u0000v1',{},123]){
    const source=fixture();source.referenceRevision=referenceRevision;
    assert.equal(Object.hasOwn(validateBackup(source),'referenceRevision'),false);
  }
  const trimmed=fixture();trimmed.referenceRevision=' reference-v1 ';
  assert.equal(validateBackup(trimmed).referenceRevision,'reference-v1');
  assert.equal(Object.hasOwn(validateBackup(trimmed),'referenceAppliedAt'),false);
  for(const referenceAppliedAt of ['2026-12-03T08:30:00','2026-02-30T08:30:00Z','2026-12-03',null,0]){
    const source=fixture();source.referenceAppliedAt=referenceAppliedAt;
    assert.equal(Object.hasOwn(validateBackup(source),'referenceAppliedAt'),false);
  }
});

test('explicit block provenance survives restoration without fabricating completed history',()=>{
  for(const provenance of ['planned','reconstructed','logged']){
    const source=fixture();Object.assign(source.blocks[0],{provenance,reconstructed:provenance==='reconstructed',status:'planned'});
    const restored=validateBackup(JSON.parse(JSON.stringify(source)));
    assert.equal(restored.blocks[0].provenance,provenance);
    assert.equal(restored.blocks[0].reconstructed,provenance==='reconstructed');
    assert.equal(restored.blocks[0].status,'planned');
    assert.equal(restored.tasks[0].completed,false);
  }
  const malformed=fixture();Object.assign(malformed.blocks[0],{provenance:'confirmed-by-grades',reconstructed:'true'});
  const restored=validateBackup(malformed);
  assert.equal(Object.hasOwn(restored.blocks[0],'provenance'),false);
  assert.equal(Object.hasOwn(restored.blocks[0],'reconstructed'),false);
});

test('manual calendar items, hidden occurrences and routine exclusions survive local save and backup restore',()=>{
  const source=fixture();
  source.calendarHiddenIds=['history:modeled-session','break:between-two-sessions'];
  Object.assign(source.blocks[0],{manual:true,provenance:'manual',status:'planned'});
  source.blocks.push({id:'manual-course-study',kind:'course-study',taskId:null,courseId:'course',title:'Read and review',
    weekStart:'2026-11-30',start:at('2026-12-02','19:00'),end:at('2026-12-02','20:00'),status:'planned',pinned:true,manual:true,provenance:'manual'});
  Object.assign(source.events[0],{manual:true,calendarKind:'personal'});
  source.routines=[{id:'weekly-work',title:'Work',kind:'work',days:[1,2,3,4,5],start:'09:00',end:'17:00',enabled:true,
    excludedDates:['2026-12-01','2026-12-03']}];
  const original=structuredClone(source);
  const restored=validateBackup(JSON.parse(JSON.stringify(source)));
  for(const field of ['calendarHiddenIds','blocks','events','routines'])assert.deepEqual(restored[field],source[field]);
  assert.equal(restored.blocks[0].status,'planned');
  assert.equal(restored.tasks[0].completed,false);
  assert.deepEqual(source,original);
  const oldStorage=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  const store=new Map();
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:key=>store.get(key)??null,setItem:(key,value)=>store.set(key,String(value)),
  }});
  try{
    persistState(source);
    const loaded=loadState();
    for(const field of ['calendarHiddenIds','blocks','events','routines'])assert.deepEqual(loaded[field],source[field]);
  }finally{
    if(oldStorage)Object.defineProperty(globalThis,'localStorage',oldStorage);
    else delete globalThis.localStorage;
  }
});

test('hidden calendar identities are unique and bounded without truncating or inventing matches',()=>{
  const source=fixture();
  const longest='h'.repeat(2000);
  source.calendarHiddenIds=['study:one','study:one','break:two',longest,'x'.repeat(2001),'',123,null,'bad\u0000id'];
  assert.deepEqual(validateBackup(source).calendarHiddenIds,['study:one','break:two',longest]);
  const legacy=fixture();delete legacy.calendarHiddenIds;
  assert.deepEqual(validateBackup(legacy).calendarHiddenIds,[]);
  assert.deepEqual(createEmptyState().calendarHiddenIds,[]);
  source.calendarHiddenIds=Array.from({length:20001},(_,index)=>`hidden-${index}`);
  assert.throws(()=>validateBackup(source),/invalid hidden calendar IDs list/i);
  source.calendarHiddenIds={id:'not-a-list'};
  assert.throws(()=>validateBackup(source),/invalid hidden calendar IDs list/i);
});

test('manual flags and calendar kinds remain optional strict metadata',()=>{
  for(const manual of [true,false]){
    for(const calendarKind of ['work','personal','break','other']){
      const source=fixture();source.events[0].manual=manual;source.events[0].calendarKind=calendarKind;source.blocks[0].manual=manual;
      const restored=validateBackup(source);
      assert.equal(restored.events[0].manual,manual);
      assert.equal(restored.events[0].calendarKind,calendarKind);
      assert.equal(restored.blocks[0].manual,manual);
    }
  }
  const invalid=fixture();Object.assign(invalid.events[0],{manual:'true',calendarKind:'study'});invalid.blocks[0].manual=1;
  const restored=validateBackup(invalid);
  assert.equal(Object.hasOwn(restored.events[0],'manual'),false);
  assert.equal(Object.hasOwn(restored.events[0],'calendarKind'),false);
  assert.equal(Object.hasOwn(restored.blocks[0],'manual'),false);
  const badLink=fixture();Object.assign(badLink.blocks[0],{manual:true,provenance:'manual',kind:'course-study',courseId:'missing',taskId:null,weekStart:'2026-11-30'});
  assert.throws(()=>validateBackup(badLink),/invalid study block/i);
});

test('backup restoration preserves routine exclusions and rejects invalid occurrence dates',()=>{
  const source=fixture();
  source.routines=[{id:'routine',title:'Weekly commitment',kind:'other',days:[2],start:'10:00',end:'11:00',enabled:true,
    excludedDates:['2026-12-08','2026-12-01','2026-12-08']}];
  assert.deepEqual(validateBackup(source).routines[0].excludedDates,['2026-12-01','2026-12-08']);
  source.routines[0].excludedDates=['2026-02-30'];
  assert.throws(()=>validateBackup(source),/excluded date.*real|real.*date/i);
});

test('course completion and dated workload goals survive backup restore with strict validation',()=>{
  const source=fixture();
  Object.assign(source.courses[0],{studyCompletedAt:at('2026-11-29','20:13'),finishBy:at('2026-12-03','00:00'),
    weeklyTargetOverrides:[{weekStart:'2026-11-16',minutes:480},{weekStart:'2026-11-23',minutes:480},{weekStart:'2026-11-30',minutes:480}]});
  const restored=validateBackup(source);
  for(const field of ['studyCompletedAt','finishBy','weeklyTargetOverrides'])assert.deepEqual(restored.courses[0][field],source.courses[0][field]);
  const badValues=[{studyCompletedAt:'2026-11-29T20:13:00'},{finishBy:'not-a-date'},
    {weeklyTargetOverrides:[{weekStart:'2026-11-17',minutes:480}]},
    {weeklyTargetOverrides:[{weekStart:'2026-11-16',minutes:-1}]},
    {weeklyTargetOverrides:[{weekStart:'2026-11-16',minutes:480},{weekStart:'2026-11-16',minutes:240}]}];
  for(const value of badValues){const invalid=fixture();Object.assign(invalid.courses[0],value);assert.throws(()=>validateBackup(invalid));}
});

test('date-only reported study records survive reload without invented intervals and reject malformed records',()=>{
  const source=fixture();
  const record={id:'reported',courseId:'course',title:'Final project',date:'2026-12-01',durationMinutes:240,status:'done',provenance:'reported'};
  source.studyRecords=[record];
  assert.deepEqual(validateBackup(source).studyRecords,[record]);
  const legacy=fixture();delete legacy.studyRecords;
  assert.deepEqual(validateBackup(legacy).studyRecords,[]);
  for(const patch of [{date:'2026-02-30'},{durationMinutes:0},{durationMinutes:1441},{durationMinutes:'240'},{courseId:'missing'},
    {id:'bad\u0000id'},{start:at('2026-12-01','10:00')}]){
    const invalid=fixture();invalid.studyRecords=[{...record,...patch}];assert.throws(()=>validateBackup(invalid),/reported study/);
  }
  source.studyRecords=[record,record];assert.throws(()=>validateBackup(source),/duplicate reported study/);
  source.studyRecords=[{...record,id:'block'}];assert.throws(()=>validateBackup(source),/used by a timed block/);
});
