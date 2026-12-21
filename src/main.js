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
      const root = (ctx && ctx.root) || "assets/public";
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
        const fallback = root ? root.replace(/\/$/, "") + "/" + entry : entry;
        if (!names.includes(fallback)) { res.writeHead(404); res.end("not found"); return; }
        const buf = await zip.read(fallback);
        res.writeHead(200, { "Content-Type": MIME[".html"] || "text/html; charset=utf-8" });
        res.end(buf);
        return;
      }
      const buf = await zip.read(target);
      const ext = path.extname(target).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream", "Cache-Control": "no-store" });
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

function startLanServer(win) {
  if (lanServer) return { ok: true, port: lanPort, token: lanToken };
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
      let alive = true;
      lanStreams.add(res);
      req.on("close", () => { alive = false; lanStreams.delete(res); });
      const push = async () => {
        if (!alive || !lanWin || lanWin.isDestroyed()) { lanStreams.delete(res); return; }
        try {
          const img = await lanWin.capturePage();
          if (!alive) return;
          const buf = img.toJPEG(60);
          res.write("--frame\r\nContent-Type: image/jpeg\r\nContent-Length: " + buf.length + "\r\n\r\n");
          res.write(buf); res.write("\r\n");
        } catch { lanStreams.delete(res); return; }
        if (alive) setTimeout(push, 400);
      };
      push();
      return;
    }
    res.writeHead(404); res.end("not found");
  });
  return new Promise((resolve) => {
    lanServer.listen(0, "0.0.0.0", () => {
      lanPort = lanServer.address().port;
      resolve({ ok: true, port: lanPort, token: lanToken });
    });
  });
}

