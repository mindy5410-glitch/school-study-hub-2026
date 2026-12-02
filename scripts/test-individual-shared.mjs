// Real SDK / two-client regression against a local demo Enterprise emulator.
// Every school record and identity is synthetic; no production configuration.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
import {initializeTestEnvironment} from '@firebase/rules-unit-testing';
import {doc,getDoc,setDoc,writeBatch,serverTimestamp,Timestamp,setLogLevel} from 'firebase/firestore';
import {makeFixture} from './synthetic-fixture.mjs';

const out=path.resolve('.sites-runtime/test-individual-compiled/lib');await fs.mkdir(out,{recursive:true});
for(const name of ['domain','attendance-form','mutations','initial-data-digest','cloud-model','firebase-runtime','shared-client','teacher-access']){
  const source=await fs.readFile(`lib/${name}.ts`,'utf8');
  const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText.replace(/from '(\.\/[^']+)'/g,"from '$1.mjs'");
  await fs.writeFile(path.join(out,name+'.mjs'),compiled);
}
const load=name=>import(pathToFileURL(path.join(out,name+'.mjs')).href);
const domain=await load('domain'),cloud=await load('cloud-model'),{createSharedClient}=await load('shared-client');
globalThis.window={dispatchEvent(){}};setLogLevel('silent');
const rules=(await fs.readFile('rules/school.rules.template','utf8')).replaceAll('__OWNER_UID__','owner-test').replaceAll('__SHARED_UID__','shared-test');
const projectId='demo-individual-sdk-'+Date.now(),port=Number(process.env.FIRESTORE_EMULATOR_HOST?.split(':').pop()??process.env.RULES_TEST_PORT??8281);
const env=await initializeTestEnvironment({projectId,firestore:{host:'127.0.0.1',port,rules}});
const owner=env.authenticatedContext('owner-test',{email:'owner@example.test',email_verified:true,firebase:{sign_in_provider:'google.com'}}).firestore();
const passwordToken={auth_time:100,firebase:{sign_in_provider:'password'}},shared=env.authenticatedContext('shared-test',passwordToken).firestore();
const state=makeFixture(domain),date=state.days[0].date;
const unused=state.students.filter(s=>!state.participants.some(p=>p.studentId===s.id)).map(s=>s.id);
const planned=state.participants.filter(p=>p.date===date&&p.room===1).map(p=>p.studentId);
const transitionIds=[planned[0],unused[0]],plain=unused[1],staticId=planned.find(id=>!transitionIds.includes(id));
const oldPlans=state.participants.filter(p=>transitionIds.includes(p.studentId)).map(p=>({studentId:p.studentId,date:p.date,startPeriod:p.startPeriod??1,endPeriod:(p.leavePeriod??(state.days.find(d=>d.date===p.date).periods+1))-1}));
state.transitionStudentIds=transitionIds;state.transitionParticipants=structuredClone(oldPlans);
state.participants=state.participants.filter(p=>!transitionIds.includes(p.studentId));
const syntheticToken='e30.'+Buffer.from(JSON.stringify({auth_time:100,iat:100,exp:4102444800,firebase:{sign_in_provider:'password'}})).toString('base64url')+'.synthetic';
const ownerUser={uid:'owner-test',email:'owner@example.test'},sharedUser={uid:'shared-test',email:'shared@example.test',emailVerified:false,providerData:[{providerId:'password'}],getIdToken:async()=>syntheticToken};
const clients=[];let first,second,checks=0;
const read=async p=>(await getDoc(doc(owner,p))).data();
async function snapshot(client){const r=await client.request('/api/state');assert.equal(r.status,200,await r.clone().text());return r.json()}
async function waitRevision(client,revision){const until=Date.now()+12000;while(Date.now()<until){if(client.snapshot()?.revision>=revision)return client.snapshot();await new Promise(r=>setTimeout(r,25))}throw Error('Missing shared revision '+revision)}
async function post(client,body,expected=200){const s=await snapshot(client);const r=await client.request('/api/mutate',{method:'POST',body:JSON.stringify({baseRevision:s.revision,...body})});assert.equal(r.status,expected,await r.clone().text());return r}
async function sync(r){const s=await r.json();await Promise.all(clients.map(c=>waitRevision(c,s.revision)));return s}
const cell=(studentId,room,period,status,note='')=>({kind:'individual-attendance',date,studentId,room,period,status,note});
async function ok(label,fn){await fn();checks++;console.log('PASS '+label)}
async function verifyFourPeriodCalendar(){
  const dates=['2026-12-09','2026-12-16','2026-12-23'],raw=makeFixture(domain),tripStudent=unused[0],pupil=unused[2],additional=unused[3];
  raw.transitionStudentIds=[tripStudent];raw.transitionParticipants=[{studentId:tripStudent,date:dates[1],startPeriod:1,endPeriod:4}];
  const shortEnv=await initializeTestEnvironment({projectId:'demo-four-period-sdk-'+Date.now(),firestore:{host:'127.0.0.1',port,rules}});
  const shortOwner=shortEnv.authenticatedContext('owner-test',{email:'owner@example.test',email_verified:true,firebase:{sign_in_provider:'google.com'}}).firestore();
  const shortShared=shortEnv.authenticatedContext('shared-test',passwordToken).firestore(),shortClients=[];
  const readShort=async path=>(await getDoc(doc(shortOwner,path))).data();
  const syncShort=async response=>{const s=await response.json();await Promise.all(shortClients.map(c=>waitRevision(c,s.revision)));return s};
  let shortFirst,shortSecond,config,coreBefore,retired,extraBefore;
  const canceledFact={studentId:pupil,date:dates[0],period:5,room:0,status:'absent',note:'synthetic canceled fact',previousStatus:'present',previousNote:'',revision:0,updatedAt:Timestamp.fromMillis(1),updatedBy:'owner-test',actorName:'관리자'};
  const canceledMarker={date:dates[0],period:5,room:0,revision:0,count:1,firstStudentId:pupil,undoable:true,action:'save',updatedAt:Timestamp.fromMillis(1),updatedBy:'owner-test',actorName:'관리자'};
  try{
    await ok('four-period projection keeps89 raw core slots while hiding canceled core and extra slots',async()=>{
      const at=serverTimestamp(),batch=writeBatch(shortOwner);config=cloud.buildCloudConfig(raw,'owner-test',at);for(const date of dates)config.days[date]=4;
      batch.set(doc(shortOwner,'school/config'),config);batch.set(doc(shortOwner,'school/schedule'),cloud.cloudSchedule(raw,'owner-test',at));batch.set(doc(shortOwner,'school/live'),{revision:0,updatedAt:at,updatedBy:'owner-test',lastLog:''});batch.set(doc(shortOwner,'security/shared'),{enabled:true,validAfter:0,updatedAt:at,updatedBy:'owner-test'});await batch.commit();
      extraBefore={assignments:{'2026-12-23-1-5':'teacher05','2026-12-23-1-6':'teacher06'},counts:Object.fromEntries(raw.teachers.map(t=>[t.id,['teacher05','teacher06'].includes(t.id)?1:0])),revision:0,updatedAt:Timestamp.fromMillis(1),updatedBy:'owner-test',actorName:'관리자'};
      await shortEnv.withSecurityRulesDisabled(async context=>{const b=writeBatch(context.firestore());b.set(doc(context.firestore(),'school/extraSchedule'),extraBefore);b.set(doc(context.firestore(),`attendance/${dates[0]}|${pupil}|5`),canceledFact);b.set(doc(context.firestore(),`attendancePeriods/${dates[0]}|0|5`),canceledMarker);await b.commit()});
      coreBefore=await readShort('school/schedule');retired=Object.fromEntries(Object.entries(coreBefore.assignments).filter(([id])=>config.slots[id].period>config.days[config.slots[id].date]));assert.equal(Object.keys(coreBefore.assignments).length,89);assert.equal(Object.keys(retired).length,4);
      shortFirst=createSharedClient(shortOwner,{currentUser:ownerUser},ownerUser,'관리자',true,()=>{});shortSecond=createSharedClient(shortShared,{currentUser:sharedUser},sharedUser,'공용 접속',false,()=>{});shortClients.push(shortFirst,shortSecond);
      for(const c of shortClients){const s=await snapshot(c);for(const date of dates){assert.equal(s.state.days.find(d=>d.date===date).periods,4);assert.ok(!s.state.assignments.some(a=>a.date===date&&a.period>4))}assert.ok(s.state.assignments.some(a=>a.date==='2026-12-02'&&a.period===5));assert.equal(s.state.assignments.length,85)}
    });
    await ok('four-period actual SDK day requests save exactly1-4 on all three dates',async()=>{
      await syncShort(await post(shortSecond,{kind:'roster',action:'add',date:dates[2],room:1,studentId:additional,startPeriod:1,endPeriod:4}));
      for(const [date,studentId,room]of [[dates[0],pupil,0],[dates[1],tripStudent,0],[dates[2],additional,1]]){
        const s=await syncShort(await post(shortFirst,{kind:'day-attendance',date,studentId})),head=await readShort('school/live'),log=await readShort('history/'+head.lastLog);assert.equal(log.periods,4);assert.deepEqual(Object.keys(log.rooms).sort(),['1','2','3','4']);
        for(let period=1;period<=4;period++){const record=await readShort(`attendance/${date}|${studentId}|${period}`),marker=await readShort(`attendancePeriods/${date}|${room}|${period}`);assert.equal(record.status,'present');assert.equal(record.revision,s.revision);assert.equal(marker.revision,s.revision);assert.equal(marker.count,1)}
        for(const c of shortClients)for(let period=1;period<=4;period++)assert.equal(domain.getRecord(c.snapshot().state,studentId,date,period).status,'present');
      }
      assert.deepEqual(await readShort(`attendance/${dates[0]}|${pupil}|5`),canceledFact);assert.deepEqual(await readShort(`attendancePeriods/${dates[0]}|0|5`),canceledMarker);
    });
    await ok('four-period SDK rejects canceled attendance, range and coverage edits',async()=>{
      for(const date of dates)for(const period of [5,6])await post(shortSecond,{kind:'individual-attendance',date,studentId:pupil,room:0,period,status:'absent',note:''},400);
      await post(shortFirst,{kind:'roster',action:'add',date:dates[0],room:1,studentId:unused[5],startPeriod:1,endPeriod:5},400);
      for(const period of [5,6])await post(shortFirst,{kind:'coverage',date:dates[2],room:1,period,teacherId:''},400);
    });
    await ok('nearby active core swap and single edit preserve all retired slots and raw counts',async()=>{
      let s=await snapshot(shortFirst);const anchor=s.state.assignments.find(a=>a.id==='2026-12-02-1-5');assert.ok(anchor);
      const counterpart=s.state.assignments.find(a=>a.date>'2026-12-01'&&!a.extra&&a.teacherId!==anchor.teacherId&&config.allowed[a.id][anchor.teacherId]&&config.allowed[anchor.id][a.teacherId]);assert.ok(counterpart);
      await syncShort(await post(shortFirst,{kind:'schedule',assignmentId:anchor.id,teacherId:counterpart.teacherId,swapId:counterpart.id}));
      s=await snapshot(shortSecond);let transfer;
      for(const a of s.state.assignments.filter(a=>!a.extra)){for(const t of s.state.teachers){if(t.id===a.teacherId)continue;try{const proposed=domain.changedSchedule(s.state,a.id,t.id);if(!domain.scheduleErrors(s.state,proposed,{requireCoverage:false}).length){transfer={assignmentId:a.id,teacherId:t.id};break}}catch{}}if(transfer)break}
      assert.ok(transfer);await syncShort(await post(shortSecond,{kind:'schedule',...transfer}));
      const after=await readShort('school/schedule');assert.equal(Object.keys(after.assignments).length,89);assert.equal(Object.values(after.counts).reduce((a,b)=>a+b,0),89);for(const [id,teacher]of Object.entries(retired))assert.equal(after.assignments[id],teacher);
      const canceledId=Object.keys(retired)[0];await post(shortFirst,{kind:'schedule',assignmentId:canceledId,teacherId:'teacher13'},404);
      await post(shortFirst,{kind:'schedule',assignmentId:anchor.id,teacherId:retired[canceledId],swapId:canceledId},400);
    });
    await ok('active coverage rewrites retain both canceled extra assignments and their count contributions',async()=>{
      await syncShort(await post(shortSecond,{kind:'coverage',date:dates[2],room:1,period:4,teacherId:'teacher07'}));
      await syncShort(await post(shortFirst,{kind:'coverage',date:dates[2],room:1,period:4,teacherId:'teacher08'}));
      await syncShort(await post(shortSecond,{kind:'coverage',date:dates[2],room:1,period:4,teacherId:''}));
      const after=await readShort('school/extraSchedule');assert.deepEqual(after.assignments,extraBefore.assignments);assert.deepEqual(after.counts,extraBefore.counts);
      for(const c of shortClients)assert.ok(!c.snapshot().state.assignments.some(a=>a.date===dates[2]&&a.period>4));
    });
  }finally{for(const c of shortClients)c.dispose();await shortEnv.cleanup()}
}
try{
  await ok('bootstrap synthetic transition master and two real clients',async()=>{
    const at=serverTimestamp(),batch=writeBatch(owner);
    batch.set(doc(owner,'school/config'),cloud.buildCloudConfig(state,'owner-test',at));batch.set(doc(owner,'school/schedule'),cloud.cloudSchedule(state,'owner-test',at));
    batch.set(doc(owner,'school/live'),{revision:0,updatedAt:at,updatedBy:'owner-test',lastLog:''});
    batch.set(doc(owner,'security/shared'),{enabled:true,validAfter:0,updatedAt:at,updatedBy:'owner-test'});await batch.commit();
    first=createSharedClient(owner,{currentUser:ownerUser},ownerUser,'관리자',true,()=>{});
    second=createSharedClient(shared,{currentUser:sharedUser},sharedUser,'공용 접속',false,()=>{});clients.push(first,second);
    for(const c of clients){const s=await snapshot(c);assert.equal(s.revision,0);assert.deepEqual(s.state.transitionParticipants,oldPlans);for(const id of transitionIds)for(const room of [1,2])assert.ok(!domain.roomRoster(s.state,date,room).some(p=>p.id===id))}
    assert.equal(domain.expectedStatus(state,planned[0],date,1),'present');assert.equal(domain.expectedStatus(state,planned[0],date,5),'experience');
  });
  await ok('nonmember original cell writes room0 and broadcasts without A/B enrolment',async()=>{
    const s=await sync(await post(first,cell(plain,0,1,'present','synthetic original note')));
    for(const c of clients){const n=c.snapshot().state;assert.equal(domain.getRecord(n,plain,date,1).status,'present');for(const room of [1,2])assert.ok(!domain.roomRoster(n,date,room).some(p=>p.id===plain))}
    const raw=await read(`attendance/${date}|${plain}|1`),marker=await read(`attendancePeriods/${date}|0|1`),head=await read('school/live'),log=await read('history/'+head.lastLog);
    assert.equal(raw.room,0);assert.equal(raw.previousStatus,'unrecorded');assert.equal(marker.count,1);assert.equal(log.kind,'individual-attendance');assert.equal(log.studentId,plain);assert.equal(log.firstStudentId,plain);assert.equal(s.attendanceLocks[`${date}|${plain}`],undefined);
  });
  await ok('original A/B cell uses the same attendance source and period marker',async()=>{
    await sync(await post(second,{kind:'attendance',date,room:1,period:2,changes:[{studentId:staticId,status:'present',note:'synthetic A/B note'}]}));
    const s=await sync(await post(first,cell(staticId,1,2,'absent','synthetic original correction')));
    for(const c of clients){const n=c.snapshot().state;assert.ok(domain.roomRoster(n,date,1,2).some(p=>p.id===staticId));assert.equal(domain.getRecord(n,staticId,date,2).status,'absent')}
    const key=domain.periodKey(date,1,2),raw=await read(`attendance/${date}|${staticId}|2`);assert.equal(raw.previousStatus,'present');assert.equal(raw.previousNote,'synthetic A/B note');assert.equal(s.attendanceUndo[key].changes.length,1);
    await sync(await post(second,{kind:'attendance-undo',date,room:1,period:2,undoRevision:s.attendanceUndo[key].revision}));
    assert.equal(domain.getRecord(first.snapshot().state,staticId,date,2).status,'present');
  });
  await ok('transition cell uses room0 and preserves old field-trip plan',async()=>{
    await sync(await post(second,cell(planned[0],0,5,'present','synthetic transition attendance')));
    for(const c of clients){const n=c.snapshot().state;assert.equal(domain.getRecord(n,planned[0],date,5).room,0);assert.deepEqual(n.transitionParticipants,oldPlans);for(const room of [1,2])assert.ok(!domain.roomRoster(n,date,room,5).some(p=>p.id===planned[0]))}
    await post(first,cell(planned[0],1,5,'absent'),409);
    const current=await snapshot(first),r=await first.request('/api/mutate',{method:'POST',body:JSON.stringify({kind:'roster',action:'add',date,room:1,studentId:unused[0],startPeriod:1,endPeriod:6,baseRevision:current.revision})});assert.ok([400,422].includes(r.status),await r.text());
  });
  await ok('room0 reset retains raw capture and does not create A/B locks',async()=>{
    await sync(await post(second,cell(plain,0,1,null)));
    const key=domain.recordKey(date,plain,1),raw=await read('attendance/'+key);assert.equal(raw.status,'unrecorded');assert.equal(raw.previousStatus,'present');
    for(const c of clients){const s=c.snapshot();assert.equal(domain.getRecord(s.state,plain,date,1),undefined);assert.equal(s.attendanceRecordRooms[key],undefined);assert.equal(s.attendanceLocks[`${date}|${plain}`],undefined)}
  });
  await ok('a later A/B enrolment rehomes individual room0 facts through both save paths',async()=>{
    await sync(await post(first,cell(plain,0,3,'present','synthetic before enrolment')));
    await sync(await post(second,{kind:'roster',action:'add',date,room:2,studentId:plain,startPeriod:1,endPeriod:6}));
    await sync(await post(first,cell(plain,2,3,'absent','synthetic after enrolment')));
    await sync(await post(second,{kind:'attendance',date,room:2,period:1,changes:[{studentId:plain,status:'present',note:'synthetic batch rehome'}]}));
    assert.equal((await read(`attendance/${date}|${plain}|3`)).room,2);assert.equal((await read(`attendance/${date}|${plain}|3`)).previousStatus,'present');assert.equal((await read(`attendance/${date}|${plain}|1`)).room,2);
    await post(first,cell(plain,0,4,'present'),409);
  });
  await ok('cancelled original cells preserve historical A/B rooms including tombstones after reload',async()=>{
    await sync(await post(second,{kind:'roster-manage',action:'remove',date,room:2,studentId:plain,startPeriod:1,endPeriod:6}));
    await sync(await post(first,cell(plain,2,3,null)));
    const key=domain.recordKey(date,plain,3);for(const c of clients)assert.equal(c.snapshot().attendanceRecordRooms[key],2);
    const anotherDb=env.authenticatedContext('shared-test',passwordToken).firestore(),loaded=createSharedClient(anotherDb,{currentUser:sharedUser},sharedUser,'공용 접속',false,()=>{});clients.push(loaded);
    const s=await snapshot(loaded);assert.equal(domain.individualAttendanceRoom(s.state,plain,date,3,s.attendanceRecordRooms[key]),2);
    await sync(await post(loaded,cell(plain,2,3,'absent','synthetic historical correction')));
    assert.equal((await read('attendance/'+key)).previousStatus,'unrecorded');
  });
  await ok('new inactive period uses0 and never appears as a historical A/B period',async()=>{
    await sync(await post(second,cell(plain,0,4,'present','synthetic new original period')));
    for(const c of clients){const s=c.snapshot();assert.equal(domain.getRecord(s.state,plain,date,4).room,0);assert.ok(!domain.roomRoster(s.state,date,2,4).some(p=>p.id===plain));assert.equal(domain.individualAttendanceRoom(s.state,plain,date,4,s.attendanceRecordRooms[domain.recordKey(date,plain,4)]),0)}
  });
  await ok('concurrent original-cell saves preserve one commit and return409 to the other',async()=>{
    const s=await snapshot(first);await waitRevision(second,s.revision);
    const bodies=[{...cell(unused[0],0,2,'present'),baseRevision:s.revision},{...cell(unused[0],0,2,'absent'),baseRevision:s.revision}];
    const responses=await Promise.all([first,second].map((c,i)=>c.request('/api/mutate',{method:'POST',body:JSON.stringify(bodies[i])})));assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
    await Promise.all([waitRevision(first,s.revision+1),waitRevision(second,s.revision+1)]);assert.deepEqual(first.snapshot().state.attendance,second.snapshot().state.attendance);
  });
  await ok('one transition day request marks all six periods present without changing trip plans or notes',async()=>{
    const before=await snapshot(first),target=planned[0],others=Object.fromEntries(Object.entries(before.state.attendance).filter(([,r])=>r.studentId!==target));
    const s=await sync(await post(second,{kind:'day-attendance',date,studentId:target}));assert.equal(s.revision,before.revision+1);
    const head=await read('school/live'),log=await read('history/'+head.lastLog);assert.equal(log.kind,'day-attendance');assert.equal(log.periods,6);assert.equal(log.period,1);assert.deepEqual(log.rooms,Object.fromEntries(Array.from({length:6},(_,i)=>[String(i+1),0])));
    for(const c of clients){const n=c.snapshot().state;assert.deepEqual(n.transitionParticipants,oldPlans);assert.deepEqual(Object.fromEntries(Object.entries(n.attendance).filter(([,r])=>r.studentId!==target)),others);for(let p=1;p<=6;p++){const record=domain.getRecord(n,target,date,p);assert.equal(record.status,'present');assert.equal(record.room,0)}assert.equal(domain.getRecord(n,target,date,5).note,'synthetic transition attendance')}
    for(let p=1;p<=6;p++){const raw=await read(`attendance/${date}|${target}|${p}`),marker=await read(`attendancePeriods/${date}|0|${p}`);assert.equal(raw.revision,s.revision);assert.equal(marker.revision,s.revision);assert.equal(marker.count,1);assert.equal(marker.firstStudentId,target)}
  });
  await ok('one seven-period additional A/B day request preserves exact migrated note bytes and rehomes0',async()=>{
    const target=unused[4],day='2026-12-01',before=await snapshot(first),exactNote='  exact day note\n\t ';
    await env.withSecurityRulesDisabled(async context=>{await setDoc(doc(context.firestore(),`attendance/${day}|${target}|4`),{studentId:target,date:day,room:0,period:4,status:'late',note:exactNote,previousStatus:'absent',previousNote:'',revision:before.revision,updatedAt:Timestamp.fromMillis(1),updatedBy:'owner-test',actorName:'관리자'})});
    await sync(await post(second,{kind:'roster',action:'add',date:day,room:2,studentId:target,startPeriod:1,endPeriod:7}));
    const s=await sync(await post(first,{kind:'day-attendance',date:day,studentId:target}));
    for(let p=1;p<=7;p++){const raw=await read(`attendance/${day}|${target}|${p}`),marker=await read(`attendancePeriods/${day}|2|${p}`);assert.equal(raw.room,2);assert.equal(raw.status,'present');assert.equal(raw.revision,s.revision);assert.equal(marker.revision,s.revision);assert.equal(marker.count,1)}
    const prior=await read(`attendance/${day}|${target}|4`);assert.equal(prior.note,exactNote);assert.equal(prior.previousNote,exactNote);assert.equal(prior.previousStatus,'late');
    for(const c of clients){const n=c.snapshot().state;for(let p=1;p<=7;p++){assert.ok(domain.roomRoster(n,day,2,p).some(s=>s.id===target));assert.equal(domain.getRecord(n,target,day,p).status,'present')}}
  });
  await ok('one mixed historical A/B and original0 day request keeps each room and every note',async()=>{
    const before=await snapshot(first),notes=Object.fromEntries(Array.from({length:6},(_,i)=>[String(i+1),domain.getRecord(before.state,plain,date,i+1)?.note??'']));
    const s=await sync(await post(second,{kind:'day-attendance',date,studentId:plain})),expected={1:2,2:0,3:2,4:0,5:0,6:0};
    for(let p=1;p<=6;p++){const raw=await read(`attendance/${date}|${plain}|${p}`);assert.equal(raw.room,expected[p]);assert.equal(raw.status,'present');assert.equal(raw.note,notes[p]);assert.equal(raw.revision,s.revision)}
    for(const c of clients){const n=c.snapshot().state;assert.ok(domain.roomRoster(n,date,2,1).some(s=>s.id===plain));assert.ok(!domain.roomRoster(n,date,2,2).some(s=>s.id===plain));assert.ok(!domain.roomRoster(n,date,2,4).some(s=>s.id===plain))}
  });
  await ok('an A/B period undo after whole-day save restores only that period',async()=>{
    const before=await snapshot(second),scope=domain.periodKey(date,2,3),undo=before.attendanceUndo[scope];assert.ok(undo);
    await sync(await post(first,{kind:'attendance-undo',date,room:2,period:3,undoRevision:undo.revision}));
    for(const c of clients){const n=c.snapshot().state;assert.equal(domain.getRecord(n,plain,date,3).status,'absent');for(const p of [1,2,4,5,6])assert.equal(domain.getRecord(n,plain,date,p).status,'present')}
  });
  await ok('day-present and an inline edit cannot overwrite the same revision',async()=>{
    const s=await snapshot(first);await waitRevision(second,s.revision);const target=unused[0];
    const bodies=[{kind:'day-attendance',date,studentId:target,baseRevision:s.revision},{...cell(target,0,2,'absent'),baseRevision:s.revision}];
    const responses=await Promise.all([first,second].map((c,i)=>c.request('/api/mutate',{method:'POST',body:JSON.stringify(bodies[i])})));assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
    await Promise.all(clients.map(c=>waitRevision(c,s.revision+1)));for(const c of clients)assert.equal(c.snapshot().revision,s.revision+1);
    if(responses[0].status===200)for(let p=1;p<=6;p++)assert.equal(domain.getRecord(first.snapshot().state,target,date,p).status,'present');else assert.equal(domain.getRecord(first.snapshot().state,target,date,2).status,'absent');
    assert.deepEqual(first.snapshot().state.attendance,second.snapshot().state.attendance);
  });
  await ok('day-present rejects excluded school dates and unknown pupils',async()=>{
    for(const day of ['2026-12-11','2026-12-25'])await post(first,{kind:'day-attendance',date:day,studentId:unused[0]},400);
    await post(first,{kind:'day-attendance',date,studentId:'missing'},400);
  });
  await verifyFourPeriodCalendar();
  console.log(JSON.stringify({individualSdkGroups:checks,passed:true,fixture:'fully synthetic',productionWrites:0}));
}finally{for(const client of clients)client.dispose();await env.cleanup()}
