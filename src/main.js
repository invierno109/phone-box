"use strict";
// 手机模拟器（自研）· 主进程
// 原理：APK 本质是 zip，里面 assets/public 就是 WebView 应用的全部内容。
// 本程序起一个本地 HTTP 服务托管这些资源，再用 Chromium（同手机 WebView 同源内核）渲染，
// 外层套一个安卓手机外壳（状态栏/导航条/机身）。因此无需任何第三方手机模拟器。
const { app, BrowserWindow, ipcMain, dialog, shell, nativeImage, Notification } = require("electron");
const path = require("path");
const fs = require("fs");
const http = require("http");
const os = require("os");
const crypto = require("crypto");
const { openApk } = require("./apk");
const { inspectPackage, detectKind } = require("./packages");
const { spawn } = require("child_process");
const ios = require("./ios-runtime");

// 轻量设置持久化（userData/settings.json）：目前用于记住 iOS 固件目录
function readSettings() {
  try { return JSON.parse(fs.readFileSync(path.join(app.getPath("userData"), "settings.json"), "utf8")); }
  catch { return {}; }
}
function writeSetting(key, value) {
  try {
    const s = readSettings();
    s[key] = value;
    fs.mkdirSync(app.getPath("userData"), { recursive: true });
    fs.writeFileSync(path.join(app.getPath("userData"), "settings.json"), JSON.stringify(s, null, 2));
    return true;
  } catch { return false; }
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg",
  ".mjs": "text/javascript; charset=utf-8", ".wasm": "application/wasm",
  ".ico": "image/x-icon", ".ogg": "audio/ogg", ".otf": "font/otf",
};

// 每个标签页有独立的 zip 与本地服务端口，互不干扰
const sessions = new Map();       // id -> { zip, info, port, server }
let sessionSeq = 0;
let serverPort = 0;
let currentZip = null;
let currentInfo = null;

// 构造静态服务：支持任意包内资源根（APK 的 assets/public、IPA 的 www、HAP 的 rawfile）
// getCtx() 返回 { zip, root, entryHtml }，兼容旧路径只传 zip 的情况
function makeServer(getCtx) {
  return http.createServer(async (req, res) => {
    try {
      const ctx = getCtx();
      const zip = ctx && (ctx.zip || ctx);
      if (!zip) { res.writeHead(503); res.end("no package loaded"); return; }
      const root = ctx && ctx.root != null ? String(ctx.root) : "assets/public";
      const entry = (ctx && ctx.entryHtml) || "index.html";
      let urlPath = decodeURIComponent(req.url.split("?")[0]);
      if (urlPath === "/") urlPath = "/" + entry;
      // 防目录穿越
      const rel = urlPath.replace(/^\/+/, "").replace(/\.\.\//g, "");
      const entryName = root ? root.replace(/\/$/, "") + "/" + rel : rel;
      const names = zip.names;
      let target = names.find(n => n === entryName);
      if (!target) {
        target = names.find(n => n === entryName + "/index.html" || n === entryName + "/" + entry);
      }
      if (!target) {
        if (path.extname(rel) && !/\.html?$/i.test(rel)) {
          res.writeHead(404); res.end("not found"); return;
        }
        const fallback = root ? root.replace(/\/$/, "") + "/" + entry : entry;
        if (!names.includes(fallback)) { res.writeHead(404); res.end("not found"); return; }
        const buf = await zip.read(fallback);
        res.writeHead(200, { "Content-Type": MIME[".html"] || "text/html; charset=utf-8" });
        res.end(buf);
        return;
      }
      const ext = path.extname(target).toLowerCase();
      const mime = MIME[ext] || "application/octet-stream";
      // 大资源（≥2MB）走流式管道，不整块进内存（审查 P2-31）
      if (zip.readStream && zip.sizeOf && zip.sizeOf(target) >= 2 * 1024 * 1024) {
        try {
          const stream = await zip.readStream(target);
          res.writeHead(200, { "Content-Type": mime, "Cache-Control": "no-store" });
          stream.pipe(res);
          stream.on("error", () => { try { res.destroy(); } catch {} });
          return;
        } catch { /* 流式失败回退整块读取 */ }
      }
      const buf = await zip.read(target);
      res.writeHead(200, { "Content-Type": mime, "Cache-Control": "no-store" });
      res.end(buf);
    } catch (e) {
      res.writeHead(500); res.end(String(e && e.message || e));
    }
  });
}

// ── 局域网投屏（MJPEG over HTTP，手机浏览器零依赖） ──────────
let lanServer = null;
let lanPort = 0;
let lanToken = "";
let lanWin = null;
const lanStreams = new Set(); // 活动 /stream 连接，停止投屏时统一切断

function lanHtml(token) {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>投屏 · 手机盒子</title>
<style>
body{margin:0;background:#111;color:#eee;font:14px system-ui;display:flex;flex-direction:column;align-items:center;min-height:100vh}
img{width:100vw;height:100vh;object-fit:contain;display:block}
#bar{position:fixed;bottom:0;left:0;right:0;background:rgba(0,0,0,.65);padding:6px 10px;font-size:12px;text-align:center}
</style></head><body>
<img src="/stream?t=${encodeURIComponent(token)}" alt="投屏画面">
<div id="bar">手机盒子 · 实时投屏 · 只读</div>
</body></html>`;
}

// 共享抓帧循环：整窗只截一次，fan-out 给所有观看者；
// 慢连接（res.write 返回 false）直接丢帧不排队，避免内存堆积拖垮主进程
let lanFrameTimer = null;
let lanFrameBusy = false;

function lanBroadcast(jpegBuf) {
  const header = "--frame\r\nContent-Type: image/jpeg\r\nContent-Length: " + jpegBuf.length + "\r\n\r\n";
  for (const res of lanStreams) {
    try {
      if (res.writableEnded || res.destroyed) { lanStreams.delete(res); continue; }
      // 三轮复审 #28：尊重写背压——socket 缓冲满时给该连接丢帧，
      // 而不是继续堆到内存爆炸；drain 后自动恢复
      if (res._pbPaused) continue;
      res.write(header);
      const ok = res.write(jpegBuf);
      res.write("\r\n");
      if (!ok) {
        res._pbPaused = true;
        res.once("drain", () => { res._pbPaused = false; });
      }
    } catch {
      lanStreams.delete(res);
      try { res.destroy(); } catch {}
    }
  }
}

function lanFrameLoop() {
  if (lanFrameTimer) return;
  const tick = async () => {
    if (!lanServer) { lanFrameTimer = null; return; }
    if (!lanStreams.size || lanFrameBusy) { return; }
    if (!lanWin || lanWin.isDestroyed()) {
      for (const res of lanStreams) { try { res.end(); } catch {} }
      lanStreams.clear();
      return;
    }
    lanFrameBusy = true;
    try {
      const img = await lanWin.capturePage();
      lanBroadcast(img.toJPEG(60));
    } catch {
      // 抓帧失败：结束所有流连接，客户端会看到断流而不是假死
      for (const res of lanStreams) { try { res.end(); } catch {} }
    } finally {
      lanFrameBusy = false;
    }
  };
  lanFrameTimer = setInterval(tick, 500);
}

function startLanServer(win) {
  if (lanServer) {
    lanWin = win;
    return Promise.resolve({ ok: true, port: lanPort, token: lanToken, ips: localIPs(), urls: localIPs().map(ip => `http://${ip}:${lanPort}/?t=${lanToken}`) });
  }
  // 投屏服务绑 0.0.0.0，口令是唯一门槛 —— 必须用密码学随机数
  lanToken = crypto.randomBytes(9).toString("hex");
  lanWin = win;
  lanServer = http.createServer(async (req, res) => {
    const u = req.url.split("?")[0];
    // 简单口令：URL 查询串带 t=<token>
    const ok = req.url.includes("t=" + lanToken);
    if (!ok) { res.writeHead(403); res.end("需要访问口令"); return; }
    if (u === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(lanHtml(lanToken)); return;
    }
    if (u === "/stream" && lanWin && !lanWin.isDestroyed()) {
      res.writeHead(200, {
        "Content-Type": "multipart/x-mixed-replace; boundary=frame",
        "Cache-Control": "no-store",
      });
      lanStreams.add(res);
      req.on("close", () => { lanStreams.delete(res); });
      res.on("error", () => { lanStreams.delete(res); });
      lanFrameLoop();
      return;
    }
    res.writeHead(404); res.end("not found");
  });
  return new Promise((resolve) => {
    lanServer.listen(0, "0.0.0.0", () => {
      lanPort = lanServer.address().port;
      resolve({
        ok: true, port: lanPort, token: lanToken, ips: localIPs(),
        urls: localIPs().map(ip => `http://${ip}:${lanPort}/?t=${lanToken}`),
      });
    });
  });
}

function stopLanServer() {
  if (lanFrameTimer) { clearInterval(lanFrameTimer); lanFrameTimer = null; }
  if (lanServer) {
    // close() 不切断活动连接：先逐个结束，推流循环才会随之停
    for (const res of lanStreams) { try { res.end(); } catch {} }
    lanStreams.clear();
    try { lanServer.close(); } catch {}
    lanServer = null;
  }
  lanPort = 0; lanWin = null; lanToken = "";
}

function localIPs() {
  const os = require("os");
  const out = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const n of nets[name] || []) {
      if (n.family === "IPv4" && !n.internal) out.push(n.address);
    }
  }
  return out;
}

