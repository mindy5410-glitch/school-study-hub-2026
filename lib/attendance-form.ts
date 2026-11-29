import {getRecord,roomRoster,sameAttendance,schoolServiceFor} from './domain';
import type {AttendanceChange,Room,SchoolState} from './types';

export const attendanceOptions=['present','absent'] as const;
export type AttendanceCheckStatus=typeof attendanceOptions[number];
export type AttendanceValue={status:AttendanceCheckStatus|null;note:string};
export type AttendanceDrafts=Record<string,AttendanceValue>;

export function attendanceInput(state:SchoolState,studentId:string,date:string,period:number):{status:AttendanceCheckStatus;note:string}{
  const record=getRecord(state,studentId,date,period);
  const status=record?.status??'absent';
  // This screen tracks presence only; the separate plan keeps field-trip dates.
  return {status:status==='absent'||status==='experience'?'absent':'present',note:record?.note??''};
}

export function attendanceChanges(state:SchoolState,date:string,room:Room,period:number,drafts:AttendanceDrafts={}):AttendanceChange[]{
  const changes:AttendanceChange[]=[];
  for(const student of roomRoster(state,date,room,period)){
    const value=drafts[student.id]??attendanceInput(state,student.id,date,period);
    if(!sameAttendance(getRecord(state,student.id,date,period),value))changes.push({studentId:student.id,...value});
  }
  return changes;
}

// A plan is a reminder to verify the pupil's location, never proof of presence.
export function schoolServiceAbsences(state:SchoolState,date:string,changes:AttendanceChange[]){
  const ids=new Set(changes.filter(change=>change.status==='absent').map(change=>change.studentId));
  return state.students.filter(student=>ids.has(student.id)&&schoolServiceFor(state,student.id,date));
}

// Use the full room roster so a search never narrows a whole-period reset.
export function attendanceResetChanges(state:SchoolState,date:string,room:Room,period:number):AttendanceChange[]{
  return roomRoster(state,date,room,period)
    .filter(student=>!!getRecord(state,student.id,date,period))
    .map(student=>({studentId:student.id,status:null,note:''}));
}
