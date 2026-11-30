export type Room = 1 | 2;
export type AttendanceRoom = Room | 0;
export type AttendanceStatus = 'present'|'late'|'early'|'absent'|'experience';
export interface Student {id:string;classNo:number;number:number;name:string;originalName:string}
export interface SchoolDay {date:string;weekday:string;periods:number}
export interface Participant {studentId:string;date:string;room:Room;leavePeriod:number|null;startPeriod?:number;historical?:boolean}
export interface AdditionalParticipant {studentId:string;date:string;room:Room;startPeriod:number;endPeriod:number;addedRevision:number}
export interface RosterDateEntry {date:string;room:Room;startPeriod:number;endPeriod:number}
export interface Teacher {id:string;name:string;minDuties:number;maxDuties:number|null;preferredDuties:number}
export interface Assignment {id:string;date:string;room:Room;period:number;teacherId:string;extra?:boolean}
export interface BlockedLesson {teacherId:string;weekday:string;period:number;grade:number;classNo:number;subject:string;sourceCell:string}
export interface AttendanceRecord {studentId:string;date:string;period:number;room?:AttendanceRoom;status:AttendanceStatus;note:string;updatedAt:string;updatedBy:string}
export interface TransitionParticipant {studentId:string;date:string;startPeriod:number;endPeriod:number}
export interface SchoolServicePlan {studentId:string;startDate:string;endDate:string}
export interface SchoolState {
  schemaVersion:number;students:Student[];days:SchoolDay[];participants:Participant[];teachers:Teacher[];
  assignments:Assignment[];blocked:BlockedLesson[];attendance:Record<string,AttendanceRecord>;additionalParticipants?:AdditionalParticipant[];schoolService?:SchoolServicePlan[];
  transitionStudentIds?:string[];transitionParticipants?:TransitionParticipant[];
  settings:{roomNames:Record<Room,string>;leaveStartPeriod:number;leaveStartTime:string;excludedTeachers:string[];sourceVersion:string;weeklyTimetableRepeats:boolean;wednesday56NoRegularLessons:boolean};
}
export interface HistoryEntry {id:string;revision:number;kind:string;actor:string;summary:string;created_at:string}
export interface AttendanceUndo {revision:number;changes:AttendanceChange[]}
export interface Snapshot {state:SchoolState;revision:number;updatedAt:string;history:HistoryEntry[];attendanceUndo?:Record<string,AttendanceUndo>;attendanceLocks?:Record<string,Room>;attendanceRecordRooms?:Record<string,Room>}
export interface AttendanceChange {studentId:string;status:AttendanceStatus|null;note:string}
export interface DayAttendanceChange extends AttendanceChange {period:number;room:AttendanceRoom;status:'present'}