ipcMain.handle("lan-start", async (evt) => startLanServer(BrowserWindow.fromWebContents(evt.sender)));
ipcMain.handle("lan-stop", async () => { stopLanServer(); return { ok: true }; });
ipcMain.handle("lan-info", async () => ({
  active: !!lanServer, port: lanPort, token: lanToken,
  ips: lanServer ? localIPs() : [],
}));

// ── 多 APK 标签页 ─────────────────────────────────────────
async function openSession(apkPath) {
  const zip = await openApk(apkPath);
  try {
    // 复用同一个 zip 句柄做元数据解析（此前二次 open 导致 IPA/HAP 关标签后句柄泄漏）
    const info = await inspectPackage(apkPath, zip);
    if (info.iconEntry) {
      try {
        const buf = await zip.read(info.iconEntry);
        const ext = path.extname(info.iconEntry).toLowerCase();
        info.iconDataUrl = `data:${MIME[ext] || "image/png"};base64,${buf.toString("base64")}`;
      } catch { info.iconDataUrl = null; }
    }
    const id = "tab" + (++sessionSeq);
    const srv = makeServer(() => {
      const s = sessions.get(id);
      return s ? { zip: s.zip, root: s.info.webRoot != null ? s.info.webRoot : "assets/public", entryHtml: s.info.entryHtml || "index.html" } : null;
    });
    const port = await new Promise((resolve, reject) => {
      srv.on("error", reject);
      srv.listen(0, "127.0.0.1", () => resolve(srv.address().port));
    });
    sessions.set(id, { id, zip, info, port, server: srv, path: apkPath });
    // 兼容旧逻辑：当前可用 zip 指向新标签
    currentZip = zip; currentInfo = info; serverPort = port;
    return { id, info, port };
  } catch (e) {
    // 解析/起服务失败时释放 zip 句柄，不留泄漏
    try { zip.close(); } catch {}
    throw e;
  }
}

function activateSession(id) {
  const s = sessions.get(id);
  if (!s) return null;
  currentZip = s.zip; currentInfo = s.info; serverPort = s.port;
  return { id: s.id, info: s.info, port: s.port };
}

function closeSession(id) {
  const s = sessions.get(id);
  if (!s) return false;
  try { s.server.close(); } catch {}
  try { s.zip.close(); } catch {}
  sessions.delete(id);
  if (currentZip === s.zip) {
    const next = sessions.values().next().value;
    currentZip = next ? next.zip : null;
    currentInfo = next ? next.info : null;
    serverPort = next ? next.port : 0;
  }
  return true;
}

ipcMain.handle("session-open", async (_e, apkPath) => {
  try { return await openSession(apkPath); }
  catch (e) { return { ok: false, msg: "无法打开该包：" + String(e && e.message || e).slice(0, 200) }; }
});
ipcMain.handle("session-list", async () =>
  [...sessions.values()].map(s => ({ id: s.id, name: s.info.fileName, package: s.info.package, port: s.port })));
