import type {SchoolServicePlan} from '../../lib/types';
import {schoolDate} from '../../lib/domain';

export function SchoolServiceNotice({plan,id,compact=false}:{plan:SchoolServicePlan|undefined;id?:string;compact?:boolean}){
  if(!plan)return null;
  if(compact)return <span id={id} className="school-service-note is-compact" title={`${schoolDate(plan.startDate)}~${schoolDate(plan.endDate)} 교내봉사`}><span className="school-service-badge">교내봉사</span></span>;
  const description=`${schoolDate(plan.startDate)}~${schoolDate(plan.endDate)} 교내봉사 대상입니다. 봉사 장소에 있을 수 있으니 담당 교사에게 등교 여부를 확인한 뒤 출석 또는 결석을 기록해 주세요.`;
  return <div id={id} className="school-service-note" role="note" title={description} aria-label={description}><span className="school-service-badge">교내봉사</span><small>출결 전 확인</small></div>;
}
