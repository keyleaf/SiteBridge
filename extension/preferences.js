import {normalizeLanguage} from './i18n.js';
export const preferenceKey = 'uiPreferences';
export const themes = Object.freeze(['system','light','dark']);
export const defaults = Object.freeze({theme:'system',language:'zh-CN'});
export function normalizePreferences(value) {
  return {theme:themes.includes(value?.theme) ? value.theme : defaults.theme,language:normalizeLanguage(value?.language)};
}
export function resolveTheme(theme, prefersDark) { return theme==='system' ? (prefersDark?'dark':'light') : themes.includes(theme) ? theme : 'light'; }
export function applyTheme(doc,preferences,prefersDark) { doc.documentElement.dataset.theme=resolveTheme(preferences.theme,prefersDark); }
export async function readPreferences(api) {
  return normalizePreferences((await api.storage.local.get(preferenceKey))[preferenceKey]);
}
export async function writePreferences(api,value) {
  const preferences=normalizePreferences(value);
  await api.storage.local.set({[preferenceKey]:preferences});
  return preferences;
}
