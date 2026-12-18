import test from 'node:test';
import assert from 'node:assert/strict';
import {selectRequestTab} from '../extension/request-tab.js';
import {createSiteOpener} from '../extension/site-opener.js';
const site={baseUrl:'https://site.test/app'};

test('并发请求只创建一个后台页签并等待加载，复用时不激活',async()=>{
 const tabs=[];let created=0;let reads=0;
 const api={tabs:{query:async()=>tabs,create:async options=>{created++;assert.equal(options.active,false);const tab={id:1,pendingUrl:options.url,status:'loading',active:false};tabs.push(tab);return tab;},get:async()=>{reads++;if(reads>2)Object.assign(tabs[0],{url:site.baseUrl,status:'complete',pendingUrl:undefined});return {...tabs[0]};}}};
 const open=createSiteOpener(()=>api);
 const result=await Promise.all([selectRequestTab(api,site,open),selectRequestTab(api,site,open)]);
 assert.equal(created,1);assert.ok(result.every(tab=>tab.status==='complete'));
 await selectRequestTab(api,site,open);assert.equal(created,1);
});

test('捕获认证来源页签消失时不借用其他页签或新建',async()=>{
 let created=false;
 await assert.rejects(selectRequestTab({tabs:{query:async()=>[{id:2,url:site.baseUrl}]}},site,async()=>{created=true;},1),error=>error.code==='PAGE_REQUIRED');
 assert.equal(created,false);
});

test('加载后跳到外部登录地址，或加载中被关闭，均停止执行',async()=>{
 for(const closed of [false,true]){
  const api={tabs:{query:async()=>[{id:1,pendingUrl:site.baseUrl,status:'loading'}],get:async()=>{if(closed)throw Error('closed');return {id:1,url:'https://other.test',status:'complete'};}}};
  await assert.rejects(selectRequestTab(api,site,()=>{throw Error('unexpected');}),error=>error.code==='PAGE_REQUIRED'&&error.details.outcome==='not_executed');
 }
});

test('自动打开的后台页签加入同窗口分组，仅新建分组时折叠', async () => {
  const tabs = [];
  const groups = [];
  const updates = [];
  const api = {
    tabs: {
      query: async () => tabs,
      create: async ({ url, active }) => {
        const tab = { id: tabs.length + 1, url, active, windowId: 7 };
        tabs.push(tab);
        return tab;
      },
      get: async id => tabs.find(tab => tab.id === id),
      group: async ({ tabIds, groupId, createProperties }) => {
        if (groupId === undefined) {
          groupId = 10;
          groups.push({ id: groupId, windowId: createProperties.windowId });
        }
        tabs.find(tab => tab.id === tabIds).groupId = groupId;
        return groupId;
      },
    },
    tabGroups: {
      query: async query => groups.filter(group =>
        group.windowId === query.windowId && group.title === query.title),
      update: async (id, changes) => {
        updates.push(changes);
        Object.assign(groups.find(group => group.id === id), changes);
      },
    },
  };
  const open = createSiteOpener(() => api);
  const first = await selectRequestTab(api, site, open);
  assert.equal(first.groupId, 10);
  assert.deepEqual(updates, [{ title: 'SiteBridge', collapsed: true }]);

  groups[0].collapsed = false;
  const second = await selectRequestTab(api, { baseUrl: 'https://other.test' }, open);
  assert.equal(second.groupId, first.groupId);
  assert.equal(groups[0].collapsed, false);
  assert.equal(updates.length, 1);

  const manualSite = { baseUrl: 'https://manual.test' };
  await open(manualSite, false);
  const manual = await selectRequestTab(api, manualSite, open);
  assert.equal(manual.groupId, undefined);

  api.tabGroups.query = async () => { throw new Error('group unavailable'); };
  const fallback = await selectRequestTab(api, { baseUrl: 'https://fallback.test' }, open);
  assert.equal(fallback.url, 'https://fallback.test');
});
