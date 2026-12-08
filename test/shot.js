"use strict";
// 用 CDP 给 Electron 窗口截图（模拟器 UI + 手机里的应用）
const fs = require("fs");
const http = require("http");
const path = require("path");

const PORT = 9333;
const OUT = path.join(__dirname, "..", "shots");

function httpJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, r => { let d = ""; r.on("data", c => d += c); r.on("end", () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } }); }).on("error", reject);
  });
}
class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.seq = 0; this.pending = new Map();
    this.ready = new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; });
    this.ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) { const { resolve, reject } = this.pending.get(m.id); this.pending.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); }
    };
  }
  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  async eval(expression) {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + " " + JSON.stringify(r.exceptionDetails.exception));
    return r.result.value;
  }
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const tabs = await httpJson(`http://127.0.0.1:${PORT}/json/list`);
  const page = tabs.find(t => t.type === "page");
  const cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  // 固定视口并回到顶部，保证截到品牌头
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1360, height: 940, deviceScaleFactor: 1, mobile: false });
  await cdp.eval("window.scrollTo(0,0); document.querySelector('.panel').scrollTop = 0; true");
  await new Promise(r => setTimeout(r, 2500));

  const stray = await cdp.eval(`(() => {
    const hits = [];
    document.querySelectorAll('body *').forEach(e => {
      const t = (e.textContent || '').trim();
      // 杂散元素检查：页面里不应出现与被测应用标题无关的游离文本节点
      if (t && e.children.length === 0 && i !== document.body && hits.length < 10 && /app|apk/i.test(i.className || '')) hits.push(e.tagName + '.' + e.className);
    });
    return hits;
  })()`);
  console.log("页面内可见的被测应用标题元素:", JSON.stringify(stray));

  const info = await cdp.eval(`(() => ({
    pkg: document.getElementById('iPkg')?.textContent,
    ver: document.getElementById('iVer')?.textContent,
    size: document.getElementById('iSize')?.textContent,
    entries: document.getElementById('iEntries')?.textContent,
    perms: document.getElementById('iPerms')?.textContent,
    web: document.getElementById('iWeb')?.textContent,
    state: document.getElementById('stState')?.textContent,
    frameSrc: document.getElementById('appFrame')?.src,
    title: document.querySelector('#qTitle')?.textContent || '',
  }))()`);
  console.log("模拟器面板状态:", JSON.stringify(info, null, 1));

  // 面板内 iframe 的文档状态（跨域受限，用 CDP 直接连 iframe target）
  const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(OUT, "simulator-window.png"), Buffer.from(shot.data, "base64"));
  console.log("已保存 shots/simulator-window.png");

  // 找到 iframe target 并读取应用内部状态
  const iframeTarget = tabs.find(t => t.type === "iframe" && /index\.html/.test(t.url));
  if (iframeTarget) {
    const f = new CDP(iframeTarget.webSocketDebuggerUrl);
    await f.ready;
    await f.send("Runtime.enable");
    const appState = await f.eval(`(() => ({
      url: location.href,
      total: document.getElementById('totalCount')?.textContent,
      modes: [...document.querySelectorAll('.mode-title')].map(e=>e.textContent),
      hasSizeCard: !!document.getElementById('sizeCard'),
      bg: getComputedStyle(document.body).backgroundColor,
    }))()`);
    console.log("APK 内应用状态:", JSON.stringify(appState, null, 1));
    const s2 = await f.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(OUT, "apk-in-phone.png"), Buffer.from(s2.data, "base64"));
    console.log("已保存 shots/apk-in-phone.png");
    f.ws.close();
  } else {
    console.log("未找到 iframe target");
  }
  cdp.ws.close();
})().catch(e => { console.error("ERR", e); process.exit(1); });