ipcMain.handle("session-activate", async (_e, id) => activateSession(id));
ipcMain.handle("session-close", async (_e, id) => closeSession(id));

// ── 应用数据代理（审查 P1-09）──────────────────────────────
// file:// 外壳读不到跨源 iframe 的 localStorage。改为：主进程用 webFrameMain
// 在目标帧自身上下文里执行明确的读写脚本；快照按「包名」持久化到
// userData/storage/，端口变化/重启后仍可恢复，两个包互不覆盖。
function sessionByPort(port) {
  for (const s of sessions.values()) if (s.port === Number(port)) return s;
  return null;
}
function storageKeyFor(info) {
  if (info.package && /^[\w.-]{1,80}$/.test(info.package)) return info.package;
  const identity = info.package || path.resolve(info.path || info.fileName);
  return "app-" + crypto.createHash("sha256").update(identity).digest("hex");
}
function storageFile(info) {
  return path.join(app.getPath("userData"), "storage", storageKeyFor(info) + ".json");
}
function findAppFrame(senderWC, port) {
  try {
    const origin = "http://127.0.0.1:" + port + "/";
    return senderWC.mainFrame.framesInSubtree.find(f => f.url && f.url.startsWith(origin)) || null;
  } catch { return null; }
}
const DUMP_JS = "JSON.stringify(Object.fromEntries(Object.keys(localStorage).map(k => [k, localStorage.getItem(k)])))";

function persistDump(info, dumpObj) {
  try {
    const f = storageFile(info);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const temp = f + "." + process.pid + ".tmp";
    fs.writeFileSync(temp, JSON.stringify({ schema: "phonebox-storage/1", savedAt: new Date().toISOString(), data: dumpObj }, null, 2));
    fs.renameSync(temp, f);
    return true;
  } catch { return false; }
}

ipcMain.handle("storage-op", async (evt, op, extra) => {
  if (!fromShell(evt)) return { ok: false, msg: "调用来源不受信" };
  const port = Number(extra && extra.port);
  const s = sessionByPort(port);
  if (!s) return { ok: false, msg: "会话不存在" };
  const frame = findAppFrame(evt.sender, port);
  if (!frame) return { ok: false, msg: "应用页面尚未加载" };
  try {
    if (op === "dump" || op === "export") {
      const txt = await frame.executeJavaScript(DUMP_JS, true);
      const obj = JSON.parse(String(txt || "{}"));
      if (op === "export" && !persistDump(s.info, obj)) return {ok:false,msg:"无法保存应用数据"};
      return { ok: true, data: obj };
    }
    if (op === "clear") {
      await frame.executeJavaScript("localStorage.clear(); 1", true);
      try { fs.unlinkSync(storageFile(s.info)); } catch {}
      return { ok: true };
    }
    if (op === "restore") {
      // auto：页面已有数据则不覆盖（避免每次进入标签都把恢复当默认动作强灌）
      let data = extra && extra.data;
      if (extra && extra.auto && !data) {
        const cur = JSON.parse(String(await frame.executeJavaScript(DUMP_JS, true) || "{}"));
        if (Object.keys(cur).length) return { ok: true, restored: 0, skipped: true };
      }
      if (!data) {
        try { data = JSON.parse(fs.readFileSync(storageFile(s.info), "utf8")).data; } catch { return { ok: false, msg: "没有可用快照" }; }
      }
      if (!data || typeof data !== "object") return { ok: false, msg: "快照内容无效" };
      const keys = Object.keys(data).slice(0, 2000);
      // 键值全部 JSON 序列化后传入脚本，杜绝注入
      const pairs = keys.map(k => [String(k), data[k] == null ? null : String(data[k])]);
      await frame.executeJavaScript(
        "(() => { const p = " + JSON.stringify(pairs) + ";" +
        " for (const [k, v] of p) { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } " +
        " return Object.keys(p).length; })()", true);
      const n = keys.length;
      if (n) {
        try { frame.executeJavaScript("location.reload()", true); } catch {}
      }
      return { ok: true, restored: n };
    }
    return { ok: false, msg: "未知操作" };
  } catch (e) {
    return { ok: false, msg: String(e && e.message || e).slice(0, 200) };
  }
});

const APP_NAME = "手机盒子";
const APP_ID = "PhoneBox";
const APP_VERSION = "1.0.0";

function createWindow() {
  const win = new BrowserWindow({
    width: 1360, height: 940, minWidth: 480, minHeight: 360,
    backgroundColor: "#0b0f16",
    title: `${APP_NAME} ${APP_ID} · v${APP_VERSION}`,
    icon: path.join(__dirname, "..", "assets", "icon.png"),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  let closing = false, flushed = false;
  win.on("close", async event => {
    if (flushed || !sessions.size) return;
    event.preventDefault();
    if (closing) return;
    closing = true;
    const results = await Promise.allSettled([...sessions.values()].map(async s => {
      const frame = findAppFrame(win.webContents, s.port);
      if (!frame) return;
      let timer;
      try {
        const txt = await Promise.race([frame.executeJavaScript(DUMP_JS, true),
          new Promise((_, reject) => { timer = setTimeout(() => reject(Error("timeout")), 3000); })]);
        if (!persistDump(s.info, JSON.parse(txt))) throw Error("write failed");
      } finally { clearTimeout(timer); }
    }));
    if (win.isDestroyed()) return;
    if (results.some(r => r.status === "rejected") &&
        dialog.showMessageBoxSync(win, {message:"部分数据未保存，仍要退出吗？",buttons:["取消","退出"],cancelId:0}) !== 1) {
      closing = false;
      return;
    }
    flushed = true;
    win.close();
  });
  win.loadFile(path.join(__dirname, "index.html"));
  return win;
}

app.whenReady().then(async () => {
  try {
    // 读回上次选择的 iOS 固件目录（若仍有效）
    const savedPhone = readSettings().iosPhone;
    if (savedPhone && !process.env.RUNTIME_IOS_PHONE && ios.isPhoneFolder(savedPhone)) {
      process.env.RUNTIME_IOS_PHONE = savedPhone;
    }
    const win = createWindow();
    // 打开 APK 的三种来源（按优先级）：
    //   1. 环境变量 PHONEBOX_APK（兼容旧名 ANDROIDBOX_APK）—— 供脚本/文件关联调用
    //   2. 命令行参数（开发版：electron . path/to/app.apk；
    //      产品版：手机盒子.exe <app目录> path/to/app.apk）
    //   3. 无参数（用户手动选择）
    const envApk = process.env.PHONEBOX_APK || process.env.ANDROIDBOX_APK;
    const arg = (envApk && fs.existsSync(envApk) ? envApk : null)
      || process.argv.find(a => /\.apk$/i.test(a) && fs.existsSync(a));
    if (arg && fs.existsSync(arg)) {
      try {
        const sess = await openSession(arg);
        // 关键：解析 APK 可能耗时较长，页面可能已经加载完成。
        // 若此时才注册 did-finish-load，事件永不触发 → 渲染层收不到通知，
        // 且渲染层自己的 getCurrent() 兜底发生在 APK 就绪之前 → APK 永远加载不上。
        // 因此按当前加载状态决定：还在加载就等事件，已加载完立刻补发。
        const deliver = () => win.webContents.send("apk-loaded", { info: sess.info, port: sess.port, id: sess.id });
        if (win.webContents.isLoading()) win.webContents.once("did-finish-load", deliver);
        else deliver();
      } catch (e) { console.error("APK 加载失败:", e.message); }
    }
    app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  } catch (e) {
    console.error("启动失败:", e && e.stack || e);
    const { dialog } = require("electron");
    try { dialog.showErrorBox("启动失败", String(e && e.message || e)); } catch {}
  }
}).catch(e => { console.error("whenReady 失败:", e && e.stack || e); });

app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });

