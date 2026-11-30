'use client';
import {Fragment} from 'react';
import {Check,Loader2,Search} from 'lucide-react';
import type {Snapshot} from '../../lib/types';
import {dayParticipants,expectedStatus,getRecord,isTransitionStudent,roomLabel,schoolServiceFor,STATUS} from '../../lib/domain';
import {DatePicker,EmptyState} from './ui';
import {SchoolServiceNotice} from './school-service-notice';
import {InlineAttendanceDetails} from './individual-attendance';
import {dayIsPresent,type IndividualAttendanceMutation,type IndividualAttendanceSelection,type OriginalAttendancePending} from '../../lib/individual-attendance';
import {attendanceInput} from '../../lib/attendance-form';

export function OriginalView({snapshot,date,onDate,classNo,onClass,search,onSearch,onToggleRecord,onSetDayPresent,recordEdit,onRecordDetails,onSaveRecord,pending,busy=false,transition=false}:{snapshot:Snapshot;date:string;onDate:(d:string)=>void;classNo:number;onClass:(c:number)=>void;search:string;onSearch:(v:string)=>void;onToggleRecord:(selection:IndividualAttendanceSelection)=>void;onSetDayPresent:(studentId:string)=>void;recordEdit:IndividualAttendanceSelection|null;onRecordDetails:(selection:IndividualAttendanceSelection|null)=>void;onSaveRecord:(change:IndividualAttendanceMutation)=>Promise<void>;pending:OriginalAttendancePending|null;busy?:boolean;transition?:boolean}){
  const {state}=snapshot,day=state.days.find(d=>d.date===date)!;
  const members=state.students.filter(s=>transition?isTransitionStudent(state,s.id):classNo===0||s.classNo===classNo).sort((a,b)=>a.classNo-b.classNo||a.number-b.number);
  const students=members.filter(s=>`${s.classNo}반 ${s.number}번 ${s.name} ${s.originalName}`.toLowerCase().includes(search.toLowerCase()));
  const participants=dayParticipants(state,date).filter(p=>members.some(s=>s.id===p.studentId));
  return <>
    <section className="panel roster-panel"><div className="panel-toolbar"><DatePicker days={state.days} date={date} onChange={onDate} disabled={busy}/>{!transition&&<label className="field inline"><span>원반 선택</span><select value={classNo} disabled={busy} onChange={e=>onClass(Number(e.target.value))}><option value={0}>전체 원반</option>{Array.from({length:13},(_,i)=><option key={i} value={i+1}>원반 {i+1}반</option>)}</select></label>}<div className="toolbar-right"><label className="search-box"><Search size={16}/><input aria-label={transition?'전환3반 학생 검색':'원반 출석부 학생 검색'} placeholder="학생 이름 검색" value={search} onChange={e=>onSearch(e.target.value)}/></label></div></div>
      <div className="table-caption"><p><strong>{transition?'전환3반':classNo?`원반 ${classNo}반`:'전체 원반'} 출석부</strong>{transition&&<span className="attendance-total">{members.length}명</span>}</p></div>
      {!students.length?<EmptyState title="검색한 학생이 없습니다"/>:<div className="table-scroll roster-scroll"><table className="original-table original-toggle-table"><thead><tr><th scope="col">원반</th><th scope="col">번호</th><th scope="col">학생</th><th scope="col">하루 출석</th><th scope="col">선택일 관리반</th>{Array.from({length:7},(_,i)=><th scope="col" key={i}>{i+1}교시</th>)}</tr></thead><tbody>{students.map(s=>{
        const participant=participants.find(p=>p.studentId===s.id),service=schoolServiceFor(state,s.id,date),inTransition=isTransitionStudent(state,s.id);
        const direct=Object.values(state.attendance).some(r=>r.studentId===s.id&&r.date===date&&r.room===0);
        const allPresent=dayIsPresent(state,s.id,date),studentPending=pending?.date===date&&pending.studentId===s.id,detailsOpen=recordEdit?.date===date&&recordEdit.studentId===s.id;
        return <Fragment key={s.id}><tr className="original-student-row"><td><span className="class-pill">{s.classNo}반</span></td><td>{s.number}</td><th scope="row" className="student-name" title={s.originalName}><span>{s.name}</span><SchoolServiceNotice plan={service}/><small className="original-mobile-origin">{s.classNo}반 {s.number}번</small></th><td className="original-row-actions"><button className={`day-present-button ${allPresent?'complete':''}`} disabled={busy||allPresent} aria-label={`${s.name} 하루 전체 출석`} title={`선택일의 ${day.periods}개 교시를 모두 출석으로 저장`} aria-busy={!!studentPending&&!!pending?.day} onClick={()=>onSetDayPresent(s.id)}>{studentPending&&pending?.day?<Loader2 size={15} className="spin"/>:allPresent?<Check size={15}/>:null}{studentPending&&pending?.day?'저장 중':allPresent?'전체 출석됨':'하루 전체 출석'}</button><button className="original-details-button" disabled={busy} aria-expanded={detailsOpen} aria-label={`${s.name} 메모·초기화`} onClick={()=>onRecordDetails(detailsOpen?null:{date,studentId:s.id,period:1})}>메모·초기화</button></td><td>{inTransition?<span className="room-tag room-transition">전환3반</span>:participant?<span className={`room-tag room-${participant.room}`}>{roomLabel(participant.room)} ({participant.room+2}반){participant.historical?' · 일정 취소':''}</span>:<span className="subtle">{direct?'원반':'체험학습'}</span>}</td>{Array.from({length:7},(_,i)=>{
          const p=i+1;if(p>day.periods)return <td className="no-class" key={p}>—</td>;
          const r=getRecord(state,s.id,date,p),planned=expectedStatus(state,s.id,date,p),tone=r?STATUS[r.status].tone:planned==='experience'?'planned':'unrecorded';
          const content=<span className={`mini-status ${tone}`}>{r?STATUS[r.status].short:planned==='experience'?'체험예정':'미기록'}</span>;
          const next=attendanceInput(state,s.id,date,p).status==='present'?'결석':'출석',cellPending=!!studentPending&&(pending?.day||pending?.period===p);
          return <td key={p}><button className="record-link original-record-edit" disabled={busy} aria-busy={cellPending} title={r?.note||`${next}으로 변경하고 바로 저장`} aria-label={`${s.name} ${p}교시 ${r?STATUS[r.status].short:planned==='experience'?'체험예정':'미기록'}, ${next}으로 변경`} onClick={()=>onToggleRecord({date,studentId:s.id,period:p})}>{content}{cellPending&&<Loader2 size={14} className="spin"/>}</button></td>;
        })}</tr>{detailsOpen&&<tr className="original-details-row"><td colSpan={12}><InlineAttendanceDetails key={`${date}|${s.id}|${recordEdit.period}`} snapshot={snapshot} selection={recordEdit} onClose={()=>onRecordDetails(null)} onPeriod={p=>onRecordDetails({date,studentId:s.id,period:p})} onSave={onSaveRecord} busy={busy}/></td></tr>}</Fragment>;
      })}</tbody></table></div>}
    </section>
  </>;
}
