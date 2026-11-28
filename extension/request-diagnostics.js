// Short-lived request diagnostics only. No headers, bodies or credentials are
// retained, and observations never change or retry a network request.
export function createRequestDiagnostics(now=Date.now) {
  const traces=new Set();
  const cleanup=()=>{for(const trace of traces)if(now()-trace.startedAt>20000)traces.delete(trace);};
  return {
    begin({url,method,mode,tabId,initiator}) {
      cleanup();
      if(traces.size>=16)return {finish:()=>undefined};
      const trace={url,method,mode,tabId,initiator,startedAt:now(),matches:new Map()};traces.add(trace);
      return {finish(){
        traces.delete(trace);
        return trace.matches.size?{correlation:'url_method_execution_context',ambiguous:trace.matches.size>1,matches:[...trace.matches.values()]}:undefined;
      }};
    },
    observe(stage,details) {
      cleanup();
      for(const trace of traces) {
        if(details.url!==trace.url||details.method!==trace.method||details.timeStamp<trace.startedAt)continue;
        if(trace.mode==='page') {if(details.tabId!==trace.tabId||details.frameId!==0)continue;}
        else if(details.tabId!==-1||!trace.initiator||details.initiator!==trace.initiator)continue;
        let match=trace.matches.get(details.requestId);
        if(!match) {
          if(trace.matches.size>=8)continue;
          match={requestId:details.requestId};trace.matches.set(details.requestId,match);
        }
        if(stage==='error')match.error=details.error;
        if(stage==='redirect')match.redirectObserved=true;
        if(Number.isInteger(details.statusCode))match.httpStatus=details.statusCode;
      }
    },
  };
}
export const requestDiagnostics=createRequestDiagnostics();
