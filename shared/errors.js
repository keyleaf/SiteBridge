export class BridgeError extends Error {
  constructor(code,message,details={}) {super(message);this.name="BridgeError";this.code=code;this.details=details;}
}
export function errorInfo(error) {
  if(error?.name==="ZodError") return {code:"INVALID_ARGUMENTS",message:"工具参数不符合定义",phase:"validation",outcome:"not_executed",fields:(error.issues||[]).slice(0,5).map(item=>item.path.join(".")),nextAction:"修正参数后再提交"};
  if(error instanceof BridgeError) return {code:error.code,message:error.message,phase:error.details.phase||"unknown",outcome:error.details.outcome||"unknown",...(Number.isInteger(error.details.httpStatus)?{httpStatus:error.details.httpStatus}:{}),...(error.details.issues?{issues:error.details.issues}:{}),...(error.details.diagnostics?{diagnostics:error.details.diagnostics}:{}),...(error.details.failureScope?{failureScope:error.details.failureScope}:{}),...(error.details.nextAction?{nextAction:error.details.nextAction}:{})};
  return {code:"TOOL_ERROR",message:error?.message||"工具执行失败",phase:"unknown",outcome:"unknown",nextAction:"根据现有错误排查；不能推断为未登录或仍在等待"};
}
export function executionResult(data) {
  if(!data) throw new BridgeError("EMPTY_EXECUTION_RESULT","执行未返回结果");
  if(data.error) throw new BridgeError(data.errorCode||"EXECUTION_FAILED",data.error,{phase:data.phase||"execution",httpStatus:data.httpStatus,outcome:data.outcome||"unknown",nextAction:data.nextAction,diagnostics:data.diagnostics});
  return data.result;
}

export function classifyRequestFailure(error) {
  if(!(error instanceof BridgeError)||error.code!=='REQUEST_FAILED'||error.details.phase!=='network')return error;
  const diagnostics=error.details.diagnostics,network=diagnostics?.browserNetwork;
  if(network?.ambiguous!==false||network.matches?.length!==1)return error;
  const browserError=network.matches[0].error;
  if(typeof browserError!=='string'||!/^net::ERR_CERT_[A-Z_]+$/.test(browserError))return error;
  let origin;
  try {origin=new URL(diagnostics.request.url).origin;}catch{return error;}
  error.code='TLS_CERTIFICATE_ERROR';
  error.message='浏览器拒绝了站点的 TLS 证书：'+browserError;
  error.details.phase='tls';
  error.details.failureScope={kind:'origin',origin,executionContext:diagnostics.executionContext,...(diagnostics.tabId===undefined?{}:{tabId:diagnostics.tabId})};
  error.details.nextAction='本轮停止对同一 origin、同一执行环境换路径探测，核对证书信任、有效期和主机名；用户处理后可明确重试。不自动跳过证书校验，不永久封禁。此错误不能用来判断账号是否登录。';
  return error;
}
