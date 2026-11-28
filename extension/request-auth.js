import {BridgeError} from "../shared/errors.js";
import { readTokenInPage } from "./token-reader.js";

export async function prepareAuth({ site, config, tab, method, path, requestId, execute, recorder, store }) {
  if (!config.auth) return { headers: {}, query: {}, privateValues: [] };
  const { source, target } = config.auth;
  let token;
  if (source.type === "fixed") token = await store.fixedToken(site.id, site.baseUrl);
  else if (source.type === "storage") token = (await execute(tab, readTokenInPage, { baseUrl: site.baseUrl, source })).token;
  else {
    const headers = await recorder.headers(site, tab.id, method, path, requestId);
    token = Object.entries(headers).find(([key]) => key.toLowerCase() === source.headerName.toLowerCase())?.[1];
    if (typeof token === "string" && source.stripPrefix && token.startsWith(source.stripPrefix)) token = token.slice(source.stripPrefix.length);
  }
  if (typeof token !== "string" || !token || token.length > 8192 || /[\r\n\u0000]/.test(token)) throw new BridgeError("TOKEN_MISSING","未获取到有效 Token，请检查认证来源；登录状态尚未确认",{phase:"authentication",outcome:"not_executed"});
  const value = target.prefix + token;
  return { headers: target.type === "header" ? { [target.name]: value } : {}, query: target.type === "query" ? { [target.name]: value } : {}, privateValues: [token, encodeURIComponent(token)] };
}
export function redactAuth(value, privateValues) {
  if (typeof value === "string") return privateValues.reduce((text, secret) => secret ? text.split(secret).join("[Token]") : text, value);
  if (Array.isArray(value)) return value.map(item => redactAuth(item, privateValues));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key,item]) => [key,redactAuth(item, privateValues)]));
  return value;
}
