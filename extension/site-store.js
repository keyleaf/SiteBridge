import { SITE_GUIDE_LIMIT } from "../shared/site-guide.js";
import { subscriptionForWorkspace, remapSubscription } from '../shared/subscriptions.js';
import { parseTransfer } from '../shared/transfer.js';
import { makeBackup, validateBackup, equal, assertWorkspaceUnlocked, assertCloudPreservesLocks } from '../shared/cloud-sync.js';
import { workspaceAPI, migrateWorkspaceData, serializeStorage } from "./workspace-storage.js";
import { toSiteItems, splitSiteItems, patchSiteItems, validateSiteItems } from "../shared/site-items.js";
import { mergeTransfer } from "../shared/transfer.js";
import { groupBranch, groupChain, validateGroupParent } from "../shared/groups.js";
import {BridgeError} from "../shared/errors.js";
import { newSiteConfig, validateSiteConfig, siteToolSchema, cleanToolNotes } from "../shared/sites.js";
import { normalizeBaseUrl, permissionPattern } from "./site-config.js";
import { z } from "zod";
import { fixedTokenSchema } from "../shared/auth.js";

const siteGuideInput = z.string().max(SITE_GUIDE_LIMIT);
const initialSpace = "default";
const inputSite = z.object({ id: z.string().min(1), name: z.string().trim().min(1).max(80), baseUrl: z.string(), enabled: z.boolean(), allowWrite: z.boolean(), groupId:z.string().max(80).optional(), workspaceId:z.string().optional() }).strict();
function createScopedSiteStore(apiProvider) {
  let queue = Promise.resolve();
  const serial = fn => { const job = queue.then(fn); queue = job.catch(() => {}); return job; };
  async function write(values) {
    const api=apiProvider();
    if(Object.hasOwn(values,'sites')||Object.hasOwn(values,'siteGroups')){
      const raw=await api.storage.local.get(['siteItems','sites','siteGroups']);
      const items=raw.siteItems??toSiteItems((raw.sites||[]).map(s=>({...s,workspaceId:s.workspaceId||initialSpace})),(raw.siteGroups||[]).map(g=>({...g,workspaceId:g.workspaceId||initialSpace})));
      const {sites,siteGroups,...rest}=values;
      await api.storage.local.set({...rest,siteItems:patchSiteItems(items,{sites,siteGroups}),siteItemsVersion:1});
    }else await api.storage.local.set(values);
  }
  async function load() {
    const api = apiProvider();
    const state = await api.storage.local.get(["siteItems", "sites", "siteConfigs", "siteGroups", "workspaces", "defaultWorkspaceId"]);
    if(state.siteItems!==undefined){
      validateSiteItems(state.siteItems);
      const projections=splitSiteItems(state.siteItems);state.sites=projections.sites;state.siteGroups=projections.groups;
    }
    const groups=z.array(z.object({id:z.string().min(1).max(80),name:z.string().trim().min(1).max(80),parentId:z.string().max(80).default(""),workspaceId:z.string().default(initialSpace)}).strict()).max(1000).parse(state.siteGroups||[]);
    for (const group of groups) groupChain(groups, group.id);
    const sites = structuredClone(state.sites || []), configs = structuredClone(state.siteConfigs || {});
    const workspaces = state.workspaces ?? [{id:initialSpace,name:"默认工作空间"}];
    const defaultWorkspaceId = state.defaultWorkspaceId ?? initialSpace;
    for (const site of sites) site.workspaceId ??= initialSpace;
    let removedNamespace = false, removedVerificationNotes = false;
    for (const map of [configs]) for (const config of Object.values(map)) {
      for (const tool of [...(config.tools || []), ...(config.draft?.tools || [])]) {
        const notes = cleanToolNotes(tool.notes);
        if (notes !== tool.notes) { tool.notes = notes; removedVerificationNotes = true; }
      }
      if (Object.hasOwn(config,"requestMode")) {delete config.requestMode;removedNamespace=true;}
      if (Object.hasOwn(config, "namespace")) { delete config.namespace; removedNamespace = true; }
    }
    let initialized = false;
    for (const site of sites) {
      if (!Object.hasOwn(configs, site.id)) {
        // Never replace an unmigrated site with an empty configuration.
        if (site.packageId && site.packageId !== "__generic__") {
          throw new Error("缺少独立站点配置，请先用旧版完成迁移：" + site.name);
        }
        configs[site.id] = newSiteConfig();
        initialized = true;
      }
      configs[site.id] = validateSiteConfig(configs[site.id]);
    }
    const migrated = sites.filter(site => configs[site.id].draft);
    if (migrated.length) {
      for (const site of migrated) {
        const config = configs[site.id];
        mergeGenerated(config, config.draft, true);
        configs[site.id] = touchConfig(config);
      }
      await api.storage.local.set({ siteConfigs: configs });
    }
    if (sites.some(site => {
      const previous = state.siteConfigs?.[site.id];
      return (previous && JSON.stringify(previous.auth) !== JSON.stringify(configs[site.id].auth)) || previous?.analysis !== undefined || previous?.history !== undefined || [...(previous?.tools || []), ...(previous?.draft?.tools || [])]
        .some(tool => "pendingVerification" in tool || "annotations" in tool);
    })) {
      await api.storage.local.set({ siteConfigs: configs });
    }
    if (initialized || removedNamespace || removedVerificationNotes) {
      await api.storage.local.set({ siteConfigs: configs });
    }
    for(const site of sites) if(!groups.some(group=>group.id===site.groupId && group.workspaceId===site.workspaceId)) site.groupId="";
    let siteItems=state.siteItems;
    if(siteItems===undefined){
      siteItems=validateSiteItems(toSiteItems(sites,groups));
      await api.storage.local.set({siteItems,siteItemsVersion:1,workspaces,defaultWorkspaceId});
      if(api.storage.local.remove)await api.storage.local.remove(['sites','siteGroups']);
    }
    return { siteItems, sites, groups, configs, workspaces, defaultWorkspaceId };
  }
  function touchConfig(config) {
    const time = new Date().toISOString();
    config.updatedAt = time; config.revision++;

    return validateSiteConfig(config);
  }
  function mergeGenerated(config, draft, migrating = false) {
    const { auth, guide, ...definition } = draft;
    if (auth !== undefined) config.auth = auth;
    const validated = validateSiteConfig({ ...config, draft: { ...definition, guide: guide ?? "", createdAt: definition.createdAt || new Date().toISOString() } }).draft;
    const names = new Set(config.tools.map(tool => tool.name));
    for (const tool of validated.tools) {
      let name = tool.name;
      if (names.has(name) && !migrating) throw new BridgeError("TOOL_NAME_CONFLICT","生成工具与现有工具重名：" + name + "；请先核对该批是否已保存，再决定继续或修改",{phase:"configuration",outcome:"not_executed"});
      for (let suffix = 1; names.has(name); suffix++) name = tool.name + "_ai_" + suffix;
      names.add(name);
      config.tools.push({ ...tool, name, enabled: migrating ? false : true });
    }
    if (guide !== undefined && (!migrating || !config.guide)) config.guide = validated.guide;
    delete config.draft;
    return validated.summary;
  }
  async function mutate(siteId, expectedRevision, fn, fixedToken) {
    const state = await load(), config = state.configs[siteId];
    if (!state.sites.some(site => site.id === siteId)) throw new Error("站点不存在或已删除");
    if (expectedRevision !== undefined && config.revision !== expectedRevision) throw new BridgeError("REVISION_CONFLICT","本站点配置已更新，请重新读取后再保存",{phase:"configuration",outcome:"not_executed"});
    const next = await fn(config, state);
    state.configs[siteId] = validateSiteConfig(next);
    const { siteCredentials = {} } = await apiProvider().storage.local.get(["siteCredentials"]);
    const site = state.sites.find(item => item.id === siteId);
    if (next.auth?.source.type !== "fixed") delete siteCredentials[siteId];
    else if (fixedToken !== undefined) siteCredentials[siteId] = { value: fixedTokenSchema.parse(fixedToken), baseUrl: site.baseUrl };
    await write({ siteConfigs: state.configs, siteCredentials });
    return { revision: next.revision };
  }
  async function persistSite(siteInput, {guide, revision, pendingAuthorization, beforeSave} = {}, existingState) {
      const site = inputSite.parse(siteInput); site.baseUrl = normalizeBaseUrl(site.baseUrl);
      if (site.enabled && !await apiProvider().permissions.contains({ origins: [permissionPattern(site.baseUrl)] })) throw new Error("未获得站点访问权限");
      const state = existingState || await load();
      if (revision !== undefined && state.configs[site.id]?.revision !== revision) throw new Error("本站点配置已更新，请刷新后再保存");
      const nextGuide = guide === undefined ? undefined : siteGuideInput.parse(guide);
      const old = state.sites.find(item => item.id === site.id);
      site.workspaceId = requireSpace(state, old?.workspaceId ?? site.workspaceId);
      if (state.sites.some(item => item.workspaceId === site.workspaceId && item.baseUrl === site.baseUrl && item.id !== site.id)) throw new Error("该地址已添加");
      site.groupId=site.groupId===undefined?(old?.groupId||""):site.groupId;
      if(site.groupId&&!state.groups.some(group=>group.id===site.groupId)) throw new Error("分组不存在，请刷新后选择");
      const saved = { ...site, pendingAuthorization: pendingAuthorization ?? (site.enabled ? false : old?.pendingAuthorization === true) };
      state.sites = old ? state.sites.map(item => item.id === site.id ? { ...item, ...saved } : item) : [...state.sites, saved];
      if (!state.configs[site.id]) state.configs[site.id] = newSiteConfig();
      if (old?.baseUrl !== site.baseUrl && old) {
        for (const tool of state.configs[site.id].tools) tool.enabled = false;
        state.configs[site.id].auth = null;
        delete state.configs[site.id].draft;
        delete state.configs[site.id].analysis;
        touchConfig(state.configs[site.id]);
      }
      const { siteCredentials = {} } = await apiProvider().storage.local.get(["siteCredentials"]);
      if (old && old.baseUrl !== site.baseUrl) { delete siteCredentials[site.id]; }
      if (nextGuide !== undefined && state.configs[site.id].guide !== nextGuide) {
        state.configs[site.id].guide = nextGuide;
        state.configs[site.id] = touchConfig(state.configs[site.id]);
      }
      if (beforeSave && old && (old.baseUrl !== site.baseUrl || !site.enabled)) await beforeSave(old);
      await write({ sites: state.sites, siteConfigs: state.configs, siteCredentials });
      return { siteId: site.id };
  }
  function deletionPreview(state, id) {
    const group = state.groups.find(item => item.id === id);
    if (!group) throw new Error("分组不存在，请刷新后重试");
    const ids = groupBranch(state.groups, id), sites = state.sites.filter(site => ids.has(site.groupId));
    return { groupId: id, name: group.name, parentId: group.parentId, groupCount: ids.size,
      siteCount: sites.length, toolCount: sites.reduce((sum, site) => sum + state.configs[site.id].tools.length, 0),
      snapshot: JSON.stringify({groups: state.groups.filter(item => ids.has(item.id)), sites: sites.map(site => ({...site, revision:state.configs[site.id].revision}))}) };
  }
  function requireSpace(state, id = state.defaultWorkspaceId) {
    if (!state.workspaces.some(space => space.id === id)) throw new Error("工作空间不存在，请创建或选择工作空间");
    return id;
  }
  return {
    load: () => serial(load),
    reorderItems: (input,workspaceId,parentId) => serial(async()=>{
      const ids=z.array(z.string().min(1)).parse(input),state=await load();
      requireSpace(state,workspaceId);
      const scoped=state.siteItems.filter(item=>item.workspaceId===workspaceId&&item.parentId===parentId);
      if(ids.length!==scoped.length||new Set(ids).size!==ids.length||ids.some(id=>!scoped.some(x=>x.id===id)))throw new Error('目录内容已改变，请刷新后重试');
      const ordered=ids.map(id=>scoped.find(x=>x.id===id));
      await apiProvider().storage.local.set({siteItems:state.siteItems.map(item=>scoped.includes(item)?ordered.shift():item)});
      return {saved:true};
    }),
    importTransfer: (data, targetWorkspaceId, stop) => serial(async () => {
      const state = await load();
      const {next,changedAddresses,data:incomingData} = mergeTransfer(state,data,targetWorkspaceId);
      const {siteCredentials={}} = await apiProvider().storage.local.get(["siteCredentials"]);
      for (const incoming of incomingData.sites) {
        const old=state.sites.find(s=>s.id===incoming.id);
        if(old) await stop(old);
        if(changedAddresses.includes(incoming.id)||next.configs[incoming.id].auth?.source.type!=="fixed") delete siteCredentials[incoming.id];
      }
      await write({workspaces:next.workspaces,defaultWorkspaceId:next.defaultWorkspaceId,siteItems:next.siteItems,siteConfigs:next.configs,siteCredentials});
      return {saved:true};
    }),
    credentialStatus: async sites => {
      const { siteCredentials = {} } = await apiProvider().storage.local.get("siteCredentials");
      return Object.fromEntries(sites.map(site => [site.id, Boolean(siteCredentials[site.id]?.value && siteCredentials[site.id].baseUrl === site.baseUrl)]));
    },
    fixedToken: async (siteId, baseUrl) => {
      const { siteCredentials = {} } = await apiProvider().storage.local.get("siteCredentials");
      const saved = siteCredentials[siteId];
      if (!saved?.value || saved.baseUrl !== baseUrl) throw new BridgeError("TOKEN_NOT_CONFIGURED","固定 Token 尚未配置，请在管理页填写",{phase:"authentication",outcome:"not_executed"});
      return saved.value;
    },
    saveWorkspace: input => serial(async () => {
      const {id,name} = z.object({id:z.string().optional(),name:z.string().trim().min(1).max(80)}).strict().parse(input);
      const state = await load();
      if (id) requireSpace(state,id);
      if (state.workspaces.some(space => space.id !== id && space.name.toLowerCase() === name.toLowerCase())) throw new Error("工作空间名称已存在");
      const space = {id:id || crypto.randomUUID(),name};
      await write({
        workspaces:id ? state.workspaces.map(item => item.id === id ? space : item) : [...state.workspaces,space],
        defaultWorkspaceId:state.defaultWorkspaceId || space.id,
      });
      return space;
    }),
    setDefaultWorkspace: id => serial(async () => {
      z.string().min(1).parse(id);
      requireSpace(await load(),id);
      await write({defaultWorkspaceId:id});
    }),
    deleteWorkspace: (id, replacement, stop) => serial(async () => {
      z.string().min(1).parse(id);
      const state = await load();
      requireSpace(state,id);
      const workspaces = state.workspaces.filter(space => space.id !== id);
      let defaultWorkspaceId = state.defaultWorkspaceId;
      if (id === defaultWorkspaceId) {
        if (workspaces.length && !workspaces.some(space => space.id === replacement)) throw new Error("请选择新的 AI 默认空间");
        defaultWorkspaceId = workspaces.length ? replacement : "";
      }
      const {siteCredentials = {}} = await apiProvider().storage.local.get(["siteCredentials"]);
      for (const site of state.sites.filter(site => site.workspaceId === id)) {
        await stop(site);
        delete state.configs[site.id];
        delete siteCredentials[site.id];
      }
      await write({workspaces,defaultWorkspaceId,sites:state.sites.filter(site => site.workspaceId !== id),
        siteGroups:state.groups.filter(group => group.workspaceId !== id),siteConfigs:state.configs,siteCredentials});
    }),
    saveGroup: input => serial(async () => {
      const args = z.object({id:z.string().min(1).max(80).optional(),name:z.string().trim().min(1).max(80),parentId:z.string().max(80).optional(),workspaceId:z.string().optional()}).strict().parse(input);
      const state = await load(), old = state.groups.find(group => group.id === args.id);
      if (args.id && !old) throw new Error("分组已删除，请刷新");
      const workspaceId = requireSpace(state, old?.workspaceId ?? args.workspaceId);
      const group = {workspaceId,id:args.id || crypto.randomUUID(), name:args.name, parentId:args.parentId ?? old?.parentId ?? ""};
      validateGroupParent(state.groups.filter(item => item.workspaceId === workspaceId), group.id, group.parentId);
      if (state.groups.some(item => item.workspaceId === workspaceId && item.parentId === group.parentId && item.name === group.name && item.id !== group.id)) throw new Error("同级分组名称已存在");
      if (!old && state.groups.length >= 1000) throw new Error("分组最多1000个");
      await write({siteGroups:old ? state.groups.map(item => item.id === group.id ? group : item) : [...state.groups,group]});
      return group;
    }),
    groupCards: input => serial(async () => {
      const args = z.object({name:z.string().trim().min(1).max(80),parentId:z.string().max(80),source:z.object({kind:z.enum(["site","group"]),id:z.string().min(1)}).strict(),targetSiteId:z.string().min(1)}).strict().parse(input);
      const state = await load(), target = state.sites.find(site => site.id === args.targetSiteId);
      const source = args.source.kind === "site" ? state.sites.find(site => site.id === args.source.id) : state.groups.find(group => group.id === args.source.id);
      if (!source || !target || source.workspaceId !== target.workspaceId) throw new Error("卡片已删除，请刷新后重试");
      if (args.source.kind === "site" && source.id === target.id) throw new Error("不能将站点与自身合并");
      const sourceParent = args.source.kind === "site" ? source.groupId || "" : source.parentId || "";
      if (sourceParent !== args.parentId || (target.groupId || "") !== args.parentId) throw new Error("卡片位置已变化，请刷新后重新拖动");
      if (args.parentId && !state.groups.some(group => group.id === args.parentId)) throw new Error("上级分组已删除，请刷新后重试");
      if (state.groups.length >= 1000) throw new Error("分组最多1000个");
      if (state.groups.some(group => group.workspaceId === target.workspaceId && group.parentId === args.parentId && group.name === args.name && !(args.source.kind === "group" && group.id === source.id))) throw new Error("同级分组名称已存在");
      const group = {workspaceId:target.workspaceId,id:crypto.randomUUID(),name:args.name,parentId:args.parentId};
      const groups = [...state.groups.map(item => args.source.kind === "group" && item.id === source.id ? {...item,parentId:group.id} : item),group];
      const sites = state.sites.map(site => site.id === target.id || (args.source.kind === "site" && site.id === source.id) ? {...site,groupId:group.id} : site);
      // Create the folder and move both cards in one write; tools and credentials are untouched.
      await write({siteGroups:groups,sites});
      return {groupId:group.id,name:group.name,parentId:group.parentId};
    }),
    moveGroup: input => serial(async () => {
      const args = z.object({groupId:z.string().min(1),parentId:z.string().max(80)}).strict().parse(input);
      const state = await load(), group = state.groups.find(item => item.id === args.groupId);
      if (!group) throw new Error("分组已删除，请刷新后重试");
      validateGroupParent(state.groups.filter(item => item.workspaceId === group.workspaceId), group.id, args.parentId);
      if (state.groups.some(item => item.workspaceId === group.workspaceId && item.id !== group.id && item.parentId === args.parentId && item.name === group.name)) throw new Error("目标位置已有同名分组，请先重命名");
      await write({siteGroups:state.groups.map(item => item.id === group.id ? {...item,parentId:args.parentId} : item)});
      return {moved:group.parentId !== args.parentId};
    }),
    previewDeleteGroup: id => serial(async () => deletionPreview(await load(), id)),
    deleteGroup: (id, options = {}, beforeDelete = async () => {}) => serial(async () => {
      if (typeof id !== "string" || !id) throw new Error("不能删除未分组");
      const args = z.object({cascade:z.boolean().default(false),confirmation:z.string().optional(),snapshot:z.string().optional()}).strict().parse(options);
      const state = await load(), preview = deletionPreview(state, id), parentId = preview.parentId;
      const branch = groupBranch(state.groups,id);
      if (!args.cascade) {
        const promoted = state.groups.filter(group => group.parentId === id);
        if (promoted.some(group => state.groups.some(other => other.id !== id && other.parentId === parentId && other.name === group.name))) throw new Error("上级存在同名分组，请先重命名子分组再保留子项删除");
        await write({siteGroups:state.groups.filter(group => group.id !== id).map(group => group.parentId === id ? {...group,parentId} : group),
          sites:state.sites.map(site => site.groupId === id ? {...site,groupId:parentId} : site)});
        return {deleted:true,cascade:false,movedCount:state.sites.filter(site => site.groupId === id).length,parentId};
      }
      if (args.confirmation !== preview.name) throw new Error("请输入准确的分组名称确认全部删除");
      if (args.snapshot !== preview.snapshot) throw new Error("分组内容已变化，请重新打开删除窗口核对影响范围");
      const removedSites = state.sites.filter(site => branch.has(site.groupId));
      const {siteCredentials = {}} = await apiProvider().storage.local.get(["siteCredentials"]);
      for (const site of removedSites) { delete state.configs[site.id]; delete siteCredentials[site.id]; }
      await beforeDelete(removedSites);
      await write({siteGroups:state.groups.filter(group => !branch.has(group.id)),sites:state.sites.filter(site => !branch.has(site.groupId)),siteConfigs:state.configs,siteCredentials});
      return {deleted:true,cascade:true,parentId,groupCount:preview.groupCount,siteCount:preview.siteCount,toolCount:preview.toolCount};
    }),
    reorderGroups: (ids, workspaceId)=>serial(async()=>{
      const state=await load();
      const scoped = state.groups.filter(item => item.workspaceId === requireSpace(state, workspaceId));
      if(!Array.isArray(ids)||ids.length!==scoped.length||new Set(ids).size!==ids.length||ids.some(id=>!scoped.some(group=>group.id===id))) throw new Error("分组列表已改变，请刷新后重新排序");
      const ordered = ids.map(id => scoped.find(item => item.id === id));
      await write({siteGroups:state.groups.map(item => scoped.includes(item) ? ordered.shift() : item)});return {saved:true};
    }),
    renameSite: input => serial(async () => {
      const args = z.object({siteId:z.string().min(1),name:z.string().trim().min(1).max(80)}).strict().parse(input);
      const state = await load();
      if (!state.sites.some(site => site.id === args.siteId)) throw new Error("站点已删除，请刷新后重试");
      await write({sites:state.sites.map(site => site.id === args.siteId ? {...site,name:args.name} : site)});
      return {siteId:args.siteId,name:args.name};
    }),
    moveToGroup: input => serial(async () => {
      const args = z.object({ siteId: z.string().min(1), groupId: z.string().max(80) }).strict().parse(input);
      const state = await load(), site = state.sites.find(item => item.id === args.siteId);
      if (!site) throw new Error("站点已删除，请刷新后重试");
      if (args.groupId && !state.groups.some(group => group.id === args.groupId && group.workspaceId === site.workspaceId)) throw new Error("分组已删除，请刷新后重试");
      if (site.groupId === args.groupId) return { moved: false };
      await write({ sites: state.sites.map(item => item.id === args.siteId ? { ...item, groupId: args.groupId } : item) });
      return { moved: true };
    }),
    createPending: input => serial(async () => {
      const params = inputSite.pick({ name: true, baseUrl: true, groupId:true,workspaceId:true }).parse(input);
      const baseUrl = normalizeBaseUrl(params.baseUrl), state = await load();
      const workspaceId = requireSpace(state, params.workspaceId);
      if(params.groupId&&!state.groups.some(group=>group.id===params.groupId && group.workspaceId===workspaceId)) throw new Error("分组不存在，请先查询分组");
      const existing = state.sites.find(site => site.workspaceId === workspaceId && site.baseUrl === baseUrl);
      if (existing) return { created: false, site: existing };
      const site = { workspaceId, id: crypto.randomUUID(), name: params.name, baseUrl, enabled: false, allowWrite: false, pendingAuthorization: true, groupId:params.groupId||"" };
      state.sites.push(site); state.configs[site.id] = newSiteConfig();
      await write({ sites: state.sites, siteConfigs: state.configs });
      return { created: true, site };
    }),
    enablePending: (siteId, baseUrl) => serial(async () => {
      const state = await load();
      const site = state.sites.find(item => item.id === siteId);
      if (!site || !site.pendingAuthorization || site.baseUrl !== baseUrl) return false;
      if (!await apiProvider().permissions.contains({ origins: [permissionPattern(site.baseUrl)] })) return false;
      site.enabled = true;
      site.pendingAuthorization = false;
      await write({ sites: state.sites });
      return true;
    }),
    upsert: (siteInput, options) => serial(() => persistSite(siteInput, options)),
    updateSite: (input, beforeSave) => serial(async () => {
      const args=z.object({siteId:z.string().min(1),changes:inputSite.omit({id:true,allowWrite:true,workspaceId:true}).partial().strict().refine(value=>Object.values(value).some(v=>v!==undefined),"至少提供一个修改字段")}).strict().parse(input);
      const state=await load(),old=state.sites.find(site=>site.id===args.siteId);
      if(!old) throw new Error("站点不存在或已删除");
      const changes=Object.fromEntries(Object.entries(args.changes).filter(([,value])=>value!==undefined));
      if(changes.baseUrl!==undefined) changes.baseUrl=normalizeBaseUrl(changes.baseUrl);
      const next={...old,...changes},addressChanged=next.baseUrl!==old.baseUrl;
      if(next.groupId&&!state.groups.some(group=>group.id===next.groupId&&group.workspaceId===old.workspaceId)) throw new Error("分组不存在，请刷新后选择");
      if(state.sites.some(site=>site.id!==old.id&&site.workspaceId===old.workspaceId&&site.baseUrl===next.baseUrl)) throw new Error("该地址已添加");
      if(!addressChanged && changes.enabled===undefined) {
        await write({sites:state.sites.map(site=>site.id===next.id?next:site)});
      } else {
        const granted=await apiProvider().permissions.contains({origins:[permissionPattern(next.baseUrl)]});
        if(changes.enabled===true&&!granted) throw new Error("未获得站点访问权限，请先在 Chrome 授权，再启用站点");
        const pendingAuthorization=changes.enabled===false?false:!granted&&(old.enabled||old.pendingAuthorization===true);
        if(!granted) next.enabled=false;
        const siteInput={id:next.id,name:next.name,baseUrl:next.baseUrl,enabled:next.enabled,allowWrite:next.allowWrite??false,groupId:next.groupId||""};
        // Use the same URL-change cleanup and revision handling as the UI.
        await persistSite(siteInput,{pendingAuthorization,beforeSave},state);
        next.pendingAuthorization=pendingAuthorization;
      }
      return {siteId:next.id,name:next.name,baseUrl:next.baseUrl,groupId:next.groupId||"",enabled:next.enabled,pendingAuthorization:next.pendingAuthorization===true,revision:state.configs[next.id].revision,addressChanged,updated:true};
    }),
    reorder: (input, workspaceId) => serial(async () => {
      const ids = z.array(z.string().min(1)).parse(input), state = await load();
      const scoped = state.sites.filter(item => item.workspaceId === requireSpace(state, workspaceId));
      const byId = new Map(scoped.map(site => [site.id, site]));
      if (ids.length !== scoped.length || new Set(ids).size !== ids.length || ids.some(id => !byId.has(id))) {
        throw new Error("站点列表已变化或排序无效，请刷新后重新排序");
      }
      const ordered = ids.map(id => scoped.find(item => item.id === id));
      await write({ sites: state.sites.map(item => scoped.includes(item) ? ordered.shift() : item) });
      return { ok: true };
    }),
    batchSites: (input, stop) => serial(async () => {
      const { mode, targets, groupId } = z.object({
        mode: z.enum(["enable", "disable", "move", "delete"]),
        groupId: z.string().optional(),
        targets: z.array(z.object({
          id: z.string().min(1), name: z.string(), baseUrl: z.string(),
          groupId: z.string(), enabled: z.boolean(), revision: z.number().int(),
        }).strict()).min(1),
      }).strict().parse(input);
      const state = await load();
      const byId = new Map(state.sites.map(site => [site.id, site]));
      const ids = new Set(targets.map(target => target.id));
      if (ids.size !== targets.length) throw new Error("batch.stale");
      if (mode === "move" && groupId !== "" && !state.groups.some(g => g.id === groupId))
        throw new Error("batch.stale");
      const selected = targets.map(target => {
        const site = byId.get(target.id);
        if (!site || site.name !== target.name || site.baseUrl !== target.baseUrl ||
            (site.groupId || "") !== target.groupId || site.enabled !== target.enabled ||
            state.configs[site.id].revision !== target.revision) throw new Error("batch.stale");
        return site;
      });
      if (mode === "enable") {
        const origins = [...new Set(selected.map(site => permissionPattern(site.baseUrl)))];
        if (!await apiProvider().permissions.contains({ origins })) throw new Error("batch.needAccess");
      }
      if (mode === "disable" || mode === "delete") {
        for (const site of selected) await stop(site);
      }
      if (mode === "delete") {
        const { siteCredentials = {} } = await apiProvider().storage.local.get(["siteCredentials"]);
        for (const id of ids) {
          delete state.configs[id];
          delete siteCredentials[id];
        }
        await write({ sites: state.sites.filter(site => !ids.has(site.id)), siteConfigs: state.configs, siteCredentials });
      } else {
        for (const site of selected) {
          if (mode === "move") site.groupId = groupId;
          else {
            site.enabled = mode === "enable";
            site.pendingAuthorization = false;
          }
        }
        await write({ sites: state.sites });
      }
      return { count: selected.length };
    }),
    remove: (siteId, expected) => serial(async () => {
      const state = await load();
      const target = state.sites.find(site => site.id === siteId);
      if (expected) {
        if (!target) return { ok: true, deleted: false, siteId };
        if (target.name !== expected.name || target.baseUrl !== normalizeBaseUrl(expected.baseUrl)) {
          throw new Error("站点名称或地址不匹配，未删除；请核对当前站点信息");
        }
      }
      state.sites = state.sites.filter(site => site.id !== siteId); delete state.configs[siteId];
      const { siteCredentials = {} } = await apiProvider().storage.local.get(["siteCredentials"]); delete siteCredentials[siteId];
      await write({ sites: state.sites, siteConfigs: state.configs, siteCredentials });
      return { ok: true, deleted: Boolean(target), siteId };
    }),
    saveTool: (siteId, revision, originalName, input) => serial(() => mutate(siteId, revision, config => {
      const tool = siteToolSchema.parse(input);
      if (originalName && !config.tools.some(item => item.name === originalName)) throw new Error("工具已删除或更名，请刷新");
      if (config.tools.some(item => item.name === tool.name && item.name !== originalName)) throw new Error("工具名称已存在");
      config.tools = originalName ? config.tools.map(item => item.name === originalName ? tool : item) : [...config.tools, tool];
      return touchConfig(config);
    })),
    deleteTool: (siteId, revision, name) => serial(() => mutate(siteId, revision, config => {
      if (!config.tools.some(tool => tool.name === name)) throw new Error("目标工具不存在，请重新读取本站点配置");
      config.tools = config.tools.filter(tool => tool.name !== name);
      return touchConfig(config);
    })),
    deleteTools: (siteId, revision, names) => serial(() => mutate(siteId, revision, config => {
      const targets = new Set(names);
      if (!targets.size || targets.size !== names.length) throw new Error("请提供非空且不重复的工具名称");
      const available = new Set(config.tools.map(tool => tool.name));
      const missing = names.filter(name => !available.has(name));
      if (missing.length) throw new Error("目标工具不存在：" + missing.join("、"));
      config.tools = config.tools.filter(tool => !targets.has(tool.name));
      return touchConfig(config);
    })),
    saveAuth: (siteId, revision, auth, fixedToken) => serial(() => mutate(siteId, revision, config => {
      config.auth = auth;
      return touchConfig(config);
    }, fixedToken)),
    saveGuide: (siteId, revision, guide) => serial(() => mutate(siteId, revision, config => {
      config.guide = siteGuideInput.parse(guide);
      return touchConfig(config);
    })),
    saveDraft: (siteId, revision, draft) => serial(() => mutate(siteId, revision, config => {
      if (draft.guide !== undefined) siteGuideInput.parse(draft.guide);
      mergeGenerated(config, draft);
      return touchConfig(config);
    })),

  };
}

