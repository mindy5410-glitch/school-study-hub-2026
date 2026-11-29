import type {SchoolServicePlan} from '../../lib/types';
import {schoolDate} from '../../lib/domain';

export function SchoolServiceNotice({plan,id}:{plan:SchoolServicePlan|undefined;id?:string}){
  if(!plan)return null;
  return <span id={id} className="school-service-note is-compact" title={`${schoolDate(plan.startDate)}~${schoolDate(plan.endDate)} 교내봉사`}><span className="school-service-badge">교내봉사</span></span>;
}
