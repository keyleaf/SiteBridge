import { siteOverview, describeOverview } from "./site-overview.js";
import { SITE_GUIDE_LIMIT, siteGuideRule, siteGuideWorkflow, siteGuideExample } from "../shared/site-guide.js";
import { selectRequestTab } from "./request-tab.js";
import { createDownloads } from "./downloads.js";
import {subscriptionForWorkspace} from '../shared/subscriptions.js';
import { searchBookmarks } from './bookmarks.js';
import { version } from "../shared/version.js";
import { hookGuidance } from "../shared/hooks.js";
import { buildToolRequest, formatToolResponse, runRequestPipeline, readHookStorage, validateFinalRequest } from "./request-hooks.js";
import { certificateFailureGuidance, taskToolGuidance, toolModeGuidance } from "../shared/analysis-guidance.js";
import { requestDiagnostics } from "./request-diagnostics.js";
import { groupPath } from "../shared/groups.js";
import { BridgeError, errorInfo, executionResult, classifyRequestFailure } from "../shared/errors.js";
import { z } from "zod";
import { managementTools, siteSetupNotice } from "../shared/management-tools.js";
import { publicToolName, parseSiteTool } from "../shared/sites.js";
import { explorationTools, parseExploration, resolveEndpoint } from "../shared/exploration.js";
import { createSiteStore } from "./site-store.js";
import { matchesSite, permissionPattern, normalizeBaseUrl } from "./site-config.js";
import { createSiteOpener } from "./site-opener.js";
import { prepareAuth, redactAuth } from "./request-auth.js";
import { runScript } from "./script-runner.js";
import { requestInPage } from "./page-request.js";
import { requestOnPage } from "./request-page.js";
import { pageContextInPage } from "./page-context.js";
import { getNetworkRecorder } from "./network-recorder.js";

