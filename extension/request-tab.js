import { BridgeError } from '../shared/errors.js';
import { matchesSite } from './site-config.js';

export async function selectRequestTab(api, site, openSite, tabId) {
  const matches = tab => matchesSite(tab.pendingUrl || tab.url, site.baseUrl);
  const tabs = (await api.tabs.query({})).filter(matches);
  let tab = tabId === undefined
    ? tabs.find(item => item.active) || tabs[0]
    : tabs.find(item => item.id === tabId);
  if (!tab && tabId !== undefined) {
    throw new BridgeError('PAGE_REQUIRED', '认证捕获来源页签已关闭，请重新打开本站并捕获认证请求', {
      phase: 'authentication', outcome: 'not_executed',
    });
  }
  if (!tab) {
    const opened = await openSite(site, false, { groupBackground: true });
    tab = await api.tabs.get(opened.tabId);
  }
  const deadline = Date.now() + 8000;
  while (tab.status === 'loading' || tab.pendingUrl) {
    if (Date.now() >= deadline) {
      throw new BridgeError('PAGE_LOAD_TIMEOUT', '站点页面加载超时，请检查后台页签后重试', {
        phase: 'execution', outcome: 'not_executed',
      });
    }
    await new Promise(resolve => setTimeout(resolve, 100));
    try { tab = await api.tabs.get(tab.id); }
    catch {
      throw new BridgeError('PAGE_REQUIRED', '站点页签已关闭，请重新调用', {
        phase: 'execution', outcome: 'not_executed',
      });
    }
    if (!matches(tab)) break;
  }
  if (!matchesSite(tab.url, site.baseUrl)) {
    throw new BridgeError('PAGE_REQUIRED', '站点页面已跳转到配置范围之外，请完成登录后重新调用', {
      phase: 'execution', outcome: 'not_executed',
    });
  }
  return tab;
}
