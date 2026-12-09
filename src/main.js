"use strict";
// 安卓模拟器（自研）· 主进程
// 原理：APK 本质是 zip，里面 assets/public 就是 WebView 应用的全部内容。
// 本程序起一个本地 HTTP 服务托管这些资源，再用 Chromium（同手机 WebView 同源内核）渲染，
// 外层套一个安卓手机外壳（状态栏/导航条/机身）。因此无需任何第三方安卓模拟器。
const { app, BrowserWindow, ipcMain, dialog, shell, nativeImage, Notification } = require("electron");
const path = require("path");
const fs = require("fs");
const http = require("http");
const { openApk, inspectApk } = require("./apk");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg",
};

let server = null;
let serverPort = 0;
let currentZip = null;
let currentInfo = null;

function startServer() {
  return new Promise((resolve) => {
    server = http.createServer(async (req, res) => {
      try {
        if (!currentZip) { res.writeHead(503); res.end("no apk loaded"); return; }
        let urlPath = decodeURIComponent(req.url.split("?")[0]);
        if (urlPath === "/") urlPath = "/index.html";
        // 防目录穿越
        const entry = "assets/public" + urlPath;
        const names = currentZip.names;
        const target = names.includes(entry) ? entry
          : (names.includes("assets/public" + urlPath + "/index.html") ? "assets/public" + urlPath + "/index.html" : null);
        if (!target) {
          const fallback = names.find(n => n === "assets/public/index.html");
          if (!fallback) { res.writeHead(404); res.end("not found"); return; }
          const buf = await currentZip.read(fallback);
          res.writeHead(200, { "Content-Type": MIME[".html"] });
          res.end(buf);
          return;
        }
        const buf = await currentZip.read(target);
        const ext = path.extname(target).toLowerCase();
        res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream", "Cache-Control": "no-store" });
        res.end(buf);
      } catch (e) {
        res.writeHead(500); res.end(String(e && e.message || e));
      }
    });
    server.listen(0, "127.0.0.1", () => {
      serverPort = server.address().port;
      resolve(serverPort);
    });
  });
}

async function loadApk(apkPath) {
  if (currentZip) { try { currentZip.close(); } catch {} currentZip = null; }
  const zip = await openApk(apkPath);
  currentZip = zip;
  const info = await inspectApk(apkPath);
  currentInfo = info;
  // 图标单独取出（data URL 传给渲染层显示）
  if (info.iconEntry) {
    try {
      const buf = await zip.read(info.iconEntry);
      const ext = path.extname(info.iconEntry).toLowerCase();
      info.iconDataUrl = `data:${MIME[ext] || "image/png"};base64,${buf.toString("base64")}`;
    } catch { info.iconDataUrl = null; }
  }
  return info;
}

const APP_NAME = "安卓盒子";
const APP_ID = "AndroidBox";
const APP_VERSION = "1.0.0";

function createWindow() {
  const win = new BrowserWindow({
    width: 1360, height: 940, minWidth: 1000, minHeight: 720,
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
    await startServer();
    const win = createWindow();
    // 打开 APK 的三种来源（按优先级）：
    //   1. 环境变量 ANDROIDBOX_APK —— 供脚本/文件关联调用
    //   2. 命令行参数（开发版：electron . path/to/app.apk；
    //      产品版：安卓盒子.exe <app目录> path/to/app.apk）
    //   3. 无参数（用户手动选择）
    const envApk = process.env.ANDROIDBOX_APK;
    const arg = (envApk && fs.existsSync(envApk) ? envApk : null)
      || process.argv.find(a => /\.apk$/i.test(a) && fs.existsSync(a));
    if (arg && fs.existsSync(arg)) {
      try {
        const info = await loadApk(arg);
        // 关键：loadApk 可能耗时较长，页面可能已经加载完成。
        // 若此时才注册 did-finish-load，事件永不触发 → 渲染层收不到通知，
        // 且渲染层自己的 getCurrent() 兜底发生在 APK 就绪之前 → APK 永远加载不上。
        // 因此按当前加载状态决定：还在加载就等事件，已加载完立刻补发。
        const deliver = () => win.webContents.send("apk-loaded", { info, port: serverPort });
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
    filters: [{ name: "APK 安装包", extensions: ["apk"] }],
    properties: ["openFile"],
  });
  if (res.canceled || !res.filePaths.length) return { ok: false };
  const info = await loadApk(res.filePaths[0]);
  return { ok: true, info, port: serverPort };
});

ipcMain.handle("load-apk-path", async (evt, p) => {
  const info = await loadApk(p);
  return { ok: true, info, port: serverPort };
});

ipcMain.handle("get-current", async () => {
  if (!currentInfo) return { ok: false };
  return { ok: true, info: currentInfo, port: serverPort };
});

ipcMain.handle("open-external", async (evt, url) => {
  if (typeof url === "string" && /^https?:\/\//i.test(url)) shell.openExternal(url);
});

// ═══════════════════════════════════════════════════════════
// 原生模式（Native Mode）—— 运行任意原生 APK
// ═══════════════════════════════════════════════════════════
const native = require("./native");
let nativeTimer = null;
let frameStop = null;
// P5：帧回传性能统计与自适应节奏
let perf = { frames: 0, lastMs: 0, avgMs: 0, bytes: 0, fps: 0, interval: 400 };
let lastTickAt = 0;

function nativeWin(evt) { return BrowserWindow.fromWebContents(evt.sender); }

ipcMain.handle("native-probe", async () => native.probe());

ipcMain.handle("native-start", async (evt) => {
  const win = nativeWin(evt);
  const probe = native.probe();
  if (!probe.components.emulator || !probe.components.systemImage) {
    return { ok: false, msg: "缺少 Android SDK 组件（emulator / 系统镜像）" };
  }
  if (!probe.virtualization.available) {
    return { ok: false, msg: "CPU 虚拟化不可用：" + probe.virtualization.hint };
  }
  if (!probe.avd.exists) {
    const c = native.createAvd();
    if (!c.ok) return { ok: false, msg: "创建 AVD 失败：" + c.out };
  }
  const s = native.startEmulator();
  if (!s.ok) return { ok: false, msg: s.msg };
  // 等待系统启动（首次约 30~60 秒）
  const b = native.waitBoot(180000);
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

// P5：镜像一键安装 / 删除（通过 SDK 命令行，非阻塞返回启动结果）
ipcMain.handle("native-install-sdk", async () => {
  const p = native.PATHS;
  if (!p) return { ok: false, msg: "未找到 Android SDK" };
  try {
    const cp = require("child_process");
    const bat = p.sdkmanager;
    if (!require("fs").existsSync(bat)) return { ok: false, msg: "缺少 sdkmanager" };
    cp.spawn(bat, ["emulator", native.SYSTEM_IMAGE_PKG], {
      detached: true, stdio: "ignore",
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
      if (!buf) return;
      // contextBridge 的回调参数不支持直接传 Uint8Array，
      // 且 PNG 体积过大（760KB/帧）。这里用 Electron 内置 nativeImage 转成
      // JPEG 再 base64 传输，体积能降到十分之一左右。
      const jpg = nativeImage.createFromBuffer(buf).toJPEG(60);
      if (!jpg || !jpg.length) return;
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