ipcMain.handle("pick-apk", async (evt) => {
  const win = BrowserWindow.fromWebContents(evt.sender);
  const res = await dialog.showOpenDialog(win, {
    title: "选择要运行的 APK",
    filters: [{ name: "应用安装包", extensions: ["apk", "ipa", "hap", "hsp", "app"] }],
    properties: ["openFile"],
  });
  if (res.canceled || !res.filePaths.length) return { ok: false };
  try {
    const sess = await openSession(res.filePaths[0]);
    return { ok: true, info: sess.info, port: sess.port, id: sess.id };
  } catch (e) {
    return { ok: false, msg: "无法打开该包：" + String(e && e.message || e).slice(0, 200) };
  }
});

ipcMain.handle("load-apk-path", async (evt, p) => {
  try {
    const sess = await openSession(String(p || ""));
    return { ok: true, info: sess.info, port: sess.port, id: sess.id };
  } catch (e) {
    return { ok: false, msg: "无法打开该包：" + String(e && e.message || e).slice(0, 200) };
  }
});

ipcMain.handle("get-current", async () => {
  if (!currentInfo) return { ok: false };
  const s = [...sessions.values()].find(x => x.zip === currentZip);
  return { ok: true, id: s ? s.id : null, info: currentInfo, port: serverPort };
});

