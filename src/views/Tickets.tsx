import { WorkView } from './Work';
/** The historical Tickets URL opens Work and keeps its project and ticket identity. */
export function TicketsView({selectedId,scopeParam,home=false}:{selectedId:string|null;scopeParam:string|null;home?:boolean}) {
  return <WorkView selectedId={selectedId} scopeParam={scopeParam} home={home}/>;
}
