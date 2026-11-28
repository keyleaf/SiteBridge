// Injected into the selected site; never returns its result directly to an MCP client.
export function readTokenInPage(input) {
  const base = new URL(input.baseUrl), prefix = base.pathname.replace(/\/$/, "");
  if (location.origin !== base.origin || !(location.pathname === prefix || location.pathname.startsWith(prefix + "/"))) return { error: "页面已离开授权站点" };
  const source = input.source, candidates = new Set();
  const areas = source.area === "auto" ? [localStorage, sessionStorage] : [source.area === "localStorage" ? localStorage : sessionStorage];
  for (const storage of areas) {
    // 精确键直接读取，不能受页面存储条目数量及排列顺序影响。
    const keys = source.match === "pattern"
      ? Array.from({length:storage.length},(_,i)=>storage.key(i)).filter(key=>new RegExp(source.key,"i").test(key))
      : [source.key];
    for (const key of keys) {
    const raw = storage.getItem(key);
    let value;
    if (source.valueType === "raw") value = raw;
    else {
      try {
        let parsed = JSON.parse(raw);
        for (const part of source.field.split(".")) parsed = parsed && Object.hasOwn(parsed, part) ? parsed[part] : undefined;
        value = parsed;
      } catch { /* JSON 模式不回退到纯文本。 */ }
    }
    if (typeof value === "string" && value) candidates.add(value);
    }
  }
  if (candidates.size > 1) return { errorCode:"TOKEN_AMBIGUOUS",phase:"authentication",outcome:"not_executed",error:"读取到多个不同 Token，请指定精确存储位置" };
  if (!candidates.size) return { errorCode:"TOKEN_MISSING",phase:"authentication",outcome:"not_executed",error:"未找到配置位置的 Token，请核对读取规则或页面状态；这不能证明未登录" };
  const value = [...candidates][0];
  if (value.length > 8192 || /[\r\n\u0000]/.test(value)) return { errorCode:"TOKEN_INVALID",phase:"authentication",outcome:"not_executed",error:"Token 格式无效" };
  return { result: { token: value } };
}
