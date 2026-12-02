// Focused Enterprise emulator checks. All identities/pupils are synthetic.
// RULES_TEST_PORT defaults to the author's isolated emulator on 8281.
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import ts from 'typescript';
import {initializeTestEnvironment,assertSucceeds,assertFails} from '@firebase/rules-unit-testing';
import {doc,collection,getDoc,getDocs,setDoc,writeBatch,serverTimestamp,Timestamp,setLogLevel} from 'firebase/firestore';
import {makeFixture} from './synthetic-fixture.mjs';

setLogLevel('silent');
const compile=s=>ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const uri=s=>'data:text/javascript;base64,'+Buffer.from(s).toString('base64');
const domainUri=uri(compile(await fs.readFile('lib/domain.ts','utf8'))),domain=await import(domainUri);
const digestUri=uri(compile(await fs.readFile('lib/initial-data-digest.ts','utf8')));
const cloud=await import(uri(compile((await fs.readFile('lib/cloud-model.ts','utf8'))
  .replace("from './domain'","from '"+domainUri+"'").replace("from './initial-data-digest'","from '"+digestUri+"'"))));
const rules=(await fs.readFile('rules/school.rules.template','utf8')).replaceAll('__OWNER_UID__','owner-test').replaceAll('__SHARED_UID__','shared-test');
const base=makeFixture(domain),first=base.days[0].date,second=base.days[1].date;
const unused=base.students.filter(s=>!base.participants.some(p=>p.studentId===s.id)).map(s=>s.id);
const planned=base.participants.filter(p=>p.date===first&&p.room===1).map(p=>p.studentId);
const transitionIds=[planned[0],unused[0],unused[1]],uid='shared-test',actorName='공용 접속';
let checks=0;
const good=async(label,p)=>{await assertSucceeds(p);checks++;console.log('PASS '+label)};
const bad=async(label,p)=>{await assertFails(p);checks++;console.log('PASS denied '+label)};
const harnesses=[];
async function harness({transitions=[],legacyConfig=false,shortDays=[]}={}){
  const env=await initializeTestEnvironment({projectId:'demo-individual-rules-'+Date.now()+'-'+harnesses.length,firestore:{host:'127.0.0.1',port:Number(process.env.RULES_TEST_PORT??8281),rules}});
  const owner=env.authenticatedContext('owner-test',{email:'owner@example.test',email_verified:true,firebase:{sign_in_provider:'google.com'}}).firestore();
  const db=env.authenticatedContext(uid,{auth_time:100,firebase:{sign_in_provider:'password'}}).firestore();
  const anonymous=env.unauthenticatedContext().firestore(),state=structuredClone(base);
  if(transitions.length){
    state.transitionStudentIds=transitions;
    state.transitionParticipants=state.participants.filter(p=>transitions.includes(p.studentId)).map(p=>({studentId:p.studentId,date:p.date,startPeriod:p.startPeriod??1,endPeriod:(p.leavePeriod??(state.days.find(d=>d.date===p.date).periods+1))-1}));
    state.participants=state.participants.filter(p=>!transitions.includes(p.studentId));
  }
  state.days=state.days.map(day=>shortDays.includes(day.date)?{...day,periods:4}:day);
  const read=async path=>(await getDoc(doc(owner,path))).data();
  const configAt=at=>{
    const config=cloud.buildCloudConfig(state,'owner-test',at);
    if(legacyConfig)delete config.transitionStudents;
    else config.transitionStudents=Object.fromEntries(transitions.map(id=>[id,true]));
    // Security must reject transition A/B writes even against a stale base map.
    if(transitions.includes(planned[0]))(config.groups[first+'-1']??={})[planned[0]]=true;
    return config;
  };
  async function bootstrap(){
    const at=serverTimestamp(),batch=writeBatch(owner);
    batch.set(doc(owner,'school/config'),configAt(at));batch.set(doc(owner,'school/schedule'),cloud.cloudSchedule(state,'owner-test',at));
    batch.set(doc(owner,'school/live'),{revision:0,updatedAt:at,updatedBy:'owner-test',lastLog:''});
    batch.set(doc(owner,'security/shared'),{enabled:true,validAfter:0,updatedAt:at,updatedBy:'owner-test'});
    await batch.commit();
  }
  async function transact(make,{head=true,history=true}={}){
    const before=await read('school/live'),revision=before.revision+1,at=serverTimestamp(),batch=writeBatch(db),log=doc(collection(db,'history'));
    const event=await make({batch,revision,at});
    if(history)batch.set(log,{revision,...event,actorUid:uid,actorName,createdAt:at});
    if(head)batch.update(doc(db,'school/live'),{revision,updatedAt:at,updatedBy:uid,lastLog:log.id});
    await batch.commit();
  }
  async function attendance(ids,{date=first,room=0,period=1,status='present',note='',action='save',kind='individual-attendance',mutateRecord,mutateMarker,mutateEvent,marker=true,extraStudent,head=true,history=true,docId}={}){
    const old=await Promise.all(ids.map(id=>read(`attendance/${date}|${id}|${period}`)));
    const priorMarker=await read(`attendancePeriods/${date}|${room}|${period}`);
    return transact(({batch,revision,at})=>{
      const values=ids.map((studentId,i)=>({studentId,date,room,period,status:action==='reset'?'unrecorded':action==='undo'?old[i]?.previousStatus:status,
        note:action==='reset'?'':action==='undo'?old[i]?.previousNote:note,previousStatus:old[i]?.status??'unrecorded',previousNote:old[i]?.note??'',revision,updatedAt:at,updatedBy:uid,actorName}));
      values.forEach((value,i)=>{if(mutateRecord)mutateRecord(value,i);batch.set(doc(db,docId??`attendance/${date}|${ids[i]}|${period}`),value)});
      if(extraStudent)batch.set(doc(db,`attendance/${date}|${extraStudent}|${period}`),{...values[0],studentId:extraStudent});
      const event={kind,date,room,period,firstStudentId:ids[0],action};
      if(kind==='individual-attendance')event.studentId=ids[0];
      if(mutateEvent)mutateEvent(event);
      if(marker){
        const value={date,room,period,revision,count:action==='undo'?priorMarker?.count:ids.length,firstStudentId:action==='undo'?priorMarker?.firstStudentId:ids[0],undoable:action!=='undo',action,updatedAt:at,updatedBy:uid,actorName};
        if(mutateMarker)mutateMarker(value);
        batch.set(doc(db,`attendancePeriods/${date}|${room}|${period}`),value);
      }
      return event;
    },{head,history});
  }
  async function roster(studentId,{date=first,room=1,startPeriod=1,endPeriod=6,action='add',batchDates}={}){
    const days=batchDates??[{date,room,startPeriod,endPeriod}];
    const previous=await Promise.all(days.map(d=>read('dailyRosters/'+d.date)));
    return transact(({batch,revision,at})=>{
      days.forEach((d,i)=>{
        const students={...(previous[i]?.students??{})},old=students[studentId];
        if(action==='add'||action==='update')students[studentId]={room:d.room,startPeriod:d.startPeriod,endPeriod:d.endPeriod,addedRevision:action==='add'?revision:old?.addedRevision};
        else delete students[studentId];
        batch.set(doc(db,'dailyRosters/'+d.date),{date:d.date,students,revision,updatedAt:at,updatedBy:uid,actorName,lastStudentId:studentId,lastAction:action});
      });
      const d=days[0],old=previous[0]?.students?.[studentId],entry=action==='add'||action==='update'?d:old;
      const event={kind:batchDates?'roster-batch':'roster',date:d.date,room:entry.room,period:entry.startPeriod,endPeriod:entry.endPeriod,studentId,action};
      if(batchDates)event.entries=Object.fromEntries(days.map(e=>[e.date,`${e.room}:${e.startPeriod}:${e.endPeriod}`]));
      return event;
    });
  }
  async function day(studentId,{date=first,rooms:roomOverrides={},skipRecords=[],skipMarkers=[],mutateRecord,mutateMarker,mutateEvent,extraStudent,head=true,history=true}={}){
    const periods=state.days.find(d=>d.date===date)?.periods??6,config=await read('school/config'),roster=await read('dailyRosters/'+date);
    const old=await Promise.all(Array.from({length:periods},(_,i)=>read(`attendance/${date}|${studentId}|${i+1}`)));
    const rooms=Object.fromEntries(old.map((record,i)=>[String(i+1),roomOverrides[i+1]??(config.transitionStudents?.[studentId]?0:config.groups[date+'-1']?.[studentId]?1:config.groups[date+'-2']?.[studentId]?2:roster?.students?.[studentId]?.room??(record?.room===1||record?.room===2?record.room:0))]));
    return transact(({batch,revision,at})=>{
      for(let period=1;period<=periods;period++){
        const room=rooms[String(period)],previous=old[period-1],record={studentId,date,room,period,status:'present',note:previous?.note??'',previousStatus:previous?.status??'unrecorded',previousNote:previous?.note??'',revision,updatedAt:at,updatedBy:uid,actorName};
        if(mutateRecord)mutateRecord(record,period);
        if(!skipRecords.includes(period))batch.set(doc(db,`attendance/${date}|${studentId}|${period}`),record);
        if(period===1&&extraStudent)batch.set(doc(db,`attendance/${date}|${extraStudent}|1`),{...record,studentId:extraStudent});
        const marker={date,room,period,revision,count:1,firstStudentId:studentId,undoable:true,action:'save',updatedAt:at,updatedBy:uid,actorName};
        if(mutateMarker)mutateMarker(marker,period);
        if(!skipMarkers.includes(period))batch.set(doc(db,`attendancePeriods/${date}|${room}|${period}`),marker);
      }
      const event={kind:'day-attendance',date,studentId,room:rooms['1'],period:1,periods,rooms,firstStudentId:studentId,action:'save'};
      if(mutateEvent)mutateEvent(event);
      return event;
    },{head,history});
  }
  async function schedule(assignmentId,toTeacher,swapId=''){
    const previous=await read('school/schedule'),config=await read('school/config'),slot=config.slots[assignmentId];
    return transact(({batch,revision,at})=>{
      const assignments={...previous.assignments},counts={...previous.counts},fromTeacher=assignments[assignmentId];
      assignments[assignmentId]=toTeacher;
      if(swapId)assignments[swapId]=fromTeacher;else{counts[fromTeacher]--;counts[toTeacher]++}
      batch.set(doc(db,'school/schedule'),{assignments,counts,revision,updatedAt:at,updatedBy:uid});
      return {kind:'schedule',...slot,assignmentId,fromTeacher,toTeacher,swapId,reason:''};
    });
  }
  async function coverage(date,period,toTeacher){
    const previous=await read('school/extraSchedule'),assignmentId=`${date}-1-${period}`;
    return transact(({batch,revision,at})=>{
      const assignments={...(previous?.assignments??{})},counts={...(previous?.counts??Object.fromEntries(state.teachers.map(t=>[t.id,0])))},fromTeacher=assignments[assignmentId]??'';
      if(fromTeacher)counts[fromTeacher]--;
      if(toTeacher){assignments[assignmentId]=toTeacher;counts[toTeacher]++}else delete assignments[assignmentId];
      batch.set(doc(db,'school/extraSchedule'),{assignments,counts,revision,updatedAt:at,updatedBy:uid,actorName});
      return {kind:'coverage',date,room:1,period,assignmentId,fromTeacher,toTeacher,swapId:'',reason:''};
    });
  }
  async function seed(path,value){await env.withSecurityRulesDisabled(async context=>{await setDoc(doc(context.firestore(),path),value)})}
  const h={env,owner,db,anonymous,state,read,bootstrap,configAt,attendance,roster,day,schedule,coverage,seed};harnesses.push(h);return h;
}
try{
  const h=await harness({transitions:transitionIds});
  for(const [label,pupils] of [['list',['bad']],['unknown key',{missing:true}],['false value',{[unused[0]]:false}],['nested value',{[unused[0]]:{allowed:true}}]]){
    const config=h.configAt(serverTimestamp());config.transitionStudents=pupils;
    await bad('transition config '+label,setDoc(doc(h.owner,'school/config'),config));
  }
  await good('bootstrap optional transition map',h.bootstrap());
  await bad('client config transition edits remain forbidden',setDoc(doc(h.db,'school/config'),{...(await h.read('school/config')),transitionStudents:{}}));

  const plain=unused[2];
  await good('known original nonmember direct room0 present',h.attendance([plain],{note:'synthetic first'}));
  assert.equal((await h.read(`attendance/${first}|${plain}|1`)).previousStatus,'unrecorded');
  await good('room0 edit captures actual prior status/note',h.attendance([plain],{status:'absent',note:'synthetic next'}));
  const captured=await h.read(`attendance/${first}|${plain}|1`);assert.equal(captured.previousStatus,'present');assert.equal(captured.previousNote,'synthetic first');
  await good('room0 reset creates a captured tombstone',h.attendance([plain],{action:'reset'}));
  await good('room0 seven-period direct original record',h.attendance([plain],{date:second,period:7,status:'absent'}));
  for(const status of ['late','early','experience','forged'])await bad('individual status '+status,h.attendance([plain],{status}));
  await bad('unknown pupil',h.attendance(['missing']));
  await bad('excluded date',h.attendance([plain],{date:'2026-12-11'}));
  await bad('six-period day period7',h.attendance([plain],{period:7}));
  await bad('invalid room',h.attendance([plain],{room:3}));
  await bad('wrong attendance document key',h.attendance([plain],{docId:`attendance/${first}|${unused[3]}|1`}));
  await bad('oversized note',h.attendance([plain],{note:'x'.repeat(301)}));
  await bad('unrecorded with note',h.attendance([plain],{status:'unrecorded',note:'forged'}));
  await bad('forged previous status',h.attendance([plain],{mutateRecord:d=>{d.previousStatus='experience'}}));
  await bad('forged previous note',h.attendance([plain],{mutateRecord:d=>{d.previousNote='forged'}}));
  await bad('missing previous field',h.attendance([plain],{mutateRecord:d=>{delete d.previousNote}}));
  await bad('undefined record field',h.attendance([plain],{mutateRecord:d=>{d.isAdmin=true}}));
  await bad('forged actor',h.attendance([plain],{mutateRecord:d=>{d.actorName='관리자'}}));
  await bad('forged UID',h.attendance([plain],{mutateRecord:d=>{d.updatedBy='owner-test'}}));
  await bad('forged timestamp',h.attendance([plain],{mutateRecord:d=>{d.updatedAt=Timestamp.fromMillis(0)}}));
  await bad('marker count2',h.attendance([plain],{mutateMarker:d=>{d.count=2}}));
  await bad('marker different pupil',h.attendance([plain],{mutateMarker:d=>{d.firstStudentId=unused[3]}}));
  await bad('marker different room',h.attendance([plain],{mutateMarker:d=>{d.room=1}}));
  await bad('marker undefined field',h.attendance([plain],{mutateMarker:d=>{d.extra=true}}));
  await bad('missing marker',h.attendance([plain],{marker:false}));
  await bad('history different student',h.attendance([plain],{mutateEvent:d=>{d.studentId=unused[3]}}));
  await bad('history different firstStudentId',h.attendance([plain],{mutateEvent:d=>{d.firstStudentId=unused[3]}}));
  await bad('undefined history field',h.attendance([plain],{mutateEvent:d=>{d.extra=true}}));
  await bad('individual undo action',h.attendance([plain],{action:'undo'}));
  await bad('individual multi-pupil transaction',h.attendance([plain],{extraStudent:unused[3]}));
  await bad('missing live head write',h.attendance([plain],{head:false}));
  await bad('missing history write',h.attendance([plain],{history:false}));
  await bad('ordinary batch cannot write room0',h.attendance([plain],{kind:'attendance'}));

  await good('transition pupil uses0 despite stale static A/B map',h.attendance([planned[0]],{room:0,status:'absent'}));
  await bad('transition cannot use individual A/B static membership',h.attendance([planned[0]],{room:1}));
  await bad('transition cannot use ordinary A/B attendance',h.attendance([planned[0]],{room:1,kind:'attendance'}));
  await bad('transition cannot be newly added to A/B',h.roster(unused[0]));
  await bad('transition cannot bypass exclusion using all20 batch',h.roster(unused[0],{batchDates:base.days.map(d=>({date:d.date,room:1,startPeriod:1,endPeriod:d.periods}))}));
  const stamp=Timestamp.fromMillis(1),seedHead=await h.read('school/live');
  await h.seed(`attendance/${first}|${unused[0]}|2`,{studentId:unused[0],date:first,room:0,period:2,status:'late',note:'synthetic migrated fact',previousStatus:'present',previousNote:'',revision:seedHead.revision,updatedAt:stamp,updatedBy:'owner-test',actorName:'관리자'});
  await good('migrated transition fact edits capture old six-status data',h.attendance([unused[0]],{period:2,status:'absent'}));
  assert.equal((await h.read(`attendance/${first}|${unused[0]}|2`)).previousStatus,'late');
  await bad('transition room0 fact never permits A/B add',h.roster(unused[0],{room:2}));

  const staticId=planned.find(id=>!transitionIds.includes(id));
  await good('ordinary static A/B save',h.attendance([staticId],{room:1,kind:'attendance'}));
  await good('single-cell original edit updates same A/B document',h.attendance([staticId],{room:1,status:'absent'}));
  assert.equal((await h.read(`attendance/${first}|${staticId}|1`)).previousStatus,'present');
  await bad('active static A/B pupil cannot use0',h.attendance([staticId],{room:0}));
  await bad('active static A/B pupil cannot create another0 period',h.attendance([staticId],{room:0,period:4}));
  await good('existing A/B period undo can undo an individual save',h.attendance([staticId],{room:1,kind:'attendance',action:'undo'}));
  assert.equal((await h.read(`attendance/${first}|${staticId}|1`)).status,'present');

  await good('second original cell before A/B enrolment',h.attendance([plain],{period:2,note:'synthetic prior0'}));
  await bad('room0 fact alone cannot fabricate A/B membership',h.attendance([plain],{room:2,period:2}));
  await good('non-transition with room0 facts can join A/B',h.roster(plain,{room:2}));
  await good('individual cell rehomes0 into the active A/B plan',h.attendance([plain],{room:2,period:2,status:'absent'}));
  assert.equal((await h.read(`attendance/${first}|${plain}|2`)).room,2);
  await good('ordinary A/B save rehomes an earlier0 tombstone',h.attendance([plain],{room:2,kind:'attendance'}));
  await bad('active additional pupil cannot write new0 cell',h.attendance([plain],{period:3}));
  await bad('rehomed A/B facts preserve normal room locks',h.roster(plain,{action:'update',room:1,startPeriod:2}));
  await good('cancel rehomed pupil preserving factual records',h.roster(plain,{action:'cancel'}));
  await good('individual historical A/B correction stays in same room',h.attendance([plain],{room:2,period:2}));
  await bad('existing A/B cell cannot move back to0',h.attendance([plain],{period:2}));
  await bad('individual cannot invent inactive A/B cell',h.attendance([plain],{room:2,period:3}));
  await good('new inactive original cell uses0 across another period room lock',h.attendance([plain],{period:3,status:'absent'}));
  await bad('re-add into different A/B room still denied',h.roster(plain,{room:1}));
  await good('same-room re-add tolerates neutral0 records',h.roster(plain,{room:2}));

  const movable=unused[3];
  await good('neutral0 fact before managed room transfer',h.attendance([movable],{period:6}));
  await good('enrol a pupil with neutral0 fact in A/B',h.roster(movable));
  await good('room0 facts do not create an A/B room lock',h.roster(movable,{action:'update',room:2,startPeriod:2,endPeriod:5}));
  await good('ordinary A/B save rehomes0 after managed selection',h.attendance([movable],{room:2,period:6,kind:'attendance'}));

  const pending=unused[1],migrationHead=await h.read('school/live');
  const beforeMigration={studentId:pending,date:first,room:2,period:4,status:'present',note:'synthetic preserved migration',previousStatus:'absent',previousNote:'',revision:migrationHead.revision,updatedAt:stamp,updatedBy:'owner-test',actorName:'관리자'};
  await h.seed(`attendance/${first}|${pending}|4`,beforeMigration);
  await bad('transition old A/B fact cannot authorize ordinary correction',h.attendance([pending],{room:2,period:4,kind:'attendance'}));
  await bad('transition old A/B fact cannot authorize individual A/B correction',h.attendance([pending],{room:2,period:4}));
  await bad('client cannot replace Admin transition migration',h.attendance([pending],{room:0,period:4}));
  await h.seed(`attendance/${first}|${pending}|4`,{...beforeMigration,room:0});
  assert.equal((await h.read(`attendance/${first}|${pending}|4`)).note,beforeMigration.note);
  await good('individual edit after privileged room migration',h.attendance([pending],{room:0,period:4,status:'absent'}));
  const previousRoster=await h.read('dailyRosters/'+first),currentHead=await h.read('school/live');
  await h.seed('dailyRosters/'+first,{...previousRoster,students:{...previousRoster.students,[pending]:{room:2,startPeriod:1,endPeriod:6,addedRevision:currentHead.revision}}});
  await bad('transition cannot retain stale A/B plan by managed update',h.roster(pending,{room:2,action:'update',startPeriod:2}));
  await good('stale transition A/B plan may be cancelled safely',h.roster(pending,{room:2,action:'cancel'}));

  const dayPupil=unused[9],dayHead=await h.read('school/live'),oldStatuses=['present','late','early','absent','experience','unrecorded'];
  for(let period=1;period<=6;period++)await h.seed(`attendance/${first}|${dayPupil}|${period}`,{studentId:dayPupil,date:first,period,room:0,status:oldStatuses[period-1],note:period===6?'':`  preserve ${period}\n\t `,revision:dayHead.revision,updatedAt:stamp,updatedBy:'owner-test',actorName:'관리자'});
  await good('six-period whole day captures each previous status and exact note',h.day(dayPupil));
  const afterDay=await h.read('school/live');
  for(let period=1;period<=6;period++){
    const record=await h.read(`attendance/${first}|${dayPupil}|${period}`),marker=await h.read(`attendancePeriods/${first}|0|${period}`);
    assert.equal(record.status,'present');assert.equal(record.previousStatus,oldStatuses[period-1]);assert.equal(record.note,period===6?'':`  preserve ${period}\n\t `);assert.equal(record.previousNote,record.note);assert.equal(record.revision,afterDay.revision);assert.equal(marker.revision,record.revision);assert.equal(marker.count,1);
  }
  await bad('whole day cannot skip an already-present record',h.day(dayPupil,{skipRecords:[4]}));
  await bad('whole day cannot skip one count1 marker',h.day(dayPupil,{skipMarkers:[5]}));
  await bad('whole day cannot change a note',h.day(dayPupil,{mutateRecord:(d,p)=>{if(p===3)d.note=d.note.trim()}}));
  await bad('whole day cannot forge a prior status',h.day(dayPupil,{mutateRecord:(d,p)=>{if(p===2)d.previousStatus='experience'}}));
  await bad('whole day cannot forge a prior note',h.day(dayPupil,{mutateRecord:(d,p)=>{if(p===2)d.previousNote='forged'}}));
  await bad('whole day cannot mark one cell absent',h.day(dayPupil,{mutateRecord:(d,p)=>{if(p===2)d.status='absent'}}));
  await bad('whole day cannot change the target pupil',h.day(dayPupil,{mutateRecord:(d,p)=>{if(p===2)d.studentId=unused[10]}}));
  await bad('whole day cannot include an extra pupil',h.day(dayPupil,{extraStudent:unused[10]}));
  await bad('whole day marker cannot count2',h.day(dayPupil,{mutateMarker:(d,p)=>{if(p===3)d.count=2}}));
  await bad('whole day marker cannot reset',h.day(dayPupil,{mutateMarker:(d,p)=>{if(p===3)d.action='reset'}}));
  await bad('whole day marker cannot choose another pupil',h.day(dayPupil,{mutateMarker:(d,p)=>{if(p===3)d.firstStudentId=unused[10]}}));
  await bad('whole day event cannot reset',h.day(dayPupil,{mutateEvent:d=>{d.action='reset'}}));
  await bad('whole day event cannot claim seven periods on Monday',h.day(dayPupil,{mutateEvent:d=>{d.periods=7;d.rooms['7']=0}}));
  await bad('whole day event cannot omit a room',h.day(dayPupil,{mutateEvent:d=>{delete d.rooms['6']}}));
  await bad('whole day event cannot add an eighth room',h.day(dayPupil,{mutateEvent:d=>{d.rooms['8']=0}}));
  await bad('whole day event cannot use a room string',h.day(dayPupil,{mutateEvent:d=>{d.rooms['3']='0'}}));
  await bad('whole day event cannot alter its anchor',h.day(dayPupil,{mutateEvent:d=>{d.period=2}}));
  await bad('whole day event cannot alter its student anchor',h.day(dayPupil,{mutateEvent:d=>{d.firstStudentId=unused[10]}}));
  await bad('whole day event rejects extra fields',h.day(dayPupil,{mutateEvent:d=>{d.extra=true}}));
  await bad('whole day requires live head commit',h.day(dayPupil,{head:false}));
  await bad('whole day requires its history commit',h.day(dayPupil,{history:false}));
  await bad('whole day rejects excluded December11',h.day(dayPupil,{date:'2026-12-11'}));
  await bad('whole day rejects excluded December25',h.day(dayPupil,{date:'2026-12-25'}));
  await bad('whole day rejects an unknown pupil',h.day('missing'));
  const sevenPupil=unused[10];
  await good('seven-period current additional roster with maximal20-read path',h.roster(sevenPupil,{date:second,room:2,endPeriod:7}));
  await good('seven-period whole day saves all facts and markers atomically',h.day(sevenPupil,{date:second}));
  await bad('seven-period day cannot omit its seventh fact',h.day(sevenPupil,{date:second,skipRecords:[7]}));
  await bad('seven-period day cannot omit its seventh marker',h.day(sevenPupil,{date:second,skipMarkers:[7]}));
  await bad('seven-period day cannot mark its seventh fact absent',h.day(sevenPupil,{date:second,mutateRecord:(d,p)=>{if(p===7)d.status='absent'}}));
  await bad('seven-period event cannot claim only six periods',h.day(sevenPupil,{date:second,mutateEvent:d=>{d.periods=6;delete d.rooms['7']}}));
  await bad('day room resolution cannot move an active A/B pupil to0',h.day(sevenPupil,{date:second,rooms:{3:0}}));
  await good('transition whole day uses room0 in all seven periods',h.day(unused[0],{date:second}));
  await bad('transition whole day cannot use A/B in one period',h.day(unused[0],{date:second,rooms:{7:2}}));
  const mixed=unused[11],mixedHead=await h.read('school/live');
  for(const [period,room] of [[1,2],[2,0],[7,2]])await h.seed(`attendance/${second}|${mixed}|${period}`,{studentId:mixed,date:second,period,room,status:period===7?'unrecorded':'absent',note:period===7?'':'  mixed note  ',revision:mixedHead.revision,updatedAt:stamp,updatedBy:'owner-test',actorName:'관리자'});
  await good('whole day preserves mixed historical A/B and direct0 rooms',h.day(mixed,{date:second}));
  assert.equal((await h.read(`attendance/${second}|${mixed}|1`)).room,2);assert.equal((await h.read(`attendance/${second}|${mixed}|3`)).room,0);assert.equal((await h.read(`attendance/${second}|${mixed}|7`)).room,2);
  await bad('whole day cannot move an old historical A/B fact to0',h.day(mixed,{date:second,rooms:{1:0}}));

  await bad('anonymous attendance query',getDocs(collection(h.anonymous,'attendance')));
  await bad('anonymous room0 marker read',getDoc(doc(h.anonymous,`attendancePeriods/${first}|0|1`)));
  const old=await harness({legacyConfig:true});
  await good('bootstrap accepts absent transition map',old.bootstrap());
  await good('old config permits known nonmember direct cell',old.attendance([unused[6]],{status:'absent'}));
  await good('old config retains ordinary A/B saves',old.attendance([planned[0]],{room:1,kind:'attendance'}));
  await good('old config permits whole-day attendance without transition metadata',old.day(unused[7]));
  const shortDates=['2026-12-09','2026-12-16','2026-12-23'],short=await harness({shortDays:shortDates}),shortId=unused[15];
  await good('bootstrap four-period days retains all89 core assignments',short.bootstrap());
  const shortConfig=await short.read('school/config'),rawSchedule=await short.read('school/schedule');assert.equal(Object.keys(rawSchedule.assignments).length,89);assert.equal(Object.values(rawSchedule.counts).reduce((a,b)=>a+b,0),89);
  const retired=Object.fromEntries(Object.entries(rawSchedule.assignments).filter(([id])=>shortConfig.slots[id].period>shortConfig.days[shortConfig.slots[id].date]));assert.equal(Object.keys(retired).length,4);
  const canceledStamp=Timestamp.fromMillis(5),oldExtra={assignments:{'2026-12-23-1-5':'teacher05','2026-12-23-1-6':'teacher06'},counts:Object.fromEntries(short.state.teachers.map(t=>[t.id,['teacher05','teacher06'].includes(t.id)?1:0])),revision:0,updatedAt:canceledStamp,updatedBy:'owner-test',actorName:'관리자'};
  await short.seed('school/extraSchedule',oldExtra);
  const historical={studentId:shortId,date:shortDates[0],room:0,period:5,status:'absent',note:'synthetic canceled history',previousStatus:'present',previousNote:'',revision:0,updatedAt:canceledStamp,updatedBy:'owner-test',actorName:'관리자'};
  const historicalMarker={date:shortDates[0],room:0,period:5,revision:0,count:1,firstStudentId:shortId,undoable:true,action:'save',updatedAt:canceledStamp,updatedBy:'owner-test',actorName:'관리자'};
  await short.seed(`attendance/${shortDates[0]}|${shortId}|5`,historical);await short.seed(`attendancePeriods/${shortDates[0]}|0|5`,historicalMarker);
  for(const date of shortDates){
    await good('four-period whole-day attendance '+date,short.day(shortId,{date}));
    const current=await short.read('school/live'),log=await short.read('history/'+current.lastLog);assert.equal(log.periods,4);assert.deepEqual(Object.keys(log.rooms).sort(),['1','2','3','4']);
    await good('fourth-period direct attendance '+date,short.attendance([shortId],{date,period:4,status:'absent'}));
    for(const period of [5,6]){
      await bad('canceled individual attendance '+date+' period'+period,short.attendance([shortId],{date,period}));
      await bad('canceled A/B batch attendance '+date+' period'+period,short.attendance([planned[0]],{date,room:1,period,kind:'attendance'}));
    }
    await bad('four-period whole-day metadata cannot claim six '+date,short.day(shortId,{date,mutateEvent:d=>{d.periods=6;d.rooms['5']=0;d.rooms['6']=0}}));
  }
  assert.deepEqual(await short.read(`attendance/${shortDates[0]}|${shortId}|5`),historical);assert.deepEqual(await short.read(`attendancePeriods/${shortDates[0]}|0|5`),historicalMarker);
  await bad('four-period day cannot omit its head-proven fourth record',short.day(shortId,{date:shortDates[0],skipRecords:[4]}));
  await bad('four-period day cannot omit its history-proven third record',short.day(shortId,{date:shortDates[0],skipRecords:[3]}));
  await bad('four-period day cannot omit its fourth marker',short.day(shortId,{date:shortDates[0],skipMarkers:[4]}));
  await good('four-period additional roster bound is accepted',short.roster(unused[16],{date:shortDates[1],endPeriod:4}));
  await bad('four-period roster rejects canceled endPeriod5',short.roster(unused[17],{date:shortDates[1],endPeriod:5}));
  await bad('four-period managed range rejects canceled endPeriod6',short.roster(unused[16],{date:shortDates[1],endPeriod:6,action:'update'}));
  for(const period of [5,6])await bad('canceled extra duty remains frozen period'+period,short.coverage(shortDates[2],period,''));
  await good('nearby operating additional duty may be filled',short.coverage(shortDates[2],4,'teacher07'));
  await good('nearby operating additional duty may be changed',short.coverage(shortDates[2],4,'teacher08'));
  await good('nearby operating additional duty may be cleared',short.coverage(shortDates[2],4,''));
  assert.deepEqual((await short.read('school/extraSchedule')).assignments,oldExtra.assignments);
  assert.deepEqual((await short.read('school/extraSchedule')).counts,oldExtra.counts);
  const canceledId=Object.keys(retired)[0],canceledTeacher=rawSchedule.assignments[canceledId];
  const activePartner=Object.keys(rawSchedule.assignments).find(id=>shortConfig.slots[id].date>'2026-12-01'&&shortConfig.slots[id].period<=shortConfig.days[shortConfig.slots[id].date]&&rawSchedule.assignments[id]!==canceledTeacher&&shortConfig.allowed[id][canceledTeacher]&&shortConfig.allowed[canceledId][rawSchedule.assignments[id]]);
  assert.ok(activePartner);
  await bad('canceled core slot cannot be the direct swap anchor',short.schedule(canceledId,rawSchedule.assignments[activePartner],activePartner));
  await bad('active swap anchor cannot modify a canceled core counterpart',short.schedule(activePartner,canceledTeacher,canceledId));
  const december2='2026-12-02-1-5',december2Teacher=rawSchedule.assignments[december2],nearby=Object.keys(rawSchedule.assignments).find(id=>shortConfig.slots[id].date>'2026-12-01'&&shortConfig.slots[id].period<=shortConfig.days[shortConfig.slots[id].date]&&rawSchedule.assignments[id]!==december2Teacher&&shortConfig.allowed[id][december2Teacher]&&shortConfig.allowed[december2][rawSchedule.assignments[id]]);
  assert.ok(nearby);
  await good('December2 fifth period remains operating for a normal core swap',short.schedule(december2,rawSchedule.assignments[nearby],nearby));
  const afterCore=await short.read('school/schedule');assert.equal(Object.keys(afterCore.assignments).length,89);assert.equal(Object.values(afterCore.counts).reduce((a,b)=>a+b,0),89);for(const [id,teacher]of Object.entries(retired))assert.equal(afterCore.assignments[id],teacher);
  console.log(JSON.stringify({individualRulesChecks:checks,syntheticOnly:true,productionWrites:0}));
}finally{for(const h of harnesses)await h.env.cleanup()}
