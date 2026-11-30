import {useState} from 'react';
import {AlertCircle,Loader2,RotateCcw,Save} from 'lucide-react';
import type {AttendanceRoom,Snapshot} from '../../lib/types';
import {expectedStatus,getRecord,individualAttendanceRoom,isTransitionStudent,recordKey,schoolDate,STATUS} from '../../lib/domain';
import {attendanceInput} from '../../lib/attendance-form';
import {Modal} from './ui';

export interface IndividualAttendanceMutation {kind:'individual-attendance';date:string;studentId:string;period:number;room:AttendanceRoom;status:'present'|'absent'|null;note:string;baseRevision:number}
export interface IndividualAttendanceSelection {date:string;studentId:string;period:number}
export function IndividualAttendanceEditor({snapshot,selection,onClose,onSave}:{snapshot:Snapshot;selection:IndividualAttendanceSelection;onClose:()=>void;onSave:(change:IndividualAttendanceMutation)=>Promise<void>}){
  const {state}=snapshot,{date,studentId,period}=selection,student=state.students.find(s=>s.id===studentId)!;
  const record=getRecord(state,studentId,date,period),initial=record?attendanceInput(state,studentId,date,period).status:null;
  const [status,setStatus]=useState<'present'|'absent'|null>(initial),[note,setNote]=useState(record?.note??''),[saving,setSaving]=useState(false),[error,setError]=useState('');
  const changed=status!==initial||note.trim()!==(record?.note??''),planned=expectedStatus(state,studentId,date,period);
  const save=async()=>{
    if(saving||!changed)return;setSaving(true);setError('');
    try{await onSave({kind:'individual-attendance',...selection,room:individualAttendanceRoom(state,studentId,date,period,snapshot.attendanceRecordRooms?.[recordKey(date,studentId,period)]),status,note:status===null?'':note.trim(),baseRevision:snapshot.revision});}
    catch(e){setError(e instanceof Error?e.message:'출석 기록을 저장하지 못했습니다.');}finally{setSaving(false);}
  };
  return <Modal title="출결 수정" onClose={()=>{if(!saving)onClose();}} className="individual-attendance-modal">
    <div className="individual-student"><strong>{student.classNo}반 {student.number}번 {student.name}</strong>{isTransitionStudent(state,studentId)&&<span className="room-tag room-transition">전환3반</span>}</div>
    <p className="individual-context">{schoolDate(date,true)} · {period}교시</p>
    <p className="individual-plan">현재 기록: {record?STATUS[record.status].label:'미기록'} <span>예정: {planned==='experience'?'체험학습':'등교'}</span></p>
    <div className="individual-status" role="group" aria-label="출석 상태 선택">
      <button type="button" className={status==='present'?'selected present':''} aria-pressed={status==='present'} disabled={saving} onClick={()=>setStatus('present')}>출석</button>
      <button type="button" className={status==='absent'?'selected absent':''} aria-pressed={status==='absent'} disabled={saving} onClick={()=>setStatus('absent')}>결석</button>
    </div>
    <label className="field individual-note"><span>메모</span><textarea aria-label="출석 메모" rows={3} maxLength={300} disabled={saving||status===null} value={note} onChange={e=>setNote(e.target.value)}/></label>
    {record&&<button className="individual-reset" type="button" disabled={saving||status===null} onClick={()=>{setStatus(null);setNote('');}}><RotateCcw size={16}/>미기록으로 되돌리기</button>}
    {record&&status===null&&<p className="individual-plan">저장하면 이 교시의 기록과 메모가 미기록으로 바뀝니다.</p>}
    {error&&<div className="inline-alert error" role="alert"><AlertCircle size={17}/>{error}</div>}
    <div className="modal-actions"><button className="button secondary" disabled={saving} onClick={onClose}>취소</button><button className="button primary" disabled={saving||!changed} onClick={save}>{saving?<Loader2 size={17} className="spin"/>:<Save size={17}/>}저장</button></div>
  </Modal>;
}
