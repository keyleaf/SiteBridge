import { githubOAuthClientId } from './github-oauth-config.js';
const KEY='githubDeviceAuthorization';
const validClient=value=>typeof value==='string'&&/^[A-Za-z0-9._-]{10,100}$/.test(value);
export function createGitHubOAuth(api,{fetcher=fetch,now=Date.now,clientId=githubOAuthClientId}={}) {
  let activeRequest;
  const read=async()=>((await api.storage.session?.get(KEY))?.[KEY]);
  const current=async attemptId=>(await read())?.attemptId===attemptId;
  async function configuredClient(){return clientId;}
  async function cancel(){activeRequest?.abort();await api.storage.session?.remove?.(KEY);}
  async function request(path,parameters){
    const controller=new AbortController();activeRequest=controller;const timeout=setTimeout(()=>controller.abort('timeout'),20000);
    try{
      const response=await fetcher('https://github.com'+path,{method:'POST',headers:{Accept:'application/json','Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(parameters).toString(),redirect:'error',signal:controller.signal});
      if(!response.ok)throw new Error('GitHub 授权请求失败（HTTP '+response.status+'）');
      const reader=response.body?.getReader();if(!reader)throw new Error('GitHub 授权响应为空');const decoder=new TextDecoder();let size=0,text='';
      while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>32768){await reader.cancel();throw new Error('GitHub 授权响应过大');}text+=decoder.decode(value,{stream:true});}text+=decoder.decode();
      return JSON.parse(text);
    }catch(error){if(controller.signal.aborted)throw new Error(controller.signal.reason==='timeout'?'GitHub 授权请求超时，请重试':'GitHub 授权已取消');throw error;}
    finally{clearTimeout(timeout);if(activeRequest===controller)activeRequest=undefined;}
  }
  function publicPending(pending){return {attemptId:pending.attemptId,userCode:pending.userCode,verificationUri:pending.verificationUri,expiresAt:pending.expiresAt,nextPollAt:pending.nextPollAt};}
  async function status(){let pending=await read();if(pending&&pending.expiresAt<=now()){await cancel();pending=undefined;}return {configured:validClient(await configuredClient()),pending:pending?publicPending(pending):null};}
  async function start(){
    const id=await configuredClient();if(!validClient(id))throw new Error('OAuth 应用尚未配置 Client ID');
    await cancel();const attemptId=crypto.randomUUID();
    // Store the attempt before the request so cancellation cannot later resurrect it.
    await api.storage.session.set({[KEY]:{attemptId,expiresAt:now()+60000}});
    try{
      const result=await request('/login/device/code',{client_id:id,scope:'gist'});
      if(!await current(attemptId))throw new Error('GitHub 授权已取消');
      if(result.error)throw authorizationError(result.error);
      if(typeof result.device_code!=='string'||!result.device_code||result.device_code.length>512||!/^[-A-Z0-9]{5,32}$/.test(result.user_code||'')||!Number.isFinite(result.expires_in)||result.expires_in<=0)throw new Error('GitHub 授权响应无效');
      const uri=new URL(result.verification_uri);if(uri.origin!=='https://github.com'||uri.pathname!=='/login/device'||uri.search||uri.hash||uri.username||uri.password)throw new Error('GitHub 授权地址无效');
      const interval=Math.max(5,Number(result.interval)||5)*1000,pending={attemptId,clientId:id,deviceCode:result.device_code,userCode:result.user_code,verificationUri:uri.href,expiresAt:now()+Math.min(result.expires_in,900)*1000,interval,nextPollAt:now()+interval};
      await api.storage.session.set({[KEY]:pending});
      try{await api.tabs.create({url:uri.href,active:true});}catch{/* The settings page also provides an explicit link. */}
      return publicPending(pending);
    }catch(error){if(await current(attemptId))await cancel();throw error;}
  }
  async function poll(attemptId){
    const pending=await read();if(!pending||pending.attemptId!==attemptId)throw new Error('GitHub 授权已取消或失效');
    if(pending.expiresAt<=now()){await cancel();throw new Error('GitHub 授权已过期，请重新连接');}
    if(now()<pending.nextPollAt)return {pending:publicPending(pending)};
    // Persist the next allowed poll before networking, including across Worker restarts.
    pending.nextPollAt=now()+pending.interval;await api.storage.session.set({[KEY]:pending});
    const result=await request('/login/oauth/access_token',{client_id:pending.clientId,device_code:pending.deviceCode,grant_type:'urn:ietf:params:oauth:grant-type:device_code'});
    if(!await current(attemptId))throw new Error('GitHub 授权已取消');
    if(['authorization_pending','slow_down'].includes(result.error)){
      if(result.error==='slow_down')pending.interval=Math.max(pending.interval+5000,(Number(result.interval)||0)*1000);
      pending.nextPollAt=now()+pending.interval;await api.storage.session.set({[KEY]:pending});return {pending:publicPending(pending)};
    }
    if(result.error){await cancel();throw authorizationError(result.error);}
    if(typeof result.access_token!=='string'||!result.access_token||result.access_token.length>4096||/[\r\n]/.test(result.access_token)){await cancel();throw new Error('GitHub 授权响应无效');}
    const scopes=String(result.scope||'').split(/[ ,]+/);if(!scopes.includes('gist')){await cancel();throw new Error('未授予 Gist 访问权限，请重新授权');}
    return {...credentials(result,pending.clientId,now()),attemptId};
  }
  async function refresh(state){
    if(!state.refreshToken||state.refreshExpiresAt&&state.refreshExpiresAt<=now())throw new Error('GitHub 授权已过期，请重新连接');
    if(!validClient(state.oauthClientId))throw new Error('OAuth 应用 Client ID 无效');
    const result=await request('/login/oauth/access_token',{client_id:state.oauthClientId,grant_type:'refresh_token',refresh_token:state.refreshToken});
    if(result.error)throw new Error('GitHub 授权已过期，请重新连接');
    if(result.scope&&!String(result.scope).split(/[ ,]+/).includes('gist'))throw new Error('未授予 Gist 访问权限，请重新授权');
    return credentials(result,state.oauthClientId,now());
  }
  return {status,start,poll,cancel,current,refresh};
}
function authorizationError(code){
  const messages={access_denied:'GitHub 授权已拒绝',expired_token:'GitHub 授权已过期，请重新连接',device_flow_disabled:'OAuth 应用尚未开启 Device Flow',incorrect_client_credentials:'OAuth 应用 Client ID 无效',incorrect_device_code:'GitHub 授权已取消或失效'};
  return new Error(messages[code]||'GitHub 授权失败，请重新连接');
}

function credentials(result,clientId,now){
  if(typeof result.access_token!=='string'||!result.access_token||result.access_token.length>4096||/[\r\n]/.test(result.access_token))throw new Error('GitHub 授权响应无效');
  const value={token:result.access_token,oauthClientId:clientId};
  if(result.expires_in!==undefined){if(!Number.isFinite(result.expires_in)||result.expires_in<=0)throw new Error('GitHub 授权响应无效');value.tokenExpiresAt=now+result.expires_in*1000;}
  if(result.refresh_token!==undefined){if(typeof result.refresh_token!=='string'||!result.refresh_token||result.refresh_token.length>4096||/[\r\n]/.test(result.refresh_token))throw new Error('GitHub 授权响应无效');value.refreshToken=result.refresh_token;}
  if(result.refresh_token_expires_in!==undefined){if(!Number.isFinite(result.refresh_token_expires_in)||result.refresh_token_expires_in<=0)throw new Error('GitHub 授权响应无效');value.refreshExpiresAt=now+result.refresh_token_expires_in*1000;}
  return value;
}