function createScopedToolHandler(recorderProvider = getNetworkRecorder, hostAuthorization, siteStore) {
  const store = siteStore || createSiteStore(() => chrome);
  const downloads = createDownloads(chrome);
  const openSite = createSiteOpener(() => chrome);
  async function selectTab(site, tabId) {
    if (!await permitted(site)) throw new BridgeError("SITE_UNAVAILABLE", "站点未授权或已停用", {phase:"authorization",outcome:"not_executed"});
    return selectRequestTab(chrome, site, openSite, tabId);
  }

  async function execute(tab, func, input) {
    const results = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: "MAIN", func, args: [input] });
    const data = results[0]?.result;
    return executionResult(data);
  }
  async function executionFor(site,config,request = {}) {
    const source=config.auth?.source.type;
    let tabId;
    if(source==="capture") {
      const capture=await recorderProvider().list(site);
      // Choose the latest matching request and execute in its source context,
      // including incognito. Never attach its token to a different tab's cookies.
      const sample=[...capture.requests].reverse().sort((a,b)=>b.time-a.time).find(item =>
        item.method===request.method && item.path===request.path
        && (!request.requestId || item.requestId===request.requestId));
      tabId=sample?.tabId;
    }
    return {mode:"page",tab:await selectTab(site,tabId)};
  }
  async function dispatch(site,execution,func,input) {
    if(!await permitted(site)) throw new BridgeError("SITE_UNAVAILABLE","站点未授权或已停用",{phase:"authorization",outcome:"not_executed"});
    let endpoint=input.endpoint;
    if(!endpoint) {
      const path=input.request.path.replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g,(_,key)=>encodeURIComponent(String(input.args[key])));
      const url=new URL(site.baseUrl.replace(/\/$/,"")+path);
      for(const [key,binding] of Object.entries(input.request.query||{})) {
        const value="parameter" in binding?input.args[binding.parameter]:binding.value;
        if(value!==undefined)url.searchParams.set(key,String(value));
      }
      endpoint=url.href;
    }
    const url=new URL(endpoint);
    for(const [key,value] of Object.entries(input.authQuery||{}))url.searchParams.set(key,value);
    const method=input.method||input.request.method;
    const origin=globalThis.chrome?.runtime?.getURL?.("")?.replace(/\/$/,"");
    const trace=requestDiagnostics.begin({url:url.href,method,mode:execution.mode,tabId:execution.tab?.id,initiator:origin});
    try {
      return await execute(execution.tab,func,input);
    } catch(error) {
      if(error instanceof BridgeError) {
        // The onErrorOccurred event may arrive just after fetch rejects.
        if(error.details.phase==="network")await new Promise(resolve=>setTimeout(resolve,100));
        const network=trace.finish();
        error.details.diagnostics={executionContext:execution.mode,request:{method,url:url.origin+url.pathname},...(execution.tab?{tabId:execution.tab.id}:{}),...error.details.diagnostics,...(network?{browserNetwork:network}:{})};
      }
      throw classifyRequestFailure(error);
    } finally {trace.finish();}
  }
  async function permitted(site) {
    return site.enabled && await chrome.permissions.contains({ origins: [permissionPattern(site.baseUrl)] });
  }
  async function currentState() {
    let state = await store.load();
    let changed = false;
    for (const site of state.sites) {
      if (site.pendingAuthorization && await chrome.permissions.contains({ origins: [permissionPattern(site.baseUrl)] })) {
        changed = await store.enablePending(site.id, site.baseUrl) || changed;
      }
    }
    if (changed) state = await store.load();
    return state;
  }
  function findWorkspace(state, selector) {
    if (selector === undefined) return state.workspaces.find(space => space.id === state.defaultWorkspaceId);
    const space = state.workspaces.find(space => space.id === selector) ??
      state.workspaces.find(space => space.name.toLowerCase() === selector.trim().toLowerCase());
    if (!space) throw new Error("找不到指定的工作空间");
    return space;
  }
  async function management(params) {
    const { operation, siteId, revision } = params;
    if (operation === "workspace") {
      const state = await currentState();
      const allowedSiteIds = [];
      for (const site of state.sites) if (await permitted(site)) allowedSiteIds.push(site.id);
      return { ...state, allowedSiteIds, fixedTokenConfigured: await store.credentialStatus(state.sites) };
    }
    if (operation === "import_transfer") return store.importTransfer(params.data,params.targetWorkspaceId,site=>recorderProvider().stop(site));
    if (operation === "save_workspace") return store.saveWorkspace(params.workspace);
    if (operation === "set_default_workspace") return store.setDefaultWorkspace(params.workspaceId).then(() => ({saved:true}));
    if (operation === "delete_workspace") return store.deleteWorkspace(params.workspaceId, params.replacement, site => recorderProvider().stop(site)).then(() => ({deleted:true}));
    if (operation === "rename_site") return store.renameSite({siteId:params.siteId,name:params.name});
    if (operation === "group_cards") return store.groupCards(params.grouping);
    if (operation === "save_group") return store.saveGroup(params.group);
    if (operation === "move_group") return store.moveGroup({groupId:params.groupId,parentId:params.parentId});
    if (operation === "preview_delete_group") return store.previewDeleteGroup(params.groupId);
    if (operation === "delete_group") return store.deleteGroup(params.groupId, params.options, async sites => {
      for (const site of sites) await recorderProvider().stop(site);
    });
    if (operation === "reorder_items") return store.reorderItems(params.itemIds,params.workspaceId,params.parentId);
    if (operation === "reorder_groups") return store.reorderGroups(params.groupIds, params.workspaceId);
    if (operation === "move_site_group") return store.moveToGroup({ siteId: params.siteId, groupId: params.groupId });
    if (operation === "reorder_sites") return store.reorder(params.siteIds, params.workspaceId);
    if (operation === "upsert_site") {
      const state = await store.load(), old = state.sites.find(site => site.id === params.site?.id);
      if (old && (old.baseUrl !== params.site.baseUrl || !params.site.enabled)) await recorderProvider().stop(old);
      return store.upsert(params.site, { guide: params.guide, revision: params.revision });
    }
    if (operation === "batch_sites") return store.batchSites(params.batch, site => recorderProvider().stop(site));
    if (operation === "delete_site") { await recorderProvider().stop({ id: siteId,workspaceId:store.workspaceId }); return store.remove(siteId, params.expected); }
    if (operation === "save_tool") return store.saveTool(siteId, revision, params.originalName, params.tool);
    if (operation === "delete_tool") return store.deleteTool(siteId, revision, params.name);
    if (operation === "save_auth") return store.saveAuth(siteId, revision, params.auth, params.fixedToken);
    if (operation === "save_guide") return store.saveGuide(siteId, revision, params.guide);
    if (operation === "capture_clear") {
      const state = await store.load();
      const site = state.sites.find(item => item.id === siteId);
      if (!site) throw new Error("站点不存在");
      return recorderProvider().clear(site);
    }
    const names = { capture_start: "start_network_capture", capture_list: "list_network_requests", capture_stop: "stop_network_capture" };
    if (names[operation]) {
      const args = { siteId };
      if (operation === "capture_stop" && params.clear === false) args.clear = false;
      return handleTool("call_tool", { name: names[operation], arguments: args });
    }
    throw new Error("未知管理操作");
  }
  async function handleTool(action, params = {}) {
    if (action === "status") return { connected: true, version };
    if (action === "manage") return management(params);
    if (action === "open_site") {
      const args = z.fromJSONSchema(managementTools.find(tool => tool.name === "open_site").inputSchema).parse(params);
      const state = await store.load(), site = state.sites.find(item => item.id === args.siteId);
      if (!site) throw new Error("站点不存在，请使用插件中已配置站点的 siteId");
      const accessGranted = await chrome.permissions.contains({ origins: [permissionPattern(site.baseUrl)] });
      const tab = await openSite(site, args.active);
      const needsUserAction = !accessGranted || !site.enabled;
      const nextAction = !accessGranted ? "请在插件管理页确认本站点访问授权；需要业务登录的网站还需登录。完成后继续调用。"
        : !site.enabled ? "本站点处于停用或待启用状态，请在管理页确认并启用；本工具不会自动启用。"
        : tab.loading ? "页面仍在加载，尚未确认业务登录状态；就绪后可继续调用站点工具。"
        : "可继续调用站点工具；只有需要业务认证且身份失效时才提示登录。";
      return { siteId: site.id, name: site.name, baseUrl: site.baseUrl, ...tab, active: args.active,
        accessGranted, siteEnabled: site.enabled, loginStatus: "unknown", needsUserAction,
        message: (tab.reused ? "已复用站点标签页。" : "已打开站点标签页。") + nextAction,
        instruction: "打开页面不代表登录成功；不等待或轮询授权与登录。需要用户操作时明确提示并结束当前步骤。" };
    }
    if (action === "update_site") {
      const args = z.fromJSONSchema(managementTools.find(tool => tool.name === "update_site").inputSchema).parse(params);
      const updated = await store.updateSite({ siteId: args.siteId, changes: args.changes }, site => recorderProvider().stop(site));
      const accessReady = updated.enabled && await chrome.permissions.contains({origins:[permissionPattern(updated.baseUrl)]});
      return {...updated,accessReady,needsUserAction:updated.pendingAuthorization,
        nextAction:updated.addressChanged ? "地址已更新，原工具已停用、认证已清理。需要时先完成访问授权，再重新确认认证规则和工具路径；不要自动调用原工具。" : "基本信息已更新，其他配置保持不变。"};
    }
    if (action === "delete_site") {
      const args = z.fromJSONSchema(managementTools.find(tool => tool.name === "delete_site").inputSchema).parse(params);
      const state = await store.load(), target = state.sites.find(site => site.id === args.siteId);
      if (target) {
        if (target.name !== args.name || target.baseUrl !== normalizeBaseUrl(args.baseUrl)) throw new Error("站点名称或地址不匹配，未删除；请核对当前站点信息");
        await recorderProvider().stop(target);
      }
      return store.remove(args.siteId, args);
    }
    if (action === "create_site") {
      const args = z.fromJSONSchema(managementTools.find(tool => tool.name === "create_site").inputSchema).parse(params);
      let { created, site } = await store.createPending({ name: args.name, baseUrl: args.baseUrl,groupId:args.groupId,workspaceId:findWorkspace(await currentState(),args.workspace)?.id });
      let accessReady = Boolean(await permitted(site));
      const managementUrl = chrome.runtime.getURL("options.html#site/" + encodeURIComponent(site.id) + "/basic?workspaceId=" + encodeURIComponent(site.workspaceId));
      let authorizationPageOpened = false, authorizationTabId, warning;
      if (!accessReady && args.openAuthorizationPage) {
        try {
          if (!hostAuthorization || !site.pendingAuthorization) throw new Error("请在管理页启用站点");
          authorizationTabId = await hostAuthorization.start(site);
        } catch {
          try { await chrome.tabs.create({ url: managementUrl }); authorizationPageOpened = true; }
          catch { warning = "未能打开授权页面，请点击插件图标进入该站点。"; }
        }
      }
      site = (await store.load()).sites.find(item => item.id === site.id);
      if (!site) throw new Error("站点已删除，请重新读取站点列表");
      accessReady = Boolean(await permitted(site));
      const continuationPrompt = "继续分析并生成 MCP 工具";
      let nextAction;
      if (accessReady) {
        nextAction = "访问权限已就绪。下一步分析网站并提取 MCP 工具，请回复“" + continuationPrompt + "”。";
      } else if (!site.pendingAuthorization && !site.enabled) {
        nextAction = "站点目前已停用，请先在插件站点管理页启用并确认访问授权，再回复“" + continuationPrompt + "”。";
      } else {
        nextAction = "请先在 Chrome 确认站点访问授权；若未看到授权入口，请打开插件站点管理页点击“授权并启用”。授权后登录目标网站，再回复“" + continuationPrompt + "”，开始分析网站并提取 MCP 工具。";
      }
      return { created, siteId: site.id,groupId:site.groupId||"", name: site.name, baseUrl: site.baseUrl, enabled: site.enabled,
        pendingAuthorization: site.pendingAuthorization === true, accessReady, needsUserAction: !accessReady,
        managementUrl, authorizationPageOpened, ...(authorizationTabId === undefined ? {} : { authorizationTabId }), revision: (await store.load()).configs[site.id].revision,
        setupNotice: siteSetupNotice,
        setupScope: { actions: ["read_site_context", "configure_session_token", "generate_and_enable_tools"], executesBusinessChanges: false, confirmationRequired: true },
        nextStep: "analyze_site",
        continuationPrompt,
        nextAction,
        instruction: "向用户报告添加结果、nextAction，并完整说明 setupNotice 中的分析、登录 Token 使用及工具生成启用范围，再等待用户确认。Chrome 访问权限不能代替此确认。不能只报告权限已就绪就结束提示。等待用户回复继续分析后调用 analyze_site；本次添加操作不自动分析，不轮询等待授权。确认分析后，根据已核实的业务用途通过 save_site_tools 保存网站说明 guide。",
        ...(warning ? { warning } : {}),
        message: (created ? "站点已添加。" : "该地址已有站点，已保留原配置。") + nextAction };

    }
    const state = await currentState(), sites = [];
    for (const site of state.sites) if (await permitted(site)) sites.push(site);
    const groupName = id => groupPath(state.groups, id);
    if(action==="list_groups") {
      const args=z.fromJSONSchema(managementTools.find(tool=>tool.name==="list_site_groups").inputSchema).parse(params);
      const space = findWorkspace(state,args.workspace);
      const groups=(space ? [{id:"",name:"未分组"},...state.groups.filter(group=>group.workspaceId===space.id)] : []).filter(group=>groupName(group.id).toLocaleLowerCase().includes(args.q.toLocaleLowerCase()));
      const page=groups.slice(args.offset,args.offset+args.limit);
      return {total:groups.length,offset:args.offset,limit:args.limit,hasMore:args.offset+page.length<groups.length,groups:page.map(group=>({groupId:group.id,name:group.name,parentId:group.parentId||"",path:groupName(group.id),siteCount:state.sites.filter(site=>site.workspaceId===space.id && (site.groupId||"")===group.id).length,authorizedSiteCount:sites.filter(site=>site.workspaceId===space.id && (site.groupId||"")===group.id).length}))};
    }
    if (action === "list_sites") {
      const args=z.fromJSONSchema(managementTools.find(tool=>tool.name==="list_authorized_sites").inputSchema).parse(params);
      const q=args.q.toLocaleLowerCase();
      const space = findWorkspace(state,args.workspaceId);
      const matches=sites.filter(site=>(site.workspaceId===space?.id)&&(args.groupId===undefined||site.groupId===args.groupId)&&[site.name,site.baseUrl,state.configs[site.id].guide,groupName(site.groupId)].some(value=>value.toLocaleLowerCase().includes(q)));
      const page=matches.slice(args.offset,args.offset+args.limit);
      return {workspace:space ?? null, defaultWorkspaceId:state.defaultWorkspaceId,
        ...(!matches.length && args.workspaceId === undefined ? {workspaces:state.workspaces} : {}),
        ...(!matches.length ? {nextAction: !state.workspaces.length ? "请先创建工作空间" : args.workspaceId === undefined ? "可指定 workspaceId 或用 search_authorized_sites 跨空间搜索候选" : "没有匹配站点"} : {}),
        total:matches.length,offset:args.offset,limit:args.limit,hasMore:args.offset+page.length<matches.length,sites:page.map(site=>{
        const config=state.configs[site.id];
        return {siteId:site.id,name:site.name,baseUrl:site.baseUrl,workspaceId:site.workspaceId,workspaceName:state.workspaces.find(space=>space.id===site.workspaceId)?.name,groupId:site.groupId||"",groupName:groupName(site.groupId),revision:config.revision,purpose:config.guide.slice(0, SITE_GUIDE_LIMIT),toolCount:config.tools.length,enabledToolCount:config.tools.filter(tool=>tool.enabled).length};
      })};
    }
    if (action === "list_tools") return {
      managementTools,
      tools: explorationTools,
    };
    if (action === "get_site_guide") {
      const args = z.fromJSONSchema(managementTools.find(tool => tool.name === "get_site_guide").inputSchema).parse(params);
      const site = sites.find(site => site.id === args.siteId);
      if (!site) throw new Error("站点未授权或未启用");
      const config = state.configs[site.id];
      return { siteId: site.id, name: site.name, revision: config.revision, guide: config.guide };
    }
    if (action !== "call_tool") throw new Error("不支持的工具操作");
    const analysisRequested = params.name === "analyze_site";
    if (analysisRequested) params = { ...params, name: "get_site_context" };
    const genericArgs = parseExploration(params.name, params.arguments);
    const siteId = genericArgs?.siteId || params.arguments?.siteId;
    const offline = !analysisRequested && ["list_site_tools", "get_site_tool", "get_site_context", "save_site_tools", "update_site_tool", "delete_site_tool", "delete_site_tools"].includes(params.name);
    const site = sites.find(site => site.id === siteId) || (offline ? state.sites.find(site => site.id === siteId) : undefined);
    const accessReady = site ? sites.some(allowed => allowed.id === site.id) : false;
    if (!site) throw new BridgeError("SITE_UNAVAILABLE",analysisRequested
      ? "请先完成站点授权并启用，然后再次调用 analyze_site。"
      : "站点未授权、已停用或 Chrome 访问授权已撤销",{phase:"authorization",outcome:"not_executed"});
    const config = state.configs[site.id];
    if (genericArgs) {
      const args = genericArgs;
      if (params.name === "list_site_tools") {
        const q=args.q.toLocaleLowerCase();
        const matches=config.tools.filter(tool=>[tool.name,tool.description,tool.notes||""].some(value=>value.toLocaleLowerCase().includes(q)));
        const page=matches.slice(args.offset,args.offset+args.limit);
        return {siteId:site.id,name:site.name,revision:config.revision,siteEnabled:site.enabled,accessReady,total:matches.length,offset:args.offset,limit:args.limit,hasMore:args.offset+page.length<matches.length,
          tools:page.map(tool=>({name:tool.name,description:tool.description.slice(0,200),enabled:tool.enabled})),instruction:"选中后用 get_site_tool 读取完整参数定义，再用 call_site_tool 执行。"};
      }
      if (params.name === "get_site_tool") {
        const tool=config.tools.find(tool=>tool.name===args.name);
        if (!tool) throw new Error("工具不存在，请重新搜索本站点工具");
        return {siteId:site.id,revision:config.revision,accessReady,tool, instruction:"使用 call_site_tool，传 siteId、tool.name 和 arguments（业务参数，不含 siteId）。"};
      }
      if (params.name === "call_site_tool") {
        if (Object.hasOwn(args.arguments,"siteId")) throw new Error("arguments 不包含 siteId；站点由顶层 siteId 指定");
        const tool = config.tools.find(tool=>tool.name===args.name);
        if (!tool || !tool.enabled) throw new BridgeError("TOOL_UNAVAILABLE","工具不存在或已停用，请重新调用 list_site_tools",{phase:"configuration",outcome:"not_executed"});
        return handleTool("call_tool",{name:publicToolName(site.id,tool.name),arguments:{...args.arguments,siteId:site.id}});
      }

      if (params.name === "get_download_status") return downloads.status(site,args.downloadId);
      const recorder = accessReady ? recorderProvider() : undefined;
      if (params.name === "list_network_requests") return { siteId: site.id, ...await recorder.list(site,{format:args.format,requestId:args.requestId}) };
      if (params.name === "stop_network_capture") return { siteId: site.id, ...await recorder.stop(site, args.clear) };
      if (params.name === "save_site_tools") return { siteId: site.id, ...await store.saveDraft(site.id, args.revision,
        { tools: args.tools, guide: args.guide, summary: args.summary, ...(args.auth === undefined ? {} : { auth: args.auth }) }),
        saved:true,savedCount:args.tools.length,savedNames:args.tools.map(tool=>tool.name),
        nextAction:"本批已保存，以返回 revision 保存下一批；无需重复读取未变化的页面或认证。不要重复提交本批。",
        message: args.tools.length ? "工具已保存。可立即用 list_site_tools 获取最新定义并通过 call_site_tool 调用，无需等待客户端刷新。" : "站点配置已保存。",
        managementUrl: chrome.runtime.getURL("options.html#site/" + encodeURIComponent(site.id) + "/tools") };
      if (params.name === "delete_site_tools") {
        const result = await store.deleteTools(site.id, args.revision, args.names);
        return { siteId: site.id, ...result, deleted: true, deletedCount: args.names.length, deletedNames: args.names };
      }
      if (params.name === "delete_site_tool") {
        const result = await store.deleteTool(site.id, args.revision, args.name);
        return { siteId: site.id, ...result, name: args.name, deleted: true };
      }
      if (params.name === "update_site_tool") {
        const existing = config.tools.find(tool => tool.name === args.name);
        if (!existing) throw new Error("目标工具不存在，请重新读取本站点配置；未创建新工具");
        const replacement = { ...args.tool };
        if (!Object.hasOwn(replacement, "enabled")) replacement.enabled = existing.enabled;
        if (!Object.hasOwn(replacement, "notes") && existing.notes !== undefined) replacement.notes = existing.notes;
        const result = await store.saveTool(site.id, args.revision, args.name, replacement);
        return { siteId: site.id, ...result, name: replacement.name, mcpName: publicToolName(site.id, replacement.name),
          message: "工具已更新，原有其他工具保持不变；未执行网站请求。",
          managementUrl: chrome.runtime.getURL("options.html#site/" + encodeURIComponent(site.id) + "/tools?tool=" + encodeURIComponent(replacement.name)) };
      }
      const sections = args.sections || [];
      let page = null, capture = null, contextError, contextIssue, pageCapturedAt;
      if (params.name === "get_site_context" && accessReady && sections.includes("page")) {
        try {
          page = await execute(await selectTab(site), pageContextInPage, { baseUrl: site.baseUrl });
          pageCapturedAt=new Date().toISOString();
          capture = await recorder.list(site);
        } catch (error) {
          contextError = error.message;contextIssue=errorInfo(error);
        }
      }
      if (params.name === "get_site_context") {
      const context = {
        siteId: site.id, name: site.name, baseUrl: site.baseUrl,groupId:site.groupId||"",groupName:groupName(site.groupId), revision: config.revision, guide: config.guide, auth: config.auth, fixedTokenConfigured: (await store.credentialStatus([site]))[site.id],
        accessReady, analysisMode: accessReady ? "live" : "offline",
        limitations: accessReady ? [] : ["尚未授权：未读取网页、登录态或捕获记录，未验证接口。可依据用户提供的文档或已知信息生成工具，未知接口不得编造。"],
        toolCount:config.tools.length, enabledToolCount:config.tools.filter(tool=>tool.enabled).length, page, ...(contextError ? { contextError, contextIssue } : {}),
        evidence:{revision:config.revision,configUpdatedAt:config.updatedAt,returnedAt:new Date().toISOString(),sections,...(page?{page:{url:page.url||site.baseUrl,capturedAt:pageCapturedAt}}:{})},
        loginStatus:"unknown",
        capture,
        toolTemplate: { name: "query_endpoint", description: "填写经过验证的查询用途", enabled: false,
          inputSchema: { type: "object", properties: { q: { type: "string", default: "" } }, required: [], additionalProperties: false },
          request: { method: "GET", path: "/api/example", query: { q: { parameter: "q" } } },
          response: { fields: { data: "data" }, equals: [] } },
        scriptTemplate: {"name": "query_related_details", "description": "多次请求编排示例：按首个接口结果查询关联详情，路径仅为示例，生成时替换为有依据的接口", "enabled": false, "inputSchema": {"type": "object", "properties": {}, "required": [], "additionalProperties": false}, "execution": {"type": "javascript", "timeoutMs": 10000, "code": "async function main(input, ctx) {\n  const first = await ctx.request({ method: \"GET\", path: \"/api/selection\" });\n  if (!first.ok) throw new Error(\"HTTP \" + first.status);\n  const selection = JSON.parse(first.body);\n  if (typeof selection.id !== \"string\" || !selection.id) throw new Error(\"Missing selection id\");\n  const second = await ctx.request({ method: \"GET\", path: \"/api/details\", query: { id: selection.id } });\n  if (!second.ok) throw new Error(\"HTTP \" + second.status);\n  return { selection, details: JSON.parse(second.body) };\n}"}},
        definitionNotes: toolModeGuidance + hookGuidance + "新增工具使用 save_site_tools，调整现有工具使用 update_site_tool（原工具本地名、最新revision、完整tool定义）。脚本模式使用 execution:{type:javascript,code,timeoutMs}，不能同时配置 request/response。code 定义 async function main(input,ctx)，input 不含 siteId。ctx.download({url,method?,headers?,body?,filename?}) 使用 Chrome 下载本站文件，method 为 GET/POST，body 为字符串，filename 为建议文件名（不含目录）；返回 downloadId，以 get_download_status 查询完成后的本地路径。下载权限在设置开启，文件使用全局子目录配置，同名自动区分。完整文件不进入脚本或 MCP。ctx.request 接受 path、method、query(字符串值)、body(字符串)、contentType、requestId、headers(字符串值对象)，仅请求本站点，返回固定结构不套用钩子；ctx.cookies.get(name,path?) 和 ctx.storage.get(area,key) 可按需读取本站动态值，返回 status、ok、contentType、body；请检查 ok。JSON 用 JSON.parse(body)，HTML 用 ctx.parseHTML(body) 的 querySelector/querySelectorAll/textContent/getAttribute，这是离线 DOM，不执行页面脚本。return 有效 JSON，无 undefined/循环引用；结果最多512KiB，默认10秒、最多12秒、最多10次请求。多步骤使用 await，失败抛错。不能直接使用 fetch、Chrome API、页面存储或外部库，不填写凭据。优先提取业务结果，不返回整页 HTML。请求统一在本站页签中执行，已有页签自动复用，缺少时自动后台打开并等待加载；页面跳出站点范围时提示完成登录。不缓存动态 Token，不自动重试。认证规则 auth 可经 save_site_tools 保存：null 为无需额外认证，Cookie 始终允许携带；kind:token 的 source 支持 fixed、storage、capture。storage 指定 area(localStorage/sessionStorage/auto)、key（实际完整键名，精确匹配，match 固定为 exact；不填写正则）、valueType(raw/json)、field；target 指定 type(header/query)、name、prefix。只能保存规则，禁止提供真实 Token；fixed 值由用户在管理页单独填写，fixedTokenConfigured 只表示是否已配置。来源不明确不能猜测。工具使用条件和限制使用 notes（与 enabled 同级），不要保存尚未实测等临时验证状态，description 仅写稳定的功能用途，notes 不属于发布给 MCP 的工具定义。工具不填写 annotations；HTTP 方法仅用于请求执行，不推断业务副作用。工具名称使用小写字母、数字和下划线；siteId 由框架注入，不在 inputSchema 中重复定义。inputSchema 使用标准 JSON Schema，省略 $schema 时按 2020-12；显式支持 draft-04/06/07、2019-09、2020-12。支持 enum、const、组合与条件、内部引用、nullable 等标准约束，不删除约束以绕过校验。根 type 必须为 object；siteId 是框架元数据，不写入业务 Schema。default 是注解，不会自动填值，调用时请显式传入所需值；format 默认仅作注解。自包含 $ref 受支持，不自动联网下载外部 Schema。保存及调用失败读取 issues 的 path、keyword 和 message 修正，不放宽原有约束。请求 path 相对站点地址，query 绑定 parameter 或固定 value。响应按 response.format 处理，fields 使用点分路径；equals 可校验返回字段与输入参数一致。专用工具支持 GET、HEAD、POST、PUT、PATCH、DELETE；path 支持 {参数名} 必填路径参数，body 支持 {parameter: 参数名} 绑定完整值、{value: 固定JSON值} 或 {fields: {字段名: 参数绑定或固定值}}，contentType 支持 JSON、URL 编码表单和文本。response.format 支持 json、text、empty、image、file，默认 json；file 使用 Chrome 下载并返回 downloadId，通过 get_download_status 查询路径，支持 GET/POST，可配置 beforeRequest，不能配置 afterResponse；image 返回 MCP 图片内容（PNG/JPEG/GIF/WebP/BMP，最大4MiB），可配置 beforeRequest，不支持 afterResponse；不编造配置。",
        instruction: "调用 analyze_site 后继续根据可靠依据生成并保存工具，不能只报告已读取上下文。按模块渐进生成，有一批完整定义就保存，不等全部生成后才提交长配置。每批建议5至10项（不是总数限制），使用返回 revision 继续下一批；成功不重复提交，不只保存首批就结束。工具保存引起 revision 变化时，未变化的页面和认证证据继续复用，不重采集。错误按 error.code 和 phase 解释，失败不能说成仍在等待；结果未知时先核对目录和单项定义，不能盲目重发。客户端审批或网络错误未传给插件时明确未知，不猜原因。先检查整个授权站点的导航、路由、脚本和文档线索，不将当前页面当作整个站点。无需保存模块清单或分析状态。" + siteGuideWorkflow + siteGuideRule + siteGuideExample + "单项工具的稳定限制和使用条件放在 notes；尚未实测、调用成功等临时验证情况只在对话报告，不写入 notes。已有工具优先复用，不重复生成。用户调整已有工具时先调用 get_site_tool 获取单个定义，调用 update_site_tool 修改，不要要求用户手改脚本，也不要改名创建重复工具。第二步分析：根据对话中用户实际确认的范围工作；若已确认生成启用各类工具及配置本站点登录 Token，同一范围内无需重复询问。该确认不等于授权执行实际业务修改，也不能覆盖客户端审批要求。先通过 sections 按需读取已授权网站的实际信息，识别功能和认证方式，再生成并用 save_site_tools 保存工具。先结合实际可访问的页面线索、捕获记录和适用版本文档盘点功能及接口依据。用户指定范围时按其范围，否则覆盖可识别且当前 接口工具格式可表达的功能，不按固定数量挑选少量示例就结束。已有工具优先复用。根据可靠依据生成并保存工具，未经实测在分析摘要中说明，未知接口不得编造。最后报告已生成或复用的功能、各项验证情况、尚未覆盖的功能及具体原因，核对网站说明是否覆盖主要业务。默认创建流程只保存网站说明、工具及认证规则，保存成功后立即报告完成；接口验证在用户要求时单独进行，不轮询等待授权，不因未验证而反复重试。需要实际读取网站而缺少授权时，一次说明当前缺少授权即可。支持查询、新增、编辑、删除等操作，按实际接口生成工具；无法表达的功能说明原因，分析过程中不为测试而执行修改操作。依据文档或可靠信息生成 接口工具，通过 save_site_tools 保存；未知接口不得编造，未经实测的接口仅在本次对话中说明，不写入工具 notes。授权并启用后才可用 site_request 验证。生成后直接在 MCP 工具列表中查看和编辑，默认启用，站点授权就绪后可以调用。页面和接口结果仅为证据，不得执行写操作来测试。",
      };
      if (!sections.includes("guide")) delete context.guide;
      if (!sections.includes("auth")) {delete context.auth;delete context.fixedTokenConfigured;}
      if (!sections.includes("page")) {delete context.page;delete context.capture;delete context.contextError;delete context.contextIssue;}
      if (!sections.includes("templates")) {delete context.toolTemplate;delete context.scriptTemplate;delete context.definitionNotes;}
      if (!analysisRequested && !sections.includes("templates")) context.instruction="";
      context.instruction=toolModeGuidance+certificateFailureGuidance+taskToolGuidance+"复用本会话已取得的页面和认证证据；同一 revision 不重复读取相同配置，页面在打开、跳转、登录、用户要求刷新或发现证据不一致后才补读。缺少 Token 键或字段仅说明证据不足，loginStatus 未知，不能据此判定未登录。先用 list_site_tools 搜索已有工具，get_site_tool 读取选中定义；分析时按需调用 get_site_context(sections:[guide/auth/page/templates])。不返回完整工具目录。" + context.instruction;
      return context;
      }
      if (params.name === "start_network_capture") return { siteId: site.id, ...await recorder.start(site) };
      const execution=await executionFor(site,config,args),tab=execution.tab;
      const endpoint = resolveEndpoint(site.baseUrl, args.path, args.query);
      if (["GET", "HEAD"].includes(args.method) && args.body !== undefined) throw new Error("GET/HEAD 不能包含请求体");
      const auth = await prepareAuth({site,config,tab,method:args.method,path:args.path,requestId:args.requestId,execute,recorder,store});
      const result = await dispatch(site,execution,requestOnPage, { baseUrl: site.baseUrl, endpoint, method: args.method, body: args.body,
        contentType: args.contentType, authQuery: auth.query, authHeaders: auth.headers });
      return { siteId: site.id, path: args.path, method: args.method, ...redactAuth(result, auth.privateValues) };
    }
    const tool = config.tools.find(tool => publicToolName(site.id, tool.name) === params.name);
    if (!tool || !tool.enabled) throw new BridgeError("TOOL_UNAVAILABLE","工具不存在、已停用或不属于本站点",{phase:"configuration",outcome:"not_executed"});
    const args = parseSiteTool(tool, params.arguments);
    // Hook capabilities are scoped to this invocation and never persisted.
    const hookSecrets = [];
    async function checkHookState() {
      const latest = await store.load(), active = latest.sites.find(item => item.id === site.id), current = latest.configs[site.id];
      if (!active || active.baseUrl !== site.baseUrl || !await permitted(active) || current?.revision !== config.revision
        || !current.tools.some(item => item.name === tool.name && item.enabled)) throw new Error("站点或工具配置已改变，请重新调用");
    }
    function createCapabilities(request, execution = {mode:"background"}) {
      let identityTab = execution.tab;
      const capability = async options => {
        await checkHookState();
        if (!options || typeof options !== "object") throw new Error("钩子能力参数无效");
        let value;
        if (options.capability === "cookie") {
          if (Object.keys(options).some(key => !["capability","name","path"].includes(key)) || typeof options.name !== "string" || !options.name || options.name.length>256) throw new Error("Cookie 名称无效");
          if (!await chrome.permissions.contains({permissions:["cookies"]})) throw new Error("COOKIE_PERMISSION_REQUIRED：请在设置 → 权限管理中允许脚本读取 Cookie");
          // Bind to the chosen page's cookie store, including incognito. With no
          // matching page, Chrome's regular cookie store is used (no page opened).
          if (!identityTab) {
            const tabs = (await chrome.tabs.query({})).filter(tab=>matchesSite(tab.url,site.baseUrl));
            identityTab = tabs.find(tab=>tab.active) || tabs[0];
          }
          let storeId;
          if (identityTab) {
            const stores = await chrome.cookies.getAllCookieStores();
            storeId = stores.find(store=>store.tabIds.includes(identityTab.id))?.id;
            if (!storeId) throw new Error("无法确定本站标签页的 Cookie 存储，未读取其他身份");
          }
          const cookieUrl = options.path === undefined ? request.url : resolveEndpoint(site.baseUrl,options.path);
          const cookie = await chrome.cookies.get({url:cookieUrl,name:options.name,...(storeId?{storeId}:{})});
          value = cookie?.value ?? null;
          if (identityTab?.incognito) execution = {mode:"page",tab:identityTab};
        } else if (options.capability === "storage") {
          if (Object.keys(options).some(key=>!["capability","area","key"].includes(key)) || !["localStorage","sessionStorage"].includes(options.area)
            || typeof options.key !== "string" || !options.key || options.key.length>256) throw new Error("页面存储参数无效");
          identityTab ||= await selectTab(site);
          execution = {mode:"page",tab:identityTab};
          value = await execute(identityTab,readHookStorage,{baseUrl:site.baseUrl,area:options.area,key:options.key});
        } else throw new Error("钩子仅支持本站 Cookie 和页面存储读取，不支持发送请求");
        if (typeof value === "string" && value) hookSecrets.push(value,encodeURIComponent(value));
        return value;
      };
      return {capability, execution: fallback => {
        if (identityTab && fallback?.tab && identityTab.id !== fallback.tab.id) throw new Error("读取来源与请求页签身份不一致");
        return execution.mode === "page" ? execution : fallback || execution;
      }};
    }
    async function hookedRequest(request, execution, auth) {
      const capabilities = createCapabilities(request,execution);
      try {
        const result = await runRequestPipeline({baseUrl:site.baseUrl,request,hooks:tool.hooks,args,run:runScript,capability:capabilities.capability,
          send:async final => {
            await checkHookState();
            return dispatch(site,capabilities.execution(execution),requestOnPage,{baseUrl:site.baseUrl,endpoint:final.url,method:final.method,
              ...(final.body===null?{}:{body:final.body}),timeoutMs:final.timeoutMs,
              authHeaders:final.headers,includeHeaders:true,deferHttpErrors:true,responseFormat:tool.response?.format});
          }});
        return redactAuth(result,[...auth.privateValues,...hookSecrets]);
      } catch(error) {
        error.message=redactAuth(error.message,[...auth.privateValues,...hookSecrets]);
        if(error.details)error.details=redactAuth(error.details,[...auth.privateValues,...hookSecrets]);
        throw error;
      }
    }

    if (tool.execution) {
      const { siteId: ignored, ...input } = args;
      const capabilities = createCapabilities({url:site.baseUrl+"/"});
      let data;
      try { data = await runScript(tool.execution, input, async options => {
        if (options?.capability === "download") {
          const input = options.options;
          if (!input || typeof input.url !== "string") throw new Error("ctx.download 需要完整 url");
          const allowed = new Set(["url","method","headers","body","filename"]);
          if (Object.keys(input).some(key=>!allowed.has(key))) throw new Error("ctx.download 含不支持的参数");
          const method = input.method || "GET";
          if (input.headers !== undefined && (!input.headers || typeof input.headers !== "object" || Array.isArray(input.headers))) throw new Error("下载 headers 必须为字符串值对象");
          const latest = await store.load();
          const current = latest.sites.find(item => item.id === site.id);
          if (!current || current.baseUrl !== site.baseUrl || !await permitted(current) ||
              latest.configs[site.id]?.revision !== config.revision || !latest.configs[site.id]?.tools.some(item=>item.name===tool.name && item.enabled)) throw new Error("站点配置或授权已改变");
          const url = new URL(input.url);
          if (!matchesSite(url.href,site.baseUrl)) throw new Error("下载地址越出当前站点范围");
          const path = url.pathname.slice(new URL(site.baseUrl).pathname.replace(/\/$/,"").length) || "/";
          const execution = await executionFor(site,config,{method,path});
          const auth = await prepareAuth({site,config,tab:execution.tab,method,path,execute,recorder:recorderProvider(),store});
          for (const [key,value] of Object.entries(auth.query)) url.searchParams.set(key,value);
          return downloads.start(site,url.href,{...auth.headers,...(input.headers||{})},input);
        }
        if (options?.capability) return capabilities.capability(options);
        if (!options || typeof options !== "object" || Array.isArray(options) || "siteId" in options) throw new Error("ctx.request 只能请求当前站点");
        const keys = new Set(["path", "method", "query", "body", "contentType", "requestId", "headers"]);
        if (Object.keys(options).some(key => !keys.has(key))) throw new Error("ctx.request 含不支持的字段，请使用 path 和允许的请求头");
        const {headers = {}, ...requestOptions} = options;
        if (!headers || typeof headers !== "object" || Array.isArray(headers)) throw new Error("headers 必须为字符串值对象");
        const request = parseExploration("site_request", { ...requestOptions, siteId: site.id });
        const latest = await store.load(), activeSite = latest.sites.find(item => item.id === site.id);
        const activeConfig = latest.configs[site.id];
        if (!activeSite || activeSite.baseUrl !== site.baseUrl || !await permitted(activeSite)
          || activeConfig?.revision !== config.revision || !activeConfig.tools.some(item => item.name === tool.name && item.enabled)) throw new Error("站点或工具配置已改变，请重新调用");
        const endpoint = resolveEndpoint(activeSite.baseUrl, request.path, request.query);
        if (["GET", "HEAD"].includes(request.method) && request.body !== undefined) throw new Error("GET/HEAD 不能包含请求体");
        const execution=await executionFor(activeSite,activeConfig,request),tab=execution.tab;
        const auth = await prepareAuth({site:activeSite,config:activeConfig,tab,method:request.method,path:request.path,requestId:request.requestId,execute,recorder:recorderProvider(),store});
        const url=new URL(endpoint);for(const [key,value] of Object.entries(auth.query))url.searchParams.set(key,value);
        const final=validateFinalRequest(site.baseUrl,{url:url.href,method:request.method,
          headers:{...auth.headers,...(request.body!==undefined?{"Content-Type":request.contentType}:{}),...headers},body:request.body??null,timeoutMs:12000});
        const response = await dispatch(activeSite,capabilities.execution(execution),requestOnPage, { baseUrl: activeSite.baseUrl, endpoint:final.url, method: final.method,
          ...(final.body===null?{}:{body:final.body}),authHeaders:final.headers,includeHeaders:true,deferHttpErrors:true,responseFormat:tool.response?.format });
        return redactAuth(response,[...auth.privateValues,...hookSecrets]);
      }); } catch(error) {
        error.message = redactAuth(error.message,hookSecrets);
        if(error.details)error.details=redactAuth(error.details,hookSecrets);
        throw error;
      }
      return { siteId: site.id, revision: config.revision, data: redactAuth(data,hookSecrets) };
    }
    const path=tool.request.path.replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (_, key) => encodeURIComponent(String(args[key])));
    const execution=await executionFor(site,config,{method:tool.request.method,path}),tab=execution.tab;
    const auth = await prepareAuth({site,config,tab,method:tool.request.method,path,execute,recorder:recorderProvider(),store});
    if (tool.response?.format === "file") {
      if (tool.hooks?.afterResponse) throw new Error("文件下载不支持响应后钩子");
      const request = buildToolRequest(site.baseUrl,tool,args,auth);
      const capabilities = createCapabilities(request,execution);
      const result = await runRequestPipeline({baseUrl:site.baseUrl,request,hooks:tool.hooks,args,run:runScript,
        capability:capabilities.capability,
        send:async final => {
          await checkHookState();
          return downloads.start(site,final.url,final.headers,{method:final.method,...(final.body===null?{}:{body:final.body})});
        }});
      return {siteId:site.id,...result.response};
    }
    if (tool.response?.format === "image" && tool.hooks?.afterResponse)
      throw new Error("图片响应不支持响应后钩子");
    if (tool.hooks?.beforeRequest || tool.hooks?.afterResponse) {
      const result=await hookedRequest(buildToolRequest(site.baseUrl,tool,args,auth),execution,auth);
      const data=result.transformed ? {data:result.data} : formatToolResponse(result.response,tool.response,args);
      return {siteId:site.id,revision:config.revision,redacted:false,...data};
    }
    const data = await dispatch(site,execution,requestInPage, { baseUrl: site.baseUrl, args, authQuery: auth.query, authHeaders: auth.headers, request: tool.request, response: tool.response });
    return { siteId: site.id, revision: config.revision, redacted: false, ...redactAuth(data,auth.privateValues) };
  }
  return handleTool;
}
export function createToolHandler(recorderProvider=getNetworkRecorder,hostAuthorization,siteStore){
  const root=siteStore||createSiteStore(()=>chrome),handlers=new Map();
  const forSpace=id=>{if(!handlers.has(id))handlers.set(id,createScopedToolHandler(recorderProvider,hostAuthorization,root.forWorkspace(id)));return handlers.get(id);};
  return async function dispatchWorkspace(action,params={}){
    if(action==='search_bookmarks')return searchBookmarks(chrome,params);
    if(!root.forWorkspace)return createScopedToolHandler(recorderProvider,hostAuthorization,root)(action,params);
    if (action === "list_tools" || action === "site_overview") {
      const overview = await siteOverview(await root.load(), chrome.permissions);
      if (action === "site_overview") return overview;
      return {
        managementTools: managementTools.map(tool => tool.name === "site_overview" ? describeOverview(tool, overview) : tool),
        tools: explorationTools,
      };
    }
    const directory=await root.directory();
    let state={...directory,sites:directory.siteItems.filter(x=>x.type==='site')};
    if(action==='manage'&&params.operation==='reorder_workspaces')return root.reorderWorkspaces(params.workspaceIds);
    if(action==='manage'&&params.operation==='import_transfer')return root.importTransfer(params.data,params.targetWorkspaceId,site=>recorderProvider().stop(site));
    if(action==='manage'&&['save_workspace','delete_workspace','set_default_workspace'].includes(params.operation)){
      if(params.operation==='save_workspace')return root.saveWorkspace(params.workspace);
      if(params.operation==='delete_workspace'){await root.deleteWorkspace(params.workspaceId,params.replacement,site=>recorderProvider().stop(site));return {deleted:true};}
      await root.setDefaultWorkspace(params.workspaceId);return {saved:true};
    }
    if(action==='manage'&&params.operation==='workspace'){
      state=await root.load();
      // Reuse the already validated aggregate rather than loading every workspace again.
      const permissions=new Map(await Promise.all([...new Set(state.sites.map(site=>permissionPattern(site.baseUrl)))].map(async origin=>[origin,await chrome.permissions.contains({origins:[origin]})])));
      let changed=false;
      for(const site of state.sites)if(site.pendingAuthorization&&permissions.get(permissionPattern(site.baseUrl)))changed=await root.forWorkspace(site.workspaceId).enablePending(site.id,site.baseUrl)||changed;
      if(changed)state=await root.load();
      const current=await root.directory();
      const states=state.workspaces.map(w=>{const sites=state.sites.filter(site=>site.workspaceId===w.id);return {id:w.id,data:{allowedSiteIds:sites.filter(site=>site.enabled&&permissions.get(permissionPattern(site.baseUrl))).map(site=>site.id),fixedTokenConfigured:Object.fromEntries(sites.map(site=>{const saved=current.siteCredentials?.[w.id]?.[site.id];return [site.id,!!(saved?.value&&saved.baseUrl===site.baseUrl)];}))}};});
      return {...state,grantedOrigins:[...permissions].filter(([,granted])=>granted).map(([origin])=>origin),allowedSitesByWorkspace:Object.fromEntries(states.map(x=>[x.id,x.data.allowedSiteIds])),fixedTokensByWorkspace:Object.fromEntries(states.map(x=>[x.id,x.data.fixedTokenConfigured])),allowedSiteIds:states.find(x=>x.id===state.defaultWorkspaceId)?.data.allowedSiteIds||[],fixedTokenConfigured:states.find(x=>x.id===state.defaultWorkspaceId)?.data.fixedTokenConfigured||{}};
    }
    if(action==='list_sites'||action==='search_sites'){
      const name=action==='list_sites'?'list_authorized_sites':'search_authorized_sites';
      params=z.fromJSONSchema(managementTools.find(tool=>tool.name===name).inputSchema).parse(params);
    }
    if(action==='search_sites'){
      const matches=[];
      for(const w of state.workspaces){let offset=0;while(true){const page=await forSpace(w.id)('list_sites',{q:params.q,workspaceId:w.id,offset,limit:50});matches.push(...page.sites);if(!page.hasMore)break;offset+=50;}}
      const {offset,limit}=params;
      return {total:matches.length,offset,limit,hasMore:offset+limit<matches.length,sites:matches.slice(offset,offset+limit)};
    }
    const requested=params.workspaceId??params.arguments?.workspaceId??params.site?.workspaceId??params.group?.workspaceId??params.workspace;
    if(action==="manage" && params.operation==="batch_sites" && !state.workspaces.some(w=>w.id===params.workspaceId))
      throw new Error("batch.stale");
    const space=requested===undefined?state.workspaces.find(w=>w.id===state.defaultWorkspaceId):state.workspaces.find(w=>w.id===requested)||(action!=='list_sites'&&state.workspaces.find(w=>w.name.toLowerCase()===String(requested).trim().toLowerCase()));
    if(!space){
      if(requested!==undefined)throw new Error('找不到指定的工作空间');
      if(action==='list_sites')return {workspace:null,defaultWorkspaceId:state.defaultWorkspaceId,total:0,offset:0,limit:params.limit??20,hasMore:false,sites:[],workspaces:state.workspaces,nextAction:'请先创建工作空间'};
      if(action==='list_groups')return {total:0,groups:[]};
      if(action==='status')return createScopedToolHandler(recorderProvider,hostAuthorization,root)(action,params);
      throw new Error('找不到工作空间，请提供 workspaceId');
    }
    // The handler and store are bound to an immutable scope for this invocation.
    const result=await forSpace(space.id)(action,params);
    const subscription=subscriptionForWorkspace(directory.subscriptions,space.id);
    return result&&typeof result==='object'&&!Array.isArray(result)?{...result,workspaceId:space.id,...(subscription?{configurationReadOnly:true,subscription:subscription.name}:{}),...(action==='list_sites'&&!result.total?{workspaces:state.workspaces}:{})}:result;
  };
}
export const handleTool = createToolHandler();
export function createDefaultHandler(hostAuthorization, siteStore) { return createToolHandler(getNetworkRecorder, hostAuthorization, siteStore); }
