import type {AttendanceRoom,SchoolState,Snapshot} from './types';
import {getRecord,individualAttendanceRoom,recordKey} from './domain';
import {attendanceInput} from './attendance-form';

export interface IndividualAttendanceSelection {date:string;studentId:string;period:number}
export interface IndividualAttendanceMutation extends IndividualAttendanceSelection {kind:'individual-attendance';room:AttendanceRoom;status:'present'|'absent'|null;note:string;baseRevision:number}
export interface DayAttendanceMutation {kind:'day-attendance';date:string;studentId:string;baseRevision:number}
export interface OriginalAttendancePending {date:string;studentId:string;period?:number;day?:boolean}
export function toggleAttendanceMutation(snapshot:Snapshot,selection:IndividualAttendanceSelection):IndividualAttendanceMutation{
  const {date,studentId,period}=selection,{state}=snapshot;
  return {kind:'individual-attendance',...selection,room:individualAttendanceRoom(state,studentId,date,period,snapshot.attendanceRecordRooms?.[recordKey(date,studentId,period)]),
    status:attendanceInput(state,studentId,date,period).status==='present'?'absent':'present',note:getRecord(state,studentId,date,period)?.note??'',baseRevision:snapshot.revision};
}
export function dayIsPresent(state:SchoolState,studentId:string,date:string){
  const day=state.days.find(d=>d.date===date);
  return !!day&&Array.from({length:day.periods},(_,i)=>getRecord(state,studentId,date,i+1)?.status==='present').every(Boolean);
}
