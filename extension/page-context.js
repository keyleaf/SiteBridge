export function pageContextInPage(input) {
  const base = new URL(input.baseUrl), prefix = base.pathname.replace(/\/$/, "");
  if (location.origin !== base.origin || !(location.pathname === prefix || location.pathname.startsWith(prefix + "/"))) return { error: "页面已离开授权站点" };
  const safeUrl = value => {
    try {
      const url = new URL(value, location.href);
      if (url.origin !== base.origin || !(url.pathname === prefix || url.pathname.startsWith(prefix + "/"))) return;
      return (url.origin + url.pathname).slice(0, 2048);
    } catch { return; }
  };
  const navigationLinks = [];
  const seenLinks = new Set();
  for (const node of document.querySelectorAll("a[href]")) {
    const url = safeUrl(node.href);
    if (!url) continue;
    const hash = new URL(node.href, location.href).hash.match(/^#\/[a-zA-Z0-9_/-]*/)?.[0] || "";
    const entry = { text: node.textContent.trim().slice(0, 150), url: url + hash };
    const key = entry.url + entry.text;
    if (!entry.text || seenLinks.has(key)) continue;
    seenLinks.add(key); navigationLinks.push(entry);
    if (navigationLinks.length >= 100) break;
  }
  const navigationItems = [...document.querySelectorAll("nav button,[role=menuitem],[role=tab],aside button")]
    .map(node => node.textContent.trim().slice(0, 150)).filter(Boolean).slice(0, 80);
  const storageStructure = [];
  for (const [area, storage] of [["localStorage", localStorage], ["sessionStorage", sessionStorage]]) {
    for (let i = 0; i < Math.min(storage.length, 100); i++) {
      const key = storage.key(i);
      let fields = [];
      try {
        const value = JSON.parse(storage.getItem(key));
        if (value && typeof value === "object" && !Array.isArray(value)) fields = Object.keys(value).slice(0, 40);
      } catch {}
      storageStructure.push({ area, key, fields });
    }
  }
  return { result: {
    storageStructure, navigationLinks, navigationItems,
    storageScan:{perAreaLimit:100,localStorageTotal:localStorage.length,sessionStorageTotal:sessionStorage.length,truncated:localStorage.length>100||sessionStorage.length>100},
    loginStatus:"unknown",
    title: document.title.slice(0, 250), url: location.origin + location.pathname,
    headings: [...document.querySelectorAll("h1,h2,h3")].slice(0, 25).map(node => node.textContent.trim().slice(0, 150)),
    documentationLinks: [...document.querySelectorAll("a[href]")].filter(node => /api|swagger|openapi|文档|接口|docs?/i.test(node.textContent + " " + node.getAttribute("href")))
      .slice(0, 30).map(node => ({ text: node.textContent.trim().slice(0, 100), url: safeUrl(node.href) })).filter(item => item.url),
    scriptPaths: [...document.scripts].map(node => safeUrl(node.src)).filter(Boolean).slice(0, 30),
  } };
}