function stopLanServer() {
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
    const info = await inspectPackage(apkPath);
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
      return s ? { zip: s.zip, root: s.info.webRoot || "assets/public", entryHtml: s.info.entryHtml || "index.html" } : null;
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
  return { ok: true, info: currentInfo, port: serverPort };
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
ipcMain.handle("record-start", async (evt) => {
  const win = BrowserWindow.fromWebContents(evt.sender);
  try {
    if (!recWin) {
      win.webContents.debugger.attach("1.3");
      recWin = win;
      win.webContents.debugger.on("message", (_e, method, params) => {
        if (method !== "Page.screencastFrame") return;
        const s = recWin;
        if (s && !s.isDestroyed()) s.webContents.send("rec-frame", params.data);
        try {
          s.webContents.debugger.sendCommand("Page.screencastFrameAck", { sessionId: params.sessionId });
        } catch {}
      });
    }
    win.webContents.debugger.sendCommand("Page.startScreencast", {
      format: "jpeg", quality: 70, everyNthFrame: 2,
    });
    return { ok: true };
  } catch (e) { return { ok: false, msg: e.message }; }
});

ipcMain.handle("record-stop", async () => {
  try {
    if (recWin && !recWin.isDestroyed()) {
      recWin.webContents.debugger.sendCommand("Page.stopScreencast");
      recWin.webContents.debugger.detach();
    }
  } catch {}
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
let perf = { frames: 0, lastMs: 0, avgMs: 0, bytes: 0, fps: 0, interval: 400 };
let lastTickAt = 0;

function nativeWin(evt) { return BrowserWindow.fromWebContents(evt.sender); }

ipcMain.handle("native-probe", async () => native.probe());

// 切换手机/手表 AVD 模式（切换前会停止当前模拟器）
ipcMain.handle("native-set-mode", async (_evt, next) => {
  const cur = native.getMode();
  if (cur !== next && native.isEmulatorRunning()) {
    stopNativeFrames();
    stopNotificationRelay();
    native.stopEmulator();
  }
  native.setMode(next);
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
  const s = native.startEmulator();
  if (!s.ok) return { ok: false, msg: s.msg };
  // 等待系统启动（首次约 30~60 秒，异步不冻结窗口）
  const b = await native.waitBoot(180000);
  if (!b.ok) return { ok: false, msg: "Android 启动失败：" + b.msg };
  // 降低分辨率以加快屏幕回传
  try { native.setScreenSize(540, 1200); } catch {}
  // 启动屏幕帧循环
  startNativeFrames(win);
  startNotificationRelay(win);
  return { ok: true, serial: b.serial, probe: native.probe() };
});

ipcMain.handle("native-install-launch", async (evt, apkPath) => {
  if (!native.isEmulatorRunning()) return { ok: false, msg: "原生模拟器未运行" };
  return await native.installAndLaunch(apkPath);
});

ipcMain.handle("native-stop", async () => {
  stopNativeFrames();
  stopNotificationRelay();
  native.stopEmulator();
  return { ok: true };
});

ipcMain.handle("native-packages", async () => native.listPackages());

ipcMain.handle("native-apply-profile", async (_evt, w, h, density) => {
  return native.applyDeviceProfile(Number(w) || 540, Number(h) || 1200, Number(density) || 320);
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

// 游戏输入转发：点击 / 滑动 / 按键 → adb input（节流防抖）
let lastInputAt = 0;
ipcMain.handle("native-input", async (_evt, kind, a, b, c, d) => {
  const now = Date.now();
  // 按键不节流（游戏需要连击）；指针类限制 40ms
  if ((kind === "tap" || kind === "swipe") && now - lastInputAt < 40) return { ok: true, skipped: true };
  lastInputAt = now;
  try { return native.sendInput(kind, a, b, c, d); }
  catch (e) { return { ok: false, msg: e.message }; }
});

ipcMain.handle("native-frame-size", async () => native.frameSize());

// ═══════════════════════════════════════════════════════════
// iOS 运行时（解耦）：盒子不含固件，只探测 + 调用外部运行时
// ═══════════════════════════════════════════════════════════
function runCmd(cmd, args, timeout) {
  return new Promise((resolve) => {
    try {
      const p = spawn(cmd.file, cmd.args, { windowsHide: true, timeout: timeout || 20000 });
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
ipcMain.handle("ios-auto-install", async () => {
  const script = path.join(__dirname, "..", "tools", "install-ios-runtime.ps1");
  if (!fs.existsSync(script)) return { ok: false, msg: "安装脚本不存在" };
  const p = spawn("powershell.exe", [
    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script,
  ], { detached: true, stdio: "ignore", windowsHide: true });
  p.unref();
  return { ok: true, msg: "已启动安装，约 80 MB，请稍候在 iOS 面板点「重新检测」" };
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
  const r = await runCmd(ios.launchCommand(p.root, p.phone), 30000);
  iosRunning = r.ok || iosRunning;
  return { ok: r.ok, msg: r.ok ? "iOS 虚拟机已启动（首次可能需十几分钟）" : (r.err || r.msg || "启动失败") };
});

ipcMain.handle("ios-stop", async () => {
  const p = ios.probeRuntime();
  if (!p.found) return { ok: false, msg: "运行时未安装" };
  const r = await runCmd(ios.stopCommand(p.root), 30000);
  iosRunning = false;
  return { ok: r.ok, msg: r.ok ? "已停止" : (r.err || r.msg || "停止失败") };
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

ipcMain.handle("native-remove-image", async () => {
  if (!native.PATHS) return { ok: false, msg: "未找到 Android SDK" };
  if (native.isEmulatorRunning()) return { ok: false, msg: "请先停止模拟器" };
  try {
    const dir = native.PATHS.systemImage;
    if (!require("fs").existsSync(dir)) return { ok: true, msg: "镜像本就不存在" };
    require("fs").rmSync(dir, { recursive: true, force: true });
    return { ok: true, msg: "系统镜像已删除" };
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
  perf = { frames: 0, lastMs: 0, avgMs: 0, bytes: 0, fps: 0, interval: 250 };
  let alive = true;
  frameStop = () => { alive = false; };
  const tick = async () => {
    const t0 = Date.now();
    try {
      const buf = native.captureScreen();
      // 模拟器未就绪时 captureScreen 返回 null —— 不能 return，
      // 否则递归调度被跳过、抓帧永久停死（表现为画面黑屏 + 尚未开始回传）
      if (buf) {
        // contextBridge 的回调参数不支持直接传 Uint8Array，
        // 且 PNG 体积过大（760KB/帧）。这里用 Electron 内置 nativeImage 转成
        // JPEG 再 base64 传输，体积能降到十分之一左右。
        const jpg = nativeImage.createFromBuffer(buf).toJPEG(60);
        if (jpg && jpg.length) {
          win.webContents.send("native-frame", jpg.toString("base64"));
          perf.frames++;
          perf.bytes = jpg.length;
          perf.lastMs = Date.now() - t0;
          perf.avgMs = perf.avgMs ? Math.round(perf.avgMs * 0.8 + perf.lastMs * 0.2) : perf.lastMs;
          perf.fps = perf.avgMs ? Math.round(1000 / (perf.avgMs + Math.max(50, 250 - perf.avgMs))) : 0;
          // P5：自适应节奏 —— 抓帧耗时接近/超过间隔时放宽间隔，避免任务堆积
          if (perf.lastMs > perf.interval * 0.85) {
            perf.interval = Math.min(1200, perf.interval + 100);
          } else if (perf.lastMs < perf.interval * 0.4 && perf.interval > 300) {
            perf.interval = Math.max(300, perf.interval - 50);
          }
        }
      }
    } catch (e) {
      if (process.env.AB_DEBUG) console.log("[native-frame] 错误:", e && e.message);
    }
    // P5：递归调度而非固定 setInterval —— 抓帧耗时与轮询间隔不再叠加。
    // 目标周期 250ms；受 screencap 本身限制，实际约 1~2 fps。
    if (alive && !win.isDestroyed()) {
      nativeTimer = setTimeout(tick, Math.max(50, 250 - perf.lastMs));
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
  const poll = () => {
    if (!win || win.isDestroyed()) return;
    try {
      const list = native.readNotifications();
      for (const n of list) {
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
    } catch {}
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