export function createSiteStore(apiProvider){
  const cache=new Map();
  function inner(id){if(!cache.has(id))cache.set(id,createScopedSiteStore(()=>workspaceAPI(apiProvider(),id)));return cache.get(id);}
  const run=fn=>serializeStorage(apiProvider(),fn);
  async function invoke(id,key,args,raw){
    if(raw.lockedWorkspaceIds?.includes(id)) {
      if(key==='enablePending')return false;
      if(!['load','credentialStatus','fixedToken','previewDeleteGroup'].includes(key))assertWorkspaceUnlocked(raw,id);
    }
    const subscription=subscriptionForWorkspace(raw.subscriptions,id);
    if(subscription){
      const allowed=['load','credentialStatus','fixedToken','enablePending','saveAuth','setDefaultWorkspace'];
      if(key==='batchSites' && ['enable','disable'].includes(args[0]?.mode)) allowed.push(key);
      if(key==='upsert'){
        const old=raw.siteItems.find(s=>s.workspaceId===id&&s.id===args[0]?.id),input=args[0];
        if(!old||input.name!==old.name||normalizeBaseUrl(input.baseUrl)!==old.baseUrl||(input.groupId??old.parentId)!==old.parentId||args[1]?.guide!==undefined)throw new Error('订阅内容只读，请先复制为本地内容');
      }else if(!allowed.includes(key))throw new Error('订阅内容只读，请先复制为本地内容');
    }
    const result=await inner(id)[key](...args);
    if(subscription&&key==='saveAuth'){
      const subscriptions=structuredClone(raw.subscriptions),record=subscriptions[subscription.id];record.localAuth??={};record.localAuth[id]=[...new Set([...(record.localAuth[id]||[]),args[0]])];await apiProvider().storage.local.set({subscriptions});
    }
    return result;
  }
  const scoped=id=>new Proxy({}, {get(_,key){if(key==='then')return undefined;if(key==='workspaceId')return id;if(key==='forWorkspace')return scoped;if(key==='loadAll')return root.load;return (...args)=>run(async()=>{const raw=await migrateWorkspaceData(apiProvider());if(!raw.workspaces.some(w=>w.id===id))throw new Error('工作空间不存在');return invoke(id,key,args,raw);});}});
  async function loadAll(){
    let raw=await migrateWorkspaceData(apiProvider());const states=[];
    for(const w of raw.workspaces)states.push(await inner(w.id).load());
    raw=await apiProvider().storage.local.get(null);
    const configsByWorkspace=Object.fromEntries(states.map((state,index)=>[raw.workspaces[index].id,state.configs]));
    return {lockedWorkspaceIds:raw.lockedWorkspaceIds||[],subscriptions:raw.subscriptions||{},workspaces:raw.workspaces,defaultWorkspaceId:raw.defaultWorkspaceId,siteItems:raw.siteItems,sites:states.flatMap(s=>s.sites),groups:states.flatMap(s=>s.groups),configs:configsByWorkspace[raw.defaultWorkspaceId]||{},configsByWorkspace};
  }
  const root=new Proxy({}, {get(_,key){
    if(key==='then')return undefined;
    if(key==='forWorkspace')return scoped;
    if(key==='directory')return ()=>run(()=>migrateWorkspaceData(apiProvider()));
    if(key==='loadAll'||key==='load')return ()=>run(loadAll);
    if(key==='setWorkspaceLock')return (id,locked)=>run(async()=>{
      const raw=await migrateWorkspaceData(apiProvider());
      z.boolean().parse(locked);
      if(!raw.workspaces.some(w=>w.id===id))throw new Error('工作空间不存在');
      const ids=new Set(raw.lockedWorkspaceIds||[]);
      if(locked)ids.add(id);else ids.delete(id);
      await apiProvider().storage.local.set({lockedWorkspaceIds:[...ids]});
      return {saved:true};
    });
    if(key==='reorderWorkspaces')return input=>run(async()=>{
      const ids=z.array(z.string().min(1)).parse(input),raw=await migrateWorkspaceData(apiProvider());
      if(ids.length!==raw.workspaces.length||new Set(ids).size!==ids.length||ids.some(id=>!raw.workspaces.some(w=>w.id===id)))throw new Error('工作空间列表已变化，请刷新后重试');
      await apiProvider().storage.local.set({workspaces:ids.map(id=>raw.workspaces.find(w=>w.id===id))});
      return {saved:true};
    });
    if(key==='applySubscription')return (record,selected,expected,stop,remove=false)=>run(async()=>{
      const raw=await migrateWorkspaceData(apiProvider());
      if(!equal({workspaces:raw.workspaces,siteItems:raw.siteItems,siteConfigs:raw.siteConfigs,siteCredentials:raw.siteCredentials,subscriptions:raw.subscriptions},expected))throw new Error('本机配置已变化，请重新检查订阅');
      const old=raw.subscriptions?.[record.id],subscriptions={...raw.subscriptions},ids=new Set(Object.values(old?.spaces||{}).map(x=>x.workspaceId));
      for(const id of ids)assertWorkspaceUnlocked(raw,id);
      if(remove){delete subscriptions[record.id];if(selected==='keep'){await apiProvider().storage.local.set({subscriptions});return {saved:true};}}
      const data=remove?{workspaces:[],groups:[],sites:[],itemOrder:[]}:parseTransfer(remapSubscription(selected,record));
      const workspaces=[...raw.workspaces.filter(w=>!ids.has(w.id)),...data.workspaces],siteItems=raw.siteItems.filter(i=>!ids.has(i.workspaceId)),siteConfigs={...raw.siteConfigs},siteCredentials={...raw.siteCredentials};
      for(const id of ids){delete siteConfigs[id];delete siteCredentials[id];}
      for(const w of data.workspaces){siteConfigs[w.id]={};siteCredentials[w.id]={};}
      for(const g of data.groups)siteItems.push({...g,type:'group'});
      for(const site of data.sites){
        const prev=raw.siteItems.find(i=>i.workspaceId===site.workspaceId&&i.id===site.id),same=prev?.type==='site'&&prev.baseUrl===site.baseUrl,config=raw.siteConfigs?.[site.workspaceId]?.[site.id],localAuth=same&&record.localAuth?.[site.workspaceId]?.includes(site.id);
        if(raw.workspaces.some(w=>w.id===site.workspaceId)&&!ids.has(site.workspaceId))throw new Error('订阅空间标识冲突');
        siteItems.push({id:site.id,type:'site',workspaceId:site.workspaceId,parentId:site.groupId,name:site.name,baseUrl:site.baseUrl,enabled:same?prev.enabled:false,pendingAuthorization:same?prev.pendingAuthorization:true,allowWrite:false});
        siteConfigs[site.workspaceId][site.id]=newSiteConfig({guide:site.guide,tools:site.tools,auth:localAuth?config.auth:site.auth,revision:(config?.revision||0)+1});
        if(!same&&record.localAuth?.[site.workspaceId])record.localAuth[site.workspaceId]=record.localAuth[site.workspaceId].filter(id=>id!==site.id);
        const credential=raw.siteCredentials?.[site.workspaceId]?.[site.id];if(same&&credential&&siteConfigs[site.workspaceId][site.id].auth?.source.type==='fixed')siteCredentials[site.workspaceId][site.id]=credential;
      }
      const order=new Map((data.itemOrder||[]).map((k,i)=>[k,i]));const own=siteItems.filter(i=>data.workspaces.some(w=>w.id===i.workspaceId)).sort((a,b)=>(order.get(JSON.stringify([a.workspaceId,a.id]))??Infinity)-(order.get(JSON.stringify([b.workspaceId,b.id]))??Infinity));
      const ordered=[...siteItems.filter(i=>!data.workspaces.some(w=>w.id===i.workspaceId)),...own];
      for(const site of raw.siteItems.filter(i=>i.type==='site'&&ids.has(i.workspaceId))){const next=ordered.find(i=>i.workspaceId===site.workspaceId&&i.id===site.id);if(!next||next.baseUrl!==site.baseUrl||!equal(raw.siteConfigs?.[site.workspaceId]?.[site.id]?.auth,siteConfigs[site.workspaceId]?.[site.id]?.auth))await stop(site);}
      if(!remove)subscriptions[record.id]=record;
      const defaultWorkspaceId=workspaces.some(w=>w.id===raw.defaultWorkspaceId)?raw.defaultWorkspaceId:workspaces[0]?.id||'';
      await apiProvider().storage.local.set({workspaces,defaultWorkspaceId,siteItems:ordered,siteConfigs,siteCredentials,subscriptions});return {saved:true};
    });
    if(key==='cloudSnapshot')return ()=>run(async()=>{const state=await loadAll(),raw=await apiProvider().storage.local.get(null);return makeBackup(state,raw);});
    if(key==='applyCloudSnapshot')return (backup,expected,cloudState,stop)=>run(async()=>{
      const checked=validateBackup(backup),data=parseTransfer(checked.data),state=await loadAll(),raw=await apiProvider().storage.local.get(null);
      const current=makeBackup(state,raw);
      if(!equal(current,expected))throw new Error('本机配置已变化，请重新同步');
      assertCloudPreservesLocks(current,checked);
      const configs={},credentials={},items=[];
      for(const w of data.workspaces){configs[w.id]={};credentials[w.id]={};}
      for(const g of data.groups)items.push({...g,type:'group'});
      for(const s of data.sites){
        const old=state.sites.find(x=>x.workspaceId===s.workspaceId&&x.id===s.id),oldConfig=state.configsByWorkspace[s.workspaceId]?.[s.id],sameAddress=old?.baseUrl===s.baseUrl;
        items.push({id:s.id,type:'site',workspaceId:s.workspaceId,parentId:s.groupId,name:s.name,baseUrl:s.baseUrl,enabled:sameAddress?old.enabled:false,pendingAuthorization:sameAddress?old.pendingAuthorization:true,allowWrite:old?.allowWrite??false});
        const same=oldConfig&&equal({guide:oldConfig.guide,auth:oldConfig.auth,tools:oldConfig.tools},{guide:s.guide,auth:s.auth,tools:s.tools});
        configs[s.workspaceId][s.id]=same?oldConfig:newSiteConfig({guide:s.guide,auth:s.auth,tools:s.tools,revision:(oldConfig?.revision||0)+1});
      }
      for(const c of checked.credentials)credentials[c.workspaceId][c.siteId]={value:c.value,baseUrl:c.baseUrl};
      const order=new Map((data.itemOrder||[]).map((key,index)=>[key,index]));items.sort((a,b)=>(order.get(JSON.stringify([a.workspaceId,a.id]))??Infinity)-(order.get(JSON.stringify([b.workspaceId,b.id]))??Infinity));
      for(const site of state.sites){const next=data.sites.find(s=>s.workspaceId===site.workspaceId&&s.id===site.id);if(!next||next.baseUrl!==site.baseUrl||!equal(next.auth,state.configsByWorkspace[site.workspaceId][site.id].auth))await stop(site);}
      await apiProvider().storage.local.set({workspaces:data.workspaces,lockedWorkspaceIds:checked.lockedWorkspaceIds||[],defaultWorkspaceId:checked.defaultWorkspaceId,siteItems:items,siteItemsVersion:2,workspaceDataVersion:1,siteConfigs:configs,siteCredentials:credentials,uiPreferences:checked.preferences,subscriptions:checked.subscriptions,...(cloudState?{cloudSync:{...cloudState,shares:checked.shares??cloudState.shares}}:{})});
      return {saved:true};
    });
    if(key==='importTransfer')return (data,targetWorkspaceId,stop)=>run(async()=>{
      const state=await loadAll();
      for(const w of parseTransfer(data).workspaces){
        const id=targetWorkspaceId??w.id;
        assertWorkspaceUnlocked(state,id);
        if(subscriptionForWorkspace(state.subscriptions,id))throw new Error('订阅内容只读，请先复制为本地内容');
      }
      const {next,changedAddresses,data:incoming}=mergeTransfer(state,data,targetWorkspaceId);
      const raw=await apiProvider().storage.local.get(null),credentials=structuredClone(raw.siteCredentials||{});
      for(const site of incoming.sites){const wid=targetWorkspaceId??site.workspaceId,old=state.sites.find(s=>s.id===site.id&&s.workspaceId===wid);if(old)await stop(old);if(old?.baseUrl!==site.baseUrl||next.configsByWorkspace[wid][site.id].auth?.source.type!=='fixed')delete (credentials[wid]||{})[site.id];}
      await apiProvider().storage.local.set({siteItems:next.siteItems,siteConfigs:next.configsByWorkspace,workspaces:next.workspaces,defaultWorkspaceId:next.defaultWorkspaceId,siteCredentials:credentials});return {saved:true, imported:incoming.sites.map(s=>({workspaceId:targetWorkspaceId??s.workspaceId,id:s.id}))};
    });
    return (...args)=>run(async()=>{
      const raw=await migrateWorkspaceData(apiProvider());
      let id=raw.defaultWorkspaceId;
      if(key==='deleteWorkspace')id=args[0];
      if(['createPending','saveGroup'].includes(key))id=args[0]?.workspaceId??id;
      if(key==='upsert')id=args[0]?.workspaceId??id;
      if(['reorderItems','reorderGroups','reorder'].includes(key))id=args[1]??id;
      if(key==='saveWorkspace'){
        const input=args[0];
        assertWorkspaceUnlocked(raw,input?.id);
        const subscription=subscriptionForWorkspace(raw.subscriptions,input?.id);
        if(subscription){const subscriptions=structuredClone(raw.subscriptions),record=subscriptions[subscription.id],sourceId=Object.keys(record.spaces).find(k=>record.spaces[k].workspaceId===input.id),mapping=record.spaces[sourceId];let name=z.string().trim().min(1).max(80).parse(input.name);if(input.clearAlias){delete mapping.alias;name=record.source.workspaces.find(w=>w.id===sourceId)?.name||name;}else mapping.alias=name;await apiProvider().storage.local.set({subscriptions,workspaces:raw.workspaces.map(w=>w.id===input.id?{...w,name}:w)});return {id:input.id,name};}
        return inner(id)[key](...args);
      }
      if(key==='setDefaultWorkspace')return inner(id)[key](...args);
      if(!raw.workspaces.some(w=>w.id===id))throw new Error('工作空间不存在，请创建或选择工作空间');
      if(key==='deleteWorkspace'){
        assertWorkspaceUnlocked(raw,id);
        const result=await inner(id)[key](...args),subscription=subscriptionForWorkspace(raw.subscriptions,id);
        if(subscription){const subscriptions=structuredClone(raw.subscriptions),record=subscriptions[subscription.id],source=Object.keys(record.spaces).find(k=>record.spaces[k].workspaceId===id);record.scope.excludedSpaces=[...new Set([...(record.scope.excludedSpaces||[]),source])];await apiProvider().storage.local.set({subscriptions});}return result;
      }
      return invoke(id,key,args,raw);
    });
  }});
  return root;
}
