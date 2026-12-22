"use strict";
const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("sim", {
  pickApk: () => ipcRenderer.invoke("pick-apk"),
  loadApkPath: (p) => ipcRenderer.invoke("load-apk-path", p),
  getCurrent: () => ipcRenderer.invoke("get-current"),
  openExternal: (u) => ipcRenderer.invoke("open-external", u),
  onApkLoaded: (cb) => ipcRenderer.on("apk-loaded", (_e, payload) => cb(payload)),
  // iOS 运行时（解耦）
  iosProbe: () => ipcRenderer.invoke("ios-probe"),
  iosOpenInstall: () => ipcRenderer.invoke("ios-open-install"),
  iosOpenDocs: () => ipcRenderer.invoke("ios-open-docs"),
  iosAutoInstall: () => ipcRenderer.invoke("ios-auto-install"),
  iosPickPhone: () => ipcRenderer.invoke("ios-pick-phone"),
  iosStart: () => ipcRenderer.invoke("ios-start"),
  iosStop: () => ipcRenderer.invoke("ios-stop"),
  iosStatus: () => ipcRenderer.invoke("ios-status"),
  iosScreenshot: () => ipcRenderer.invoke("ios-screenshot"),
  iosFrameSize: () => ipcRenderer.invoke("ios-frame-size"),
  iosInput: (method, params) => ipcRenderer.invoke("ios-input", method, params),
  // 多标签页
  sessionOpen: (p) => ipcRenderer.invoke("session-open", p),
  sessionList: () => ipcRenderer.invoke("session-list"),
  sessionActivate: (id) => ipcRenderer.invoke("session-activate", id),
  sessionClose: (id) => ipcRenderer.invoke("session-close", id),
  // 局域网投屏
  lanStart: () => ipcRenderer.invoke("lan-start"),
  lanStop: () => ipcRenderer.invoke("lan-stop"),
  lanInfo: () => ipcRenderer.invoke("lan-info"),
  // 截图 / 录屏
  saveScreenshot: (dataUrl) => ipcRenderer.invoke("save-screenshot", dataUrl),
  saveRecording: (data) => ipcRenderer.invoke("save-recording", data),
  recordStart: () => ipcRenderer.invoke("record-start"),
  recordStop: () => ipcRenderer.invoke("record-stop"),
  onRecFrame: (cb) => ipcRenderer.on("rec-frame", (_e, d) => cb(d)),
  // 应用数据快照
  saveSnapshot: (data) => ipcRenderer.invoke("save-snapshot", data),
  loadSnapshot: () => ipcRenderer.invoke("load-snapshot"),
  // 应用存储代理（跨源 iframe 的 localStorage 读写，按包持久化）
  storageOp: (op, extra) => ipcRenderer.invoke("storage-op", op, extra),
  // 原生模式
  nativeProbe: () => ipcRenderer.invoke("native-probe"),
  nativeStart: () => ipcRenderer.invoke("native-start"),
  nativeInstallLaunch: (p, id, epoch) => ipcRenderer.invoke("native-install-launch", p, id, epoch),
  nativeStop: () => ipcRenderer.invoke("native-stop"),
  nativePackages: () => ipcRenderer.invoke("native-packages"),
  nativeFrameOn: () => ipcRenderer.invoke("native-frame-on"),
  nativeFrameOff: () => ipcRenderer.invoke("native-frame-off"),
  onNativeFrame: (cb) => {
    ipcRenderer.on("native-frame", (_e, buf) => {
      try { cb(buf); } catch (err) { console.error("[native-frame] 回调异常:", err); }
    });
  },
  onNativeNotification: (cb) => ipcRenderer.on("native-notification", (_e, n) => cb(n)),
  nativeApplyProfile: (w, h, d) => ipcRenderer.invoke("native-apply-profile", w, h, d),
  nativePerf: () => ipcRenderer.invoke("native-perf"),
  nativeSlim: () => ipcRenderer.invoke("native-slim"),
  nativeInput: (kind, a, b, c, d) => ipcRenderer.invoke("native-input", kind, a, b, c, d),
  nativeFrameSize: () => ipcRenderer.invoke("native-frame-size"),
  nativeSetMode: (m) => ipcRenderer.invoke("native-set-mode", m),
  nativeSetupWatch: () => ipcRenderer.invoke("native-setup-watch"),
  nativeInstallSdk: () => ipcRenderer.invoke("native-install-sdk"),
  nativeRemoveImage: () => ipcRenderer.invoke("native-remove-image"),
  // Electron 32+ 移除了 File.path，需通过 webUtils 取真实路径
  pathForFile: (file) => {
    try { return webUtils.getPathForFile(file); } catch { return file.path || file.name; }
  },
});
