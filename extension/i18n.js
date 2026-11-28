import zhCN from './locales/zh-CN.js';
import en from './locales/en.js';

// Register another catalog here and add a language option in settings.
export const catalogs = Object.freeze({'zh-CN':zhCN, en});
export const languages = Object.freeze(Object.keys(catalogs));
let language = 'zh-CN';
export function normalizeLanguage(value) { return Object.hasOwn(catalogs,value) ? value : 'zh-CN'; }
export function setLanguage(value) { language = normalizeLanguage(value); }
export function getLanguage() { return language; }
export function t(key, params = {}) {
  if (typeof key !== 'string') return String(key ?? '');
  const pluralKey = Number.isFinite(params.count) ? key + '.' + new Intl.PluralRules(language).select(params.count) : key;
  const read = (catalog,id) => Object.hasOwn(catalog,id) ? catalog[id] : undefined;
  const template = read(catalogs[language],pluralKey) ?? read(catalogs[language],key) ?? read(zhCN,key) ?? key;
  // Only replace placeholders from the template once. User values are not parsed.
  return template.replace(/\{([\w]+)\}/g, (match,name) => Object.hasOwn(params,name) ? String(params[name]) : match);
}
export function localizeDocument(root) {
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.getAttribute('data-i18n'));
  for (const attr of ['title','placeholder','aria-label']) {
    for (const el of root.querySelectorAll('[data-i18n-'+attr+']')) el.setAttribute(attr,t(el.getAttribute('data-i18n-'+attr)));
  }
}
// Bridge state is currently reported in Chinese by the transport. Never infer
// connection status from its translated presentation.
export function isBridgeConnected(value) { return String(value).includes('已连接'); }
export function isDuplicateAddress(value) { return String(value).includes('该地址已添加'); }
