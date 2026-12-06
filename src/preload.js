"use strict";
const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("sim", {
  pickApk: () => ipcRenderer.invoke("pick-apk"),
  loadApkPath: (p) => ipcRenderer.invoke("load-apk-path", p),
  getCurrent: () => ipcRenderer.invoke("get-current"),
  openExternal: (u) => ipcRenderer.invoke("open-external", u),
  onApkLoaded: (cb) => ipcRenderer.on("apk-loaded", (_e, payload) => cb(payload)),
  // Electron 32+ 移除了 File.path，需通过 webUtils 取真实路径
  pathForFile: (file) => {
    try { return webUtils.getPathForFile(file); } catch { return file.path || file.name; }
  },
});
