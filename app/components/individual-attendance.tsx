import {useState} from 'react';
import {AlertCircle,Loader2,RotateCcw,Save} from 'lucide-react';
import type {Snapshot} from '../../lib/types';
import {getRecord,individualAttendanceRoom,recordKey,STATUS} from '../../lib/domain';
import {attendanceInput} from '../../lib/attendance-form';
import type {IndividualAttendanceMutation,IndividualAttendanceSelection} from '../../lib/individual-attendance';

export function InlineAttendanceDetails({snapshot,selection,onClose,onPeriod,onSave,busy=false}:{snapshot:Snapshot;selection:IndividualAttendanceSelection;onClose:()=>void;onPeriod:(period:number)=>void;onSave:(change:IndividualAttendanceMutation)=>Promise<void>;busy?:boolean}){
  const {state}=snapshot,{date,studentId,period}=selection,student=state.students.find(s=>s.id===studentId)!;
  const record=getRecord(state,studentId,date,period),status=record?attendanceInput(state,studentId,date,period).status:null;
  const [note,setNote]=useState(record?.note??''),[saving,setSaving]=useState(false),[error,setError]=useState('');
  const changed=note.trim()!==(record?.note??''),disabled=busy||saving,day=state.days.find(d=>d.date===date)!;
  const save=async(reset=false)=>{
    if(disabled||!record||!reset&&!changed)return;setSaving(true);setError('');
    try{await onSave({kind:'individual-attendance',...selection,room:individualAttendanceRoom(state,studentId,date,period,snapshot.attendanceRecordRooms?.[recordKey(date,studentId,period)]),status:reset?null:status,note:reset?'':note.trim(),baseRevision:snapshot.revision});}
    catch(e){setError(e instanceof Error?e.message:'출석 기록을 저장하지 못했습니다.');}finally{setSaving(false);}
  };
  return <section className="inline-attendance-details" aria-label={`${student.name} 메모와 기록 초기화`}>
    <div className="inline-attendance-heading"><strong>{student.name} 메모</strong><button className="button secondary compact" disabled={disabled} onClick={onClose}>접기</button></div>
    <div className="inline-note-periods" role="group" aria-label="메모 교시 선택">{Array.from({length:day.periods},(_,i)=><button key={i} type="button" className={period===i+1?'selected':''} aria-pressed={period===i+1} disabled={disabled} onClick={()=>onPeriod(i+1)}>{i+1}교시</button>)}</div>
    <p className="individual-plan">{period}교시 기록: {record?STATUS[record.status].label:'미기록'}</p>
    <label className="field individual-note"><span>메모</span><textarea aria-label={`${student.name} ${period}교시 메모`} rows={2} maxLength={300} disabled={disabled||status===null} value={note} onChange={e=>setNote(e.target.value)}/></label>
    {!record&&<p className="individual-plan">교시 칸에서 출석·결석을 기록한 뒤 메모를 입력할 수 있습니다.</p>}
    {error&&<div className="inline-alert error" role="alert"><AlertCircle size={17}/>{error}</div>}
    <div className="inline-note-actions"><button className="button secondary compact" disabled={disabled||!record} onClick={()=>{void save(true);}}><RotateCcw size={16}/>미기록으로</button><button className="button primary compact" disabled={disabled||!record||!changed} onClick={()=>{void save();}}>{saving?<Loader2 size={16} className="spin"/>:<Save size={16}/>}메모 저장</button></div>
  </section>;
}
