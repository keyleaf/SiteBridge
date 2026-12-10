// Serialized hook contracts cross the sandbox boundary; browser objects stay local.
export const hookGuidance = '工具可独立配置 hooks:{beforeRequest:{code,timeoutMs},afterResponse:{code,timeoutMs}}，每项可省略。请求前 code 定义 async function beforeRequest(request,context)，request 含完整 url、method、Headers 类型 headers、已序列化的字符串或 null body、timeoutMs；修改后必须返回 request。context.arguments 是业务参数；context.cookies.get(name) 返回匹配当前请求 URL 的本站 Cookie 字符串或 null（需全局 cookies 可选权限）；context.storage.get(area,key) 读取本站 localStorage/sessionStorage 字符串或 null，需要打开本站页面。不得写入真实凭据或依赖其他工具规则。响应后 code 定义 async function afterResponse(response,context)，response 为 Fetch 风格 Response，含 status、ok、headers、text()/json()，context.request 为最终请求快照；context.parseHTML 可解析 HTML。返回有效 JSON 业务结果，替代 response.fields/equals 等转换；无响应后钩子则沿用原响应处理。HTTP 4xx/5xx 也进入响应后钩子，网络失败不进入。钩子仅适用于 API 模式，脚本模式禁止 hooks。脚本可调用 ctx.download({url,method?,headers?,body?,filename?}) 下载本站文件，GET/POST，body 已序列化，filename 不含目录；返回 downloadId，随后用 get_download_status 查询本地路径；简单下载优先 response.format:file，可使用 beforeRequest，不能配置 afterResponse。脚本 main(input,ctx) 自行编排，可使用 ctx.cookies.get(name,path?)、ctx.storage.get(area,key)，按需调用 ctx.request({path,method,query,body,contentType,headers})；headers 为字符串值对象。ctx.request 始终返回 status、ok、headers、contentType、body（文本），HTTP错误由脚本检查 ok，不自动转换响应。读取 Cookie 的 path 默认为站点根路径；可传相对本站路径按其匹配 Cookie。脚本可只计算而不发送请求。钩子没有 ctx.request/fetch 网络能力。读取失败不能默认当作未登录；Cookie 权限缺失提示前往设置授权。失败读取 error.code/phase/outcome，HOOK_BEFORE_FAILED 未发送，HOOK_AFTER_FAILED 请求已完成但处理失败，不自动重试修改。不要为未观察到的认证机制猜测钩子。';
export const hookSchemaJSON = {
  type:'object', additionalProperties:false,
  properties:Object.fromEntries(['beforeRequest','afterResponse'].map(name=>[name,{
    type:'object',additionalProperties:false,required:['code'],properties:{
      code:{type:'string',minLength:1,maxLength:60000,description:name==='beforeRequest'?'定义 async function beforeRequest(request, context)，返回最终 request':'定义 async function afterResponse(response, context)，返回 JSON 业务结果'},
      timeoutMs:{type:'integer',minimum:100,maximum:12000,default:10000},
    },
  }])),
};

export const hookToolGuidance = "可选 hooks.beforeRequest/afterResponse 随每个工具独立保存（code、timeoutMs）。定义 beforeRequest(request,context) 返回最终请求，或 afterResponse(response,context) 返回 JSON；context.cookies.get(name)、storage.get(area,key) 提供本站动态读取。钩子仅用于 API 模式。脚本不配置 hooks，自行通过 ctx.cookies/ctx.storage/ctx.request 处理，ctx.request 固定返回 status、ok、headers、contentType、body。详情和示例按需读取 get_site_context sections:[templates]；认证遗漏可通过 update_site_tool 补充，不自动重试修改。";