ipcMain.handle("open-external", async (evt, url) => {
  if (typeof url === "string" && /^https?:\/\//i.test(url)) shell.openExternal(url);
});

// ── 截图 / 录屏导出 ────────────────────────────────────────
ipcMain.handle("save-screenshot", async (evt, dataUrl) => {
  const win = BrowserWindow.fromWebContents(evt.sender);
  const res = await dialog.showSaveDialog(win, {
    title: "保存截图",
    defaultPath: "phonebox-shot.png",
    filters: [{ name: "PNG 图片", extensions: ["png"] }],
  });
  if (res.canceled || !res.filePath) return { ok: false };
  try {
    let buf;
    if (dataUrl && /^data:image\//.test(dataUrl)) {
      buf = Buffer.from(dataUrl.split(",")[1] || "", "base64");
    } else {
      // 没传画面数据时，截整个应用窗口（含设备外壳）
      buf = (await win.capturePage()).toPNG();
    }
    require("fs").writeFileSync(res.filePath, buf);
    return { ok: true, path: res.filePath };
  } catch (e) { return { ok: false, msg: e.message }; }
});

// 录屏：CDP screencast 抓帧 → 渲染层 canvas → MediaRecorder
let recWin = null;
let recListener = null; // 同一时刻只允许一个 screencast 监听器，防止反复启停累积
function detachRecordListener() {
  if (recWin && !recWin.isDestroyed() && recListener) {
    try { recWin.webContents.debugger.removeListener("message", recListener); } catch {}
  }
  recListener = null;
}
ipcMain.handle("record-start", async (evt) => {
  const win = BrowserWindow.fromWebContents(evt.sender);
  try {
    if (recWin !== win || !recListener) {
      detachRecordListener();
      try { win.webContents.debugger.attach("1.3"); } catch {} // 已附加时 attach 抛错，忽略
      recWin = win;
      recListener = (_e, method, params) => {
        if (method !== "Page.screencastFrame") return;
        const s = recWin;
        if (!s || s.isDestroyed()) return;
        s.webContents.send("rec-frame", params.data);
        try {
          s.webContents.debugger.sendCommand("Page.screencastFrameAck", { sessionId: params.sessionId });
        } catch {}
      };
      win.webContents.debugger.on("message", recListener);
      // 窗口关闭时释放录屏状态，避免残留 recWin 指向已销毁窗口
      win.once("closed", () => { detachRecordListener(); recWin = null; });
    }
    await win.webContents.debugger.sendCommand("Page.startScreencast", {
      format: "jpeg", quality: 70, everyNthFrame: 2,
    });
    return { ok: true };
  } catch (e) { return { ok: false, msg: e.message }; }
});

ipcMain.handle("record-stop", async () => {
  try {
    if (recWin && !recWin.isDestroyed()) {
      await recWin.webContents.debugger.sendCommand("Page.stopScreencast");
      recWin.webContents.debugger.detach();
    }
  } catch {}
  detachRecordListener();
  recWin = null;
  return { ok: true };
});

ipcMain.handle("save-recording", async (evt, frames) => {
  const win = BrowserWindow.fromWebContents(evt.sender);
  const res = await dialog.showSaveDialog(win, {
    title: "保存录屏",
    defaultPath: "phonebox-recording.webm",
    filters: [{ name: "WebM 视频", extensions: ["webm"] }],
  });
  if (res.canceled || !res.filePath) return { ok: false };
  try {
    const fs = require("fs");
    // frames: base64 JPEG 数组 → 用 MediaRecorder 生成的 WebM 直接写盘
    const buf = Buffer.isBuffer(frames) ? frames : Buffer.from(frames || "", "base64");
    fs.writeFileSync(res.filePath, buf);
    return { ok: true, path: res.filePath };
  } catch (e) { return { ok: false, msg: e.message }; }
});

// ── 应用数据快照（localStorage / IndexedDB） ──────────────────
ipcMain.handle("save-snapshot", async (evt, data) => {
  const win = BrowserWindow.fromWebContents(evt.sender);
  const res = await dialog.showSaveDialog(win, {
    title: "导出应用数据快照",
    defaultPath: "phonebox-snapshot.json",
    filters: [{ name: "JSON 快照", extensions: ["json"] }],
  });
  if (res.canceled || !res.filePath) return { ok: false };
  try {
    require("fs").writeFileSync(res.filePath, data, "utf8");
    return { ok: true, path: res.filePath };
  } catch (e) { return { ok: false, msg: e.message }; }
});

ipcMain.handle("load-snapshot", async (evt) => {
  const win = BrowserWindow.fromWebContents(evt.sender);
  const res = await dialog.showOpenDialog(win, {
    title: "导入应用数据快照",
    filters: [{ name: "JSON 快照", extensions: ["json"] }],
    properties: ["openFile"],
  });
  if (res.canceled || !res.filePaths.length) return { ok: false };
  try {
    const txt = require("fs").readFileSync(res.filePaths[0], "utf8");
    JSON.parse(txt);  // 先验格式，避免坏文件破坏页面
    return { ok: true, data: txt, path: res.filePaths[0] };
  } catch (e) { return { ok: false, msg: "文件格式不对：" + e.message }; }
});

// ── 原生模式（Native Mode）—— 运行任意原生 APK
// ═══════════════════════════════════════════════════════════
const native = require("./native");
let nativeTimer = null;
let frameStop = null;
// P5：帧回传性能统计与自适应节奏
let perf = { frames: 0, lastMs: 0, avgMs: 0, bytes: 0, fps: 0, interval: 400, fpsAt: 0, fpsCount: 0 };
let lastTickAt = 0;
// 启动流程的「纪元」：停止/切模式会推进纪元，使旧的 native-start 在
// 每个 await 之后自我作废（审查 P1-15：启动中切换后旧任务仍继续）
let nativeEpoch = 0;

function nativeWin(evt) { return BrowserWindow.fromWebContents(evt.sender); }

// 敏感 IPC 统一护栏：只接受主框架（preload 只注入主框架，子帧无通道）
// 且来自本应用自身文档的调用；参数由各自 handler 再做类型校验。
function fromShell(evt) {
  try {
    const wc = evt.sender;
    if (!wc || wc.isDestroyed()) return false;
    const url = wc.getURL() || "";
    return url.startsWith("file://") || url.startsWith("about:");
  } catch { return false; }
}

ipcMain.handle("native-probe", async (evt) => {
  if (!fromShell(evt)) return { ok: false, msg: "调用来源不受信" };
  return native.probe();
});

// 切换手机/手表 AVD 模式（切换前会停止当前模拟器；作废进行中的启动流程）
ipcMain.handle("native-set-mode", async (evt, next) => {
  if (!fromShell(evt)) return { ok: false, msg: "调用来源不受信" };
  const m = next === "watch" ? "watch" : "phone";
  const cur = native.getMode();
  nativeEpoch++; // 旧启动任务作废
  if (cur !== m && (native.isEmulatorRunning() || native.hasPendingProcess())) {
    stopNativeFrames();
    stopNotificationRelay();
    const stopped = await native.stopEmulator();
    if (!stopped.ok) return stopped;
  }
  native.setMode(m);
  return { ok: true, mode: native.getMode(), probe: native.probe() };
});

// 下载手表系统镜像 + 创建手表 AVD（复用 native.createAvd，含 cmd.exe 转发与真实失败判定）
ipcMain.handle("native-setup-watch", async () => {
  try {
    const avdIni = path.join(os.homedir(), ".android", "avd", native.WATCH_AVD_NAME + ".avd", "config.ini");
    if (fs.existsSync(avdIni)) return { ok: true, msg: "手表 AVD 已就绪" };
    const c = await native.createAvd("watch");
    if (!c.ok) return { ok: false, msg: "创建手表 AVD 失败：" + c.out };
    return { ok: true, msg: "手表 AVD 已就绪" };
  } catch (e) {
    return { ok: false, msg: "创建手表 AVD 失败：" + (e.message || String(e)).slice(0, 200) };
  }
});

ipcMain.handle("native-start", async (evt) => {
  if (!fromShell(evt)) return { ok: false, msg: "调用来源不受信" };
  const myEpoch = ++nativeEpoch;
  const cancelled = () => nativeEpoch !== myEpoch;
  const win = nativeWin(evt);
  const probe = native.probe();
  const isWatch = native.getMode() === "watch";
  const imgOk = isWatch ? probe.components.watchImage : probe.components.systemImage;
  if (!probe.components.emulator || !imgOk) {
    return { ok: false, msg: isWatch ? "缺少手表系统镜像（Wear OS 5 / API 34），请先点「下载手表镜像」" : "缺少 Android SDK 组件（emulator / 系统镜像）" };
  }
  if (!probe.virtualization.available) {
    return { ok: false, msg: "CPU 虚拟化不可用：" + probe.virtualization.hint };
  }
  if (!probe.avd.exists) {
    const c = await native.createAvd();
    if (!c.ok) return { ok: false, msg: "创建 AVD 失败：" + c.out };
  }
  if (cancelled()) return {ok:false,cancelled:true,msg:"启动已取消"};
  const s = native.startEmulator();
  if (!s.ok) return { ok: false, msg: s.msg };
  // 等待系统启动（首次约 30~60 秒，异步不冻结窗口；停止/切模式可取消）
  const b = await native.waitBoot(180000, cancelled);
  if (cancelled()) return { ok: false, msg: "启动已取消（模式切换或停止）", cancelled: true };
  if (!b.ok) return { ok: false, msg: "Android 启动失败：" + b.msg };
  // 分辨率按模式：手机降回传压力 540×1200；手表保持表盘原生方形
  try {
    if (isWatch) {
      const size = await native.screenSize();
      if (cancelled()) return {ok:false,cancelled:true,msg:"启动已取消"};
      if (!size || size.w !== size.h) await native.setScreenSize(384, 384);
    } else {
      await native.setScreenSize(540, 1200);
    }
  } catch {}
  if (cancelled()) return { ok: false, msg: "启动已取消（模式切换或停止）", cancelled: true };
  // 启动屏幕帧循环
  startNativeFrames(win);
  startNotificationRelay(win);
  return { ok: true, epoch: myEpoch, serial: b.serial, probe: native.probe() };
});

ipcMain.handle("native-install-launch", async (evt, apkPath, id, epoch) => {
  if (!fromShell(evt)) return { ok: false, msg: "调用来源不受信" };
  if (typeof apkPath !== "string" || !/^(?:[A-Za-z]:\\|\\\\)/.test(apkPath) || !fs.existsSync(apkPath)) {
    return { ok: false, msg: "APK 路径无效" };
  }
  // 只允许安装仍打开着的会话对应的包（审查 P1-04：关标签后残留路径仍可安装）
  const match = sessions.get(id);
  const valid = () => epoch === nativeEpoch && sessions.get(id) === match &&
    !!match && currentZip === match.zip && match.path === apkPath;
  if (!valid()) return {ok:false,msg:"会话已失效，取消安装"};
  if (match.info && match.info.kind && match.info.kind !== "apk") {
    return { ok: false, msg: "原生模式仅支持 Android APK，该文件是 " + match.info.kind.toUpperCase() + " 包" };
  }
  if (!native.isEmulatorRunning()) return { ok: false, msg: "原生模拟器未运行" };
  return await native.installAndLaunch(apkPath, valid);
});

ipcMain.handle("native-stop", async (evt) => {
  if (!fromShell(evt)) return { ok: false, msg: "调用来源不受信" };
  nativeEpoch++; // 作废进行中的启动流程
  stopNativeFrames();
  stopNotificationRelay();
  return await native.stopEmulator();
});

ipcMain.handle("native-packages", async (evt) => {
  if (!fromShell(evt)) return [];
  return await native.listPackages();
});

ipcMain.handle("native-apply-profile", async (evt, w, h, density) => {
  if (!fromShell(evt)) return { ok: false, msg: "调用来源不受信" };
  const nw = Math.max(200, Math.min(2000, Number(w) || 540));
  const nh = Math.max(200, Math.min(2000, Number(h) || 1200));
  const nd = Math.max(80, Math.min(640, Number(density) || 320));
  return await native.applyDeviceProfile(nw, nh, nd);
});

ipcMain.handle("native-perf", async () => ({
  frames: perf.frames,
  fps: perf.fps,
  avgMs: perf.avgMs,
  lastBytes: perf.bytes,
  interval: perf.interval,
  slim: native.slimStatus(),
}));

ipcMain.handle("native-slim", async () => native.slimAvd());

// 游戏输入转发：点击 / 滑动 / 长按 / 按键 → adb input（异步不阻塞）
// 审查 P1-16：此前对 tap/swipe 做 40ms 节流，快速连打或点+滑紧随会被静默丢弃；
// 渲染层已保证每个手势只发一种操作，这里不再节流（adb 异步，无堆积风险）。
ipcMain.handle("native-input", async (evt, kind, a, b, c, d) => {
  if (!fromShell(evt)) return { ok: false, msg: "调用来源不受信" };
  if (kind === "key") {
    if (!Number.isInteger(a) || a < 0 || a > 400) return {ok:false,msg:"键码无效"};
  } else if (!["tap","longpress","swipe"].includes(kind) ||
             !(kind === "swipe" ? [a,b,c,d] : [a,b]).every(Number.isFinite)) {
    return {ok:false,msg:"输入坐标无效"};
  }
  try { return await native.sendInput(kind, a, b, c, d); }
  catch (e) { return { ok: false, msg: e.message }; }
});

ipcMain.handle("native-frame-size", async (evt) => {
  if (!fromShell(evt)) return null;
  return await native.frameSize();
});

// ═══════════════════════════════════════════════════════════
// iOS 运行时（解耦）：盒子不含固件，只探测 + 调用外部运行时
// ═══════════════════════════════════════════════════════════
// 执行外部命令（cmd 形如 { file, args }）。第二参数是超时毫秒。
// 批处理（.bat/.cmd）经 cmd.exe /c 转发 —— Node ≥22 直接 spawn 会 EINVAL。
function runCmd(cmd, timeoutMs) {
  return new Promise((resolve) => {
    try {
      const bat = /\.bat$|\.cmd$/i.test(cmd.file);
      const file = bat ? "cmd.exe" : cmd.file;
      const argv = bat ? ["/c", cmd.file].concat(cmd.args || []) : (cmd.args || []);
      const p = spawn(file, argv, { windowsHide: true, timeout: timeoutMs || 20000 });
      let out = "", err = "";
      p.stdout && p.stdout.on("data", d => out += d.toString());
      p.stderr && p.stderr.on("data", d => err += d.toString());
      p.on("error", e => resolve({ ok: false, msg: e.message }));
      p.on("close", code => resolve({ ok: code === 0, out: out.trim(), err: err.trim() }));
    } catch (e) { resolve({ ok: false, msg: e.message }); }
  });
}

ipcMain.handle("ios-probe", async () => ios.probeRuntime());

ipcMain.handle("ios-open-install", async () => {
  await shell.openExternal(ios.INSTALL_URL);
  return { ok: true };
});

ipcMain.handle("ios-open-docs", async () => {
  await shell.openExternal(ios.DOCS_URL);
  return { ok: true };
});

// 一键自动安装运行时：后台执行脚本，不阻塞界面（仅按钮点击时调用，启动时不自动跑）
function findIosInstallScript() {
  // 开发版在仓库 tools/ 下；打包版（electron-builder）经 extraResources 落在 resourcesPath
  const cands = [
    path.join(__dirname, "..", "tools", "install-ios-runtime.ps1"),
    path.join(process.resourcesPath || "", "install-ios-runtime.ps1"),
  ];
  for (const c of cands) { try { if (c && fs.existsSync(c)) return c; } catch {} }
  return null;
}
ipcMain.handle("ios-auto-install", async () => {
  const script = findIosInstallScript();
  if (!script) return { ok: false, msg: "安装脚本不存在" };
  // 三轮复审 #29：安装结果此前完全丢失——把脚本输出落到日志文件，
  // 失败时可回溯；同时脚本内部已有下载大小/MZ 头核验与重试。
  const logFile = path.join(app.getPath("userData"), "ios-install.log");
  let out;
  try { out = fs.openSync(logFile, "w"); } catch { out = null; }
  const p = spawn("powershell.exe", [
    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script,
  ], out !== null
    ? { detached: true, stdio: ["ignore", out, out], windowsHide: true }
    : { detached: true, stdio: "ignore", windowsHide: true });
  if (out !== null) { try { fs.closeSync(out); } catch {} }
  p.unref();
  return { ok: true, msg: "已启动安装，约 80 MB，进度写入日志" + (out !== null ? `（${logFile}）` : "") + "，完成后在 iOS 面板点「重新检测」" };
});

ipcMain.handle("ios-pick-phone", async () => {
  const win = BrowserWindow.getAllWindows()[0];
  const res = await dialog.showOpenDialog(win, {
    title: "选择 iOS 固件目录（含 Disk.img 的 phone folder）",
    properties: ["openDirectory"],
  });
  if (res.canceled || !res.filePaths.length) return { ok: false };
  const dir = res.filePaths[0];
  if (!ios.isPhoneFolder(dir)) return { ok: false, msg: "该目录里没有 Disk.img，不是有效的固件目录" };
  // 写入设置文件持久化，并在本进程内立即生效（下次启动由 whenReady 读回）
  writeSetting("iosPhone", dir);
  process.env.RUNTIME_IOS_PHONE = dir;
  return { ok: true, phone: dir };
});

let iosRunning = false;
ipcMain.handle("ios-start", async () => {
  const p = ios.probeRuntime();
  if (!p.found || !p.phoneReady) return { ok: false, msg: p.missing.join("；") };
  if (iosRunning) return { ok: true, msg: "已在运行" };
  const r = await runCmd(ios.launchCommand(p.root, p.phone, p.launcher), 30000);
  iosRunning = r.ok || iosRunning;
  return { ok: r.ok, msg: r.ok ? "iOS 虚拟机已启动（首次可能需十几分钟）" : (r.err || r.msg || "启动失败") };
});

ipcMain.handle("ios-stop", async () => {
  const p = ios.probeRuntime();
  if (!p.found) return { ok: false, msg: "运行时未安装" };
  const r = await runCmd(ios.stopCommand(p.root, p.launcher), 30000);
  // 停止失败时不谎报已停止（审查 P1-10：保持运行状态，用户可重试）
  if (r.ok) iosRunning = false;
  return { ok: r.ok, running: iosRunning, msg: r.ok ? "已停止" : (r.err || r.msg || "停止失败") };
});

ipcMain.handle("ios-status", async () => ({ running: iosRunning }));

// 截图回传：调用外部 ctl -Screenshot 生成 jpg，读回 base64
ipcMain.handle("ios-screenshot", async () => {
  const p = ios.probeRuntime();
  if (!p.found || !p.controller) return null;
  const out = path.join(os.tmpdir(), "phonebox-ios-shot.jpg");
  try { if (fs.existsSync(out)) fs.unlinkSync(out); } catch {}
  const r = await runCmd(ios.screenshotCommand(p.root, out), 20000);
  if (!r.ok || !fs.existsSync(out)) return null;
  try {
    const buf = fs.readFileSync(out);
    return "data:image/jpeg;base64," + buf.toString("base64");
  } catch { return null; }
});

// 输入转发：通过 ctl -Rpc 调用外部方法（方法名由外部运行时决定）
ipcMain.handle("ios-input", async (_e, method, params) => {
  const p = ios.probeRuntime();
  if (!p.found || !p.controller) return { ok: false, msg: "运行时未就绪" };
  const r = await runCmd(ios.rpcCommand(p.root, method, params), 15000);
  return { ok: r.ok, out: r.out, err: r.err || r.msg };
});

ipcMain.handle("ios-frame-size", async () => ({ w: 1170, h: 2532 }));

// P5：镜像一键安装 / 删除（通过 SDK 命令行，非阻塞返回启动结果）
ipcMain.handle("native-install-sdk", async () => {
  const p = native.PATHS;
  if (!p) return { ok: false, msg: "未找到 Android SDK" };
  try {
    const cp = require("child_process");
    const bat = p.sdkmanager;
    if (!require("fs").existsSync(bat)) return { ok: false, msg: "缺少 sdkmanager" };
    const isWatch = native.getMode() === "watch";
    const pkg = isWatch ? native.WATCH_SYSTEM_IMAGE_PKG : native.SYSTEM_IMAGE_PKG;
    // Node ≥22 禁止直接 spawn .bat（EINVAL），必须经 cmd.exe /c 转发
    cp.spawn("cmd.exe", ["/c", bat, "emulator", pkg], {
      detached: true, stdio: "ignore", windowsHide: true,
      env: Object.assign({}, process.env, {
        JAVA_HOME: process.env.JAVA_HOME || "E:\\Java\\jdk-21",
        ANDROID_HOME: native.SDK, ANDROID_SDK_ROOT: native.SDK,
      }),
    }).unref();
    return { ok: true, msg: "已在后台开始下载，完成后重启应用即可" };
  } catch (e) {
    return { ok: false, msg: e.message };
  }
});

// 删除系统镜像：只删「当前模式对应的镜像」，且删除前检查是否有其它 AVD
// 依赖该镜像（手机/手表镜像可能被 Android Studio 等外部 AVD 共享）。
// 仅允许通过 SDK 管理器卸载无依赖的镜像。依赖不明时保留文件。
ipcMain.handle("native-remove-image", async (evt) => {
  if (!fromShell(evt)) return { ok: false, msg: "调用来源不受信" };
  if (!native.PATHS) return { ok: false, msg: "未找到 Android SDK" };
  if (native.isEmulatorRunning()) return { ok: false, msg: "请先停止模拟器" };
  try {
    const mode = native.getMode();
    const dir = native.imageDir(mode);
    if (!fs.existsSync(dir)) return { ok: true, msg: "当前模式的镜像本就不存在" };
    // 找出所有依赖该镜像目录的 AVD（含本程序自有的与外部第三方 AVD）
    const users = native.avdsUsingImage(dir);
    if (users.length) return {ok:false,msg:"镜像仍被使用：" + users.join("、")};
    const pkg = native.imagePkg(mode);
    if (fs.existsSync(native.PATHS.sdkmanager)) {
      const r = await native.runAsync("cmd.exe", ["/c", native.PATHS.sdkmanager, "--uninstall", pkg], 240000);
      if (r.ok && !fs.existsSync(dir)) return { ok: true, msg: "系统镜像已卸载" };
      return { ok: false, msg: "sdkmanager 卸载失败：" + String(r.err || r.out || "").slice(0, 200) };
    }
    return {ok:false,msg:"缺少 sdkmanager，未删除任何文件"};
  } catch (e) {
    return { ok: false, msg: e.message };
  }
});

ipcMain.handle("native-frame-on", async (evt) => {
  startNativeFrames(nativeWin(evt));
  return { ok: true };
});

ipcMain.handle("native-frame-off", async () => {
  stopNativeFrames();
  return { ok: true };
});

function startNativeFrames(win) {
  stopNativeFrames();
  if (!win || win.isDestroyed()) return;
  // 会话状态：frameStop 置 alive=false，旧 tick 在下一个检查点自我退出
  let alive = true;
  let capturing = false;
  frameStop = () => { alive = false; };
  perf = { frames: 0, lastMs: 0, avgMs: 0, bytes: 0, fps: 0, interval: 400, fpsAt: Date.now(), fpsCount: 0 };
  const tick = async () => {
    nativeTimer = null;
    if (!alive || win.isDestroyed()) return;
    if (capturing) { nativeTimer = setTimeout(tick, 200); return; } // 重入保险：延后再试
    capturing = true;
    const t0 = Date.now();
    let gotFrame = false;
    try {
      const buf = await native.captureScreen();
      // 模拟器未就绪时 captureScreen 返回 null —— 不算失败，等下一轮
      if (buf) {
        // contextBridge 的回调参数不支持直接传 Uint8Array，
        // 且 PNG 体积过大（760KB/帧）。这里用 Electron 内置 nativeImage 转成
        // JPEG 再 base64 传输，体积能降到十分之一左右。
        const jpg = nativeImage.createFromBuffer(buf).toJPEG(60);
        if (jpg && jpg.length) {
          win.webContents.send("native-frame", jpg.toString("base64"));
          gotFrame = true;
          perf.frames++;
          perf.bytes = jpg.length;
          perf.lastMs = Date.now() - t0;
          perf.avgMs = perf.avgMs ? Math.round(perf.avgMs * 0.8 + perf.lastMs * 0.2) : perf.lastMs;
          // fps 按时间窗口实测（审查 P2-27：此前由 avgMs 公式推算，与真实回传速率脱节）
          perf.fpsCount++;
          const now = Date.now();
          if (now - perf.fpsAt >= 1000) {
            perf.fps = Math.round(perf.fpsCount * 1000 / (now - perf.fpsAt));
            perf.fpsAt = now; perf.fpsCount = 0;
          }
          // 自适应节奏 —— 抓帧耗时接近/超过间隔时放宽间隔，避免任务堆积
          if (perf.lastMs > perf.interval * 0.85) {
            perf.interval = Math.min(1200, perf.interval + 100);
          } else if (perf.lastMs < perf.interval * 0.4 && perf.interval > 300) {
            perf.interval = Math.max(300, perf.interval - 50);
          }
        }
      }
    } catch (e) {
      if (process.env.AB_DEBUG) console.log("[native-frame] 错误:", e && e.message);
    } finally {
      capturing = false;
    }
    // 递归调度（审查 P2-27：目标周期此前写死 250，perf.interval 从未生效）。
    // 取不到帧时退避到 2s，避免设备离线时空转抢占 adb。
    const nextDelay = gotFrame ? perf.interval : Math.max(perf.interval, 2000);
    if (alive && !win.isDestroyed()) {
      nativeTimer = setTimeout(tick, Math.max(50, nextDelay - (gotFrame ? perf.lastMs : 0)));
    }
  };
  tick();
}

// ── P4：通知转发 ──────────────────────────────────────────
let notifTimer = null;
let seenNotifKeys = new Set();

function startNotificationRelay(win) {
  stopNotificationRelay();
  seenNotifKeys = new Set();
  let polling = false;
  const poll = async () => {
    if (!win || win.isDestroyed() || polling) return;
    polling = true;
    try {
      const list = await native.readNotifications();
      for (const n of list || []) {
        if (seenNotifKeys.has(n.key)) continue;
        seenNotifKeys.add(n.key);
        // 防长时间运行无限增长：保留最近 500 个 key（Set 按插入序迭代）
        if (seenNotifKeys.size > 500) {
          const drop = [...seenNotifKeys.values()].slice(0, seenNotifKeys.size - 500);
          for (const k of drop) seenNotifKeys.delete(k);
        }
        // 转发到 Windows 通知中心（系统不支持时静默跳过）
        try {
          if (Notification.isSupported()) {
            new Notification({ title: n.title, body: n.text, silent: true }).show();
          }
        } catch {}
        // 同时在设备外壳内显示横幅
        win.webContents.send("native-notification", n);
      }
    } catch {} finally { polling = false; }
  };
  poll();
  notifTimer = setInterval(poll, 2500);
}

function stopNotificationRelay() {
  if (notifTimer) { clearInterval(notifTimer); notifTimer = null; }
  seenNotifKeys.clear();
}

function stopNativeFrames() {
  frameStop && frameStop();
  frameStop = null;
  if (nativeTimer) { clearTimeout(nativeTimer); nativeTimer = null; }
}
