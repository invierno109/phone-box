"use strict";
// 手机盒子 PhoneBox · 渲染进程
const APP_NAME = "手机盒子";
const APP_VERSION = "1.0.0";

const BUILTIN = [
  { id: "pixel7", name: "Pixel 7", w: 380, h: 780, dpr: 2.75, ua: "Pixel 7" },
  { id: "galaxys24", name: "Galaxy S24", w: 384, h: 832, dpr: 3, ua: "SM-S921B" },
  { id: "xiaomi14", name: "小米 14", w: 393, h: 851, dpr: 3, ua: "23127PN0CC" },
  { id: "oneplus12", name: "一加 12", w: 402, h: 874, dpr: 3, ua: "CPH2581" },
  { id: "fold", name: "折叠屏", w: 344, h: 882, dpr: 2.5, ua: "SM-F956B" },
  { id: "tablet", name: "平板 10.1\"", w: 800, h: 1280, dpr: 2, ua: "SM-X200" },
  { id: "watch_square", name: "方表", w: 396, h: 396, dpr: 2, ua: "Watch", watch: true },
  { id: "watch_round", name: "圆表", w: 454, h: 454, dpr: 2, ua: "Watch", watch: true, round: true },
];

const DEVICES_KEY = "phonebox-custom-devices-v1";
function migrateKey(oldKey, newKey) {
  try { if (!localStorage.getItem(newKey) && localStorage.getItem(oldKey)) localStorage.setItem(newKey, localStorage.getItem(oldKey)); } catch {}
}
// 品牌迁移：新键不存在时把旧键的值搬过来（旧键名仅在此迁移逻辑中出现）
migrateKey("androidbox-custom-devices-v1", DEVICES_KEY);
function loadCustomDevices() {
  try {
    const a = JSON.parse(localStorage.getItem(DEVICES_KEY) || "[]");
    return Array.isArray(a) ? a.filter(d => d && d.id && d.name && d.w > 0 && d.h > 0) : [];
  } catch { return []; }
}
function saveCustomDevices(list) {
  localStorage.setItem(DEVICES_KEY, JSON.stringify(list));
}
const DEVICES = BUILTIN.concat(loadCustomDevices());

const $ = (id) => document.getElementById(id);
let currentDevice = DEVICES[0];
let loadedPort = 0;
let loadedInfo = null;
let currentApkPath = null;   // 当前加载的 APK 磁盘路径（原生模式要用它来 adb install）

function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add("hidden"), 2600);
}

function fmtSize(bytes) {
  if (!bytes) return "—";
  const mb = bytes / 1048576;
  return mb >= 1 ? mb.toFixed(2) + " MB" : (bytes / 1024).toFixed(0) + " KB";
}

// ---------- 设备卡片 ----------
function initDevices() {
  const grid = $("devGrid");
  grid.innerHTML = "";
  const maxH = Math.max(...DEVICES.map(d => d.h));
  DEVICES.forEach(d => {
    const b = document.createElement("button");
    b.className = "dev-card" + (d.id === currentDevice.id ? " active" : "");
    b.dataset.id = d.id;
    b.innerHTML = "";
    const nm = document.createElement("span"); nm.className = "dc-name"; nm.textContent = d.name;
    const rs = document.createElement("span"); rs.className = "dc-res"; rs.textContent = `${d.w}×${d.h} @${d.dpr}x`;
    const bar = document.createElement("span"); bar.className = "dc-bar";
    const fill = document.createElement("i"); fill.style.width = Math.round(d.h / maxH * 100) + "%";
    bar.appendChild(fill);
    b.appendChild(nm); b.appendChild(rs); b.appendChild(bar);
    // 自定义设备可删除（内置设备不可删）
    if (d.custom) {
      const del = document.createElement("span");
      del.className = "dc-del"; del.textContent = "×"; del.title = "删除自定义设备";
      del.onclick = (e) => {
        e.stopPropagation();
        if (!confirm(`删除自定义设备「${d.name}」？`)) return;
        const list = loadCustomDevices().filter(x => x.id !== d.id);
        saveCustomDevices(list);
        const idx = DEVICES.findIndex(x => x.id === d.id);
        if (idx >= 0) DEVICES.splice(idx, 1);
        if (currentDevice.id === d.id) currentDevice = DEVICES[0];
        initDevices(); applyDevice();
        toast("已删除自定义设备");
      };
      b.appendChild(del);
    }
    b.onclick = () => {
      currentDevice = DEVICES.find(x => x.id === d.id) || DEVICES[0];
      document.querySelectorAll(".dev-card").forEach(c => c.classList.toggle("active", c.dataset.id === currentDevice.id));
      applyDevice();
      if (loadedInfo) loadIntoFrame();
      // P4：原生模式跟随设备预设（分辨率按 dpr 放大到设备物理像素）
      if (runMode === "native") {
        window.sim.nativeApplyProfile(
          Math.round(currentDevice.w * Math.min(currentDevice.dpr, 2)),
          Math.round(currentDevice.h * Math.min(currentDevice.dpr, 2)),
          Math.round(160 * currentDevice.dpr)
        ).then(r => {
          if (r && r.ok) toast("模拟器已切换到 " + currentDevice.name + " 的屏幕规格");
        }).catch(() => {});
      }
    };
    grid.appendChild(b);
  });
  applyDevice();
  // 自定义设备表单
  const btn = $("btnAddDev");
  if (btn && !btn._bound) {
    btn._bound = true;
    btn.onclick = () => {
      const name = $("cdName").value.trim();
      const w = parseInt($("cdW").value, 10), h = parseInt($("cdH").value, 10);
      const dpr = parseFloat($("cdDpr").value);
      if (!name || !(w >= 240 && w <= 1400) || !(h >= 400 && h <= 2000) || !(dpr >= 1 && dpr <= 4)) {
        toast("请填写有效的名称、宽高（240~1400 / 400~2000）与密度（1~4）");
        return;
      }
      if (DEVICES.some(d => d.name === name)) { toast("设备名称已存在"); return; }
      const dev = { id: "custom_" + Date.now(), name, w, h, dpr, ua: name, custom: true };
      const list = loadCustomDevices(); list.push(dev); saveCustomDevices(list);
      DEVICES.push(dev);
      $("cdName").value = "";
      currentDevice = dev;
      initDevices(); applyDevice();
      toast(`已添加自定义设备「${name}」`);
    };
  }
}

function applyDevice() {
  const d = currentDevice;
  const scr = document.querySelector(".screen");
  scr.style.width = d.w + "px";
  scr.style.height = d.h + "px";
  // 手表形态：给机身加 watch/round class，CSS 画表带与圆形表盘
  const dev = $("device");
  if (dev) {
    dev.classList.toggle("watch", !!d.watch);
    dev.classList.toggle("round", !!d.round);
  }
  $("chipDev").textContent = d.name;
  $("chipRes").textContent = `${d.w}×${d.h}`;
  $("chipDpi").textContent = `${d.dpr}x · ${Math.round(d.dpr * 160)}dpi`;
  fitDevice();
}

// 缩放适配：按可视区域把整机等比缩放，避免内容被窗口截断
// ---------- 沉浸模式 ----------
let immersive = false;

// ── 原生模式沉浸：模拟器分辨率动态适配窗口比例 ──
// 普通模式保持设备预设分辨率；沉浸时按窗口宽高比重设分辨率，
// 让画面原生比例 == 窗口比例 → 铺满、不变形、点击坐标准。
let immersiveResizeTimer = null;
let immersiveBaseProfile = null; // 进入沉浸前的 {w,h,dpi}，退出时恢复

function applyImmersiveResolution() {
  if (!immersive || runMode !== "native") return;
  try {
    const wrap = $("deviceWrap");
    const wpx = wrap.clientWidth, hpx = wrap.clientHeight;
    if (!wpx || !hpx) return;
    const dpr = Math.min(currentDevice.dpr || 2, 2);
    // 目标像素：以窗口 CSS 尺寸 × dpr 为基准，clamp 到合理范围并取偶数
    let w = Math.round(wpx * dpr / 2) * 2;
    let h = Math.round(hpx * dpr / 2) * 2;
    w = Math.max(400, Math.min(1600, w));
    h = Math.max(400, Math.min(1600, h));
    const density = Math.round(160 * dpr * (w / (currentDevice.w * dpr || 1)));
    window.sim.nativeApplyProfile(w, h, Math.max(120, Math.min(480, density)))
      .then((r) => {
        if (r && r.ok) {
          // 分辨率变了 → 刷新帧尺寸缓存，否则点击坐标按旧尺寸算会错位
          setTimeout(() => {
            window.sim.nativeFrameSize().then(f => {
              if (f && f.w && f.h) { frameSizeCache = f; drawMapGuide(); updateMapReadout(); }
            }).catch(() => {});
          }, 600);
        }
      })
      .catch(() => {});
  } catch {}
}

function restoreImmersiveResolution() {
  if (!immersiveBaseProfile) return;
  const { w, h, dpi } = immersiveBaseProfile;
  window.sim.nativeApplyProfile(w, h, dpi).catch(() => {});
  immersiveBaseProfile = null;
}

// 沉浸模式：网页内容 #app 默认有 max-width(760/820px)，窗口拉宽时两边留白、
// 感觉「宽度无法再放大」。沉浸时注入样式取消上限，让内容随窗口铺满。
function applyImmersiveWebWidth(on) {
  try {
    const doc = $("appFrame").contentDocument;
    if (!doc || !doc.head) return;
    let tag = doc.getElementById("phonebox-immersive-style");
    if (on) {
      if (!tag) {
        tag = doc.createElement("style");
        tag.id = "phonebox-immersive-style";
        tag.textContent = "#app{max-width:none !important;width:100% !important;padding-left:8px !important;padding-right:8px !important}";
        doc.head.appendChild(tag);
      }
    } else if (tag) tag.remove();
  } catch {}
}

function setImmersive(on) {
  immersive = !!on;
  document.body.classList.toggle("immersive", immersive);
  $("btnImmersive").textContent = immersive ? "⛶ 退出沉浸" : "⛶ 沉浸";
  // 普通(iOS/Web)模式开沉浸时，确保原生状态遮罩不盖住画面
  // （原生模式启动失败后 error 遮罩可能残留，否则沉浸下看起来是全黑）
  if (runMode !== "native") {
    const st = $("nativeStatus"); if (st) st.classList.add("hidden");
    applyImmersiveWebWidth(immersive);
  } else {
    if (immersive) {
      // 记录进入沉浸前的设备预设分辨率，供退出时恢复
      const dpr = Math.min(currentDevice.dpr || 2, 2);
      immersiveBaseProfile = {
        w: Math.round(currentDevice.w * dpr),
        h: Math.round(currentDevice.h * dpr),
        dpi: Math.round(160 * currentDevice.dpr),
      };
      applyImmersiveResolution();
    } else restoreImmersiveResolution();
  }
  fitDevice();
  toast(immersive ? "沉浸模式：屏幕铺满窗口，Esc 退出" : "已退出沉浸模式");
}

function fitDevice() {
  if (immersive) {
    // 沉浸模式由 CSS 直接铺满（.screen/.viewport 100%），画面随窗口尺寸自适应
    const scr = document.querySelector(".screen");
    if (scr) { scr.style.width = ""; scr.style.height = ""; }
    $("deviceScaler").style.transform = "none";
    requestAnimationFrame(() => { if (typeof drawMapGuide === "function") drawMapGuide(); });
    return;
  }
  const wrap = $("deviceWrap");
  const scaler = $("deviceScaler");
  const rotate = $("chkRotate").checked;
  const pad = 56;
  const availW = wrap.clientWidth - pad;
  const availH = wrap.clientHeight - pad;
  // 手表有上下表带（各约 48px），缩放时预留额外空间避免被裁切
  const extra = currentDevice.watch ? 110 : 28;
  const baseW = currentDevice.w + extra;
  const baseH = currentDevice.h + extra;
  const needW = rotate ? baseH : baseW;
  const needH = rotate ? baseW : baseH;
  const scale = $("chkZoom").checked ? Math.min(1, availW / needW, availH / needH) : 1;
  scaler.style.transform = `scale(${scale})`;
  // 映射框位置随设备尺寸/旋转变化
  if (typeof drawMapGuide === "function") {
    requestAnimationFrame(() => { drawMapGuide(); updateMapReadout(); });
  }
}

function renderApkInfo(info) {
  loadedInfo = info;
  if (info && info.path) currentApkPath = info.path;
  $("apkInfo").hidden = false;
  if (info.iconDataUrl) {
    $("apkIcon").src = info.iconDataUrl;
    $("apkIcon").classList.remove("no-icon");
  } else {
    // APK 没有可用图标时，退回手机盒子自己的品牌标
    $("apkIcon").src = "../assets/icon.png";
    $("apkIcon").classList.add("no-icon");
  }
  $("apkName").textContent = info.fileName;
  $("iLabel").textContent = info.label || info.package || "—";
  $("iPkg").textContent = info.package || "—";
  $("iVer").textContent = info.versionName ? `${info.versionName} (${info.versionCode ?? "?"})` : "—";
  $("iSize").textContent = fmtSize(info.size);
  $("iEntries").textContent = info.entries;
  $("iPerms").textContent = (info.permissions || []).length;
  $("iWeb").textContent = info.hasWebAssets
    ? (info.webRoot || "").replace(/\/$/, "") + "/" + (info.entryHtml || "")
    : "无（纯原生包，仅能静态查看，无法在 Windows 运行）";
  const plat = $("iPlatform");
  if (plat) {
    const names = { apk: "Android · APK", ipa: "iOS · IPA", hap: "HarmonyOS · HAP" };
    plat.textContent = names[info.kind] || info.platform || "—";
  }
  const ul = $("permList");
  ul.innerHTML = "";
  const perms = info.permissions || [];
  if (!perms.length) {
    const li = document.createElement("li");
    li.textContent = "（无声明权限）";
    ul.appendChild(li);
  }
  perms.forEach(p => {
    const li = document.createElement("li");
    li.textContent = p;
    ul.appendChild(li);
  });
}

function loadIntoFrame() {
  if (!loadedPort) return;
  const d = currentDevice;
  const frame = $("appFrame");
  // 游戏需要指针锁定与全屏权限；allow-same-origin 保证 localStorage 数据管理可用
  frame.setAttribute("sandbox", "allow-scripts allow-forms allow-modals allow-popups allow-same-origin allow-downloads allow-pointer-lock allow-presentation allow-orientation-lock");
  $("placeholder").classList.add("hidden");
  frame.src = `http://127.0.0.1:${loadedPort}/index.html?dev=${encodeURIComponent(d.id)}`;
  // iframe 重新加载后 document 重建，若正处于沉浸模式需重新注入铺满样式
  frame.addEventListener("load", () => { if (immersive) applyImmersiveWebWidth(true); }, { once: true });
  $("stState").textContent = "运行中";
  $("stageTip").textContent = `正在运行 ${loadedInfo ? loadedInfo.fileName : "APK"}`;
}

// 多标签：id -> { id, info, port }
const tabs = new Map();
let activeTabId = null;

async function renderTabs() {
  const bar = $("tabbar");
  if (!bar) return;
  bar.innerHTML = "";
  const list = await window.sim.sessionList().catch(() => []);
  // 同步本地记录（有些标签是命令行参数打开时建的）
  for (const t of list) if (!tabs.has(t.id)) tabs.set(t.id, t);
  for (const id of [...tabs.keys()]) if (!list.some(t => t.id === id)) tabs.delete(id);
  tabs.forEach((t, id) => {
    const b = document.createElement("button");
    b.className = "apk-tab" + (id === activeTabId ? " active" : "");
    const nm = document.createElement("span"); nm.className = "tab-name"; nm.textContent = t.name || t.info?.fileName || "APK";
    const x = document.createElement("span"); x.className = "tab-close"; x.textContent = "×"; x.title = "关闭标签";
    x.onclick = async (e) => {
      e.stopPropagation();
      await window.sim.sessionClose(id);
      tabs.delete(id);
      if (activeTabId === id) {
        activeTabId = null;
        const next = tabs.keys().next().value;
        if (next) await switchTab(next);
        else { loadedInfo = null; loadedPort = 0; $("appFrame").src = "about:blank"; $("placeholder").classList.remove("hidden"); }
      }
      renderTabs();
    };
    b.onclick = () => switchTab(id);
    b.appendChild(nm); b.appendChild(x);
    bar.appendChild(b);
  });
}

async function switchTab(id) {
  const t = tabs.get(id);
  if (!t) return;
  const r = await window.sim.sessionActivate(id);
  if (!r) return;
  activeTabId = id;
  loadedPort = r.port;
  renderApkInfo(r.info);
  $("stPort").textContent = "127.0.0.1:" + r.port;
  loadIntoFrame();
  renderTabs();
}

function rememberTab(id, info, port) {
  if (id) {
    tabs.set(id, { id, info, port, name: info.fileName });
    activeTabId = id;
  }
  renderTabs();
}

async function loadApkViaDialog() {
  const res = await window.sim.pickApk();
  if (!res) return;
  if (!res.ok) { if (res.msg) toast(res.msg); return; }
  loadedPort = res.port;
  renderApkInfo(res.info);
  $("stPort").textContent = "127.0.0.1:" + res.port;
  rememberTab(res.id, res.info, res.port);
  loadIntoFrame();
}

function initButtons() {
  $("btnPick").onclick = loadApkViaDialog;
  initIosButtons();
  $("btnImmersive").onclick = () => setImmersive(!immersive);
  $("btnExitImmersive").onclick = () => setImmersive(false);
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && immersive) { e.preventDefault(); setImmersive(false); }
  });
  $("btnReload").onclick = () => {
    if (!loadedInfo) return toast("还没加载 APK");
    toast("重新加载…");
    loadIntoFrame();
  };
  $("btnClear").onclick = () => {
    if (!loadedInfo) return toast("还没加载 APK");
    try {
      const w = $("appFrame").contentWindow;
      if (w && w.localStorage) { w.localStorage.clear(); toast("已清除该应用的本地数据"); loadIntoFrame(); }
      else toast("无法访问应用存储");
    } catch (e) { toast("清除失败：" + e.message); }
  };
  $("btnLan").onclick = async () => {
    const cur = await window.sim.lanInfo();
    if (cur.active) {
      await window.sim.lanStop();
      $("stLan").textContent = "未开启";
      $("btnLan").textContent = "📡 开启局域网投屏";
      toast("投屏已关闭");
      return;
    }
    const r = await window.sim.lanStart();
    if (!r.ok) return toast("投屏启动失败");
    const urls = (r.ips || []).map(ip => `http://${ip}:${r.port}/?t=${r.token}`);
    $("stLan").innerHTML = urls.length
      ? `<span title="${urls.join('\n')}">已开启 · ${r.port}</span>` : `已开启 · ${r.port}`;
    $("btnLan").textContent = "📡 关闭局域网投屏";
    toast(urls.length ? "投屏地址：" + urls[0] : "投屏已开启（未检测到局域网 IP）");
    console.log("[投屏地址]", urls);
  };
  $("btnShot").onclick = async () => {
    const r = await window.sim.saveScreenshot("");
    if (r.ok) toast("截图已保存");
    else if (r.msg) toast("截图失败：" + r.msg);
  };
  // 录屏：CDP 帧 → 离屏 canvas → MediaRecorder
  let rec = null;
  const recCanvas = document.createElement("canvas");
  const rctx = recCanvas.getContext("2d");
  const recImage = new Image();
  window.sim.onRecFrame((b64) => {
    if (!rec) return;
    recImage.onload = () => {
      if (!rec) return;
      recCanvas.width = recImage.naturalWidth; recCanvas.height = recImage.naturalHeight;
      rctx.drawImage(recImage, 0, 0);
    };
    recImage.src = "data:image/jpeg;base64," + b64;
  });
  $("btnRec").onclick = async () => {
    if (!rec) {
      if (typeof MediaRecorder === "undefined" || !recCanvas.captureStream) {
        return toast("当前环境不支持录屏");
      }
      const r = await window.sim.recordStart();
      if (!r.ok) return toast("录屏启动失败：" + r.msg);
      try {
        const stream = recCanvas.captureStream(15);
        const mime = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find(
          m => MediaRecorder.isTypeSupported(m)) || "";
        rec = { mr: new MediaRecorder(stream, mime ? { mimeType: mime } : {}), chunks: [], tracks: [] };
        rec.mr.ondataavailable = e => { if (e.data && e.data.size) rec && rec.chunks.push(e.data); };
        rec.mr.onstop = async () => {
          const chunks = rec ? rec.chunks : [];
          rec = null;
          await window.sim.recordStop();
          if (!chunks.length) return toast("没有录到画面");
          const blob = new Blob(chunks, { type: "video/webm" });
          const buf = await blob.arrayBuffer();
          let bin = ""; const u8 = new Uint8Array(buf);
          for (let i = 0; i < u8.length; i += 8192) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 8192));
          const sr = await window.sim.saveRecording(btoa(bin));
          if (sr.ok) toast("录屏已保存");
          else if (sr.msg) toast("保存失败：" + sr.msg);
        };
        rec.mr.start(500);
        stream.getTracks().forEach(t => { rec && rec.tracks.push(t); });
        $("btnRec").textContent = "⏹ 停止录屏";
        toast("录屏中…再次点击停止并保存");
      } catch (e) {
        rec = null; await window.sim.recordStop();
        toast("录屏启动失败：" + e.message);
      }
    } else {
      const r = rec;
      rec = null;
      $("btnRec").textContent = "⏺ 录屏";
      r.mr.stop();
      r.tracks.forEach(t => t.stop());
    }
  };
  $("btnExportData").onclick = async () => {
    if (!loadedInfo) return toast("还没加载 APK");
    try {
      const w = $("appFrame").contentWindow;
      const ls = w && w.localStorage ? w.localStorage : null;
      if (!ls) return toast("无法访问应用存储");
      const data = { schema: "phonebox-snapshot/1", exportedAt: new Date().toISOString(),
        origin: $("appFrame").src, localStorage: {} };
      for (let i = 0; i < ls.length; i++) { const k = ls.key(i); data.localStorage[k] = ls.getItem(k); }
      const r = await window.sim.saveSnapshot(JSON.stringify(data, null, 2));
      if (r.ok) toast("已导出 " + Object.keys(data.localStorage).length + " 项数据");
      else if (r.msg) toast("导出失败：" + r.msg);
    } catch (e) { toast("导出失败：" + e.message); }
  };
  $("btnImportData").onclick = async () => {
    if (!loadedInfo) return toast("还没加载 APK");
    const r = await window.sim.loadSnapshot();
    if (!r.ok) { if (r.msg) toast(r.msg); return; }
    try {
      const d = JSON.parse(r.data);
      if (!d.localStorage || typeof d.localStorage !== "object") throw new Error("快照内容不对");
      const w = $("appFrame").contentWindow;
      if (!w || !w.localStorage) throw new Error("无法访问应用存储");
      for (const [k, v] of Object.entries(d.localStorage)) w.localStorage.setItem(k, v);
      toast("已导入 " + Object.keys(d.localStorage).length + " 项数据，即将重载");
      setTimeout(() => loadIntoFrame(), 400);
    } catch (e) { toast("导入失败：" + e.message); }
  };
  $("chkRotate").onchange = e => { $("device").classList.toggle("rotate", e.target.checked); fitDevice(); };
  $("chkZoom").onchange = fitDevice;
  window.addEventListener("resize", fitDevice);
  $("navBack").onclick = () => { try { $("appFrame").contentWindow.history.back(); } catch {} };
  $("navHome").onclick = () => { try { $("appFrame").contentWindow.location.reload(); } catch {} };
  $("navRecents").onclick = () => toast("最近任务（当前版本暂不实现多任务切换）");

  // 拖拽 APK 进来
  window.addEventListener("dragover", e => e.preventDefault());
  window.addEventListener("drop", async (e) => {
    e.preventDefault();
    const f = e.dataTransfer.files[0];
    if (!f) return;
    if (!/\.(apk|ipa|hap|hsp|app)$/i.test(f.name)) return toast("请拖入 .apk / .ipa / .hap 文件");
    const p = window.sim.pathForFile(f);
    if (!p) return toast("无法读取文件路径，请用「打开 APK 文件」按钮");
    const res = await window.sim.loadApkPath(p);
    if (res && res.ok) {
      loadedPort = res.port;
      renderApkInfo(res.info);
      $("stPort").textContent = "127.0.0.1:" + res.port;
      rememberTab(res.id, res.info, res.port);
      loadIntoFrame();
    } else if (res && res.msg) toast(res.msg);
  });
}

function tickClock() {
  const d = new Date();
  $("sbClock").textContent = `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}

window.addEventListener("DOMContentLoaded", async () => {
  document.title = `${APP_NAME} PhoneBox · v${APP_VERSION}`;
  initDevices();
  initButtons();
  tickClock();
  setInterval(tickClock, 20000);
  window.sim.getCurrent().then((cur) => {
    if (cur && cur.ok) {
      loadedPort = cur.port;
      renderApkInfo(cur.info);
      $("stPort").textContent = "127.0.0.1:" + cur.port;
      loadIntoFrame();
      return;
    }
    // 主进程可能仍在解析 APK（较慢时 getCurrent 会先拿到空），
    // 这里轮询几次，避免因时序错位导致 APK 永远加载不上。
    let tries = 0;
    const retry = () => {
      if (++tries > 20) return;
      setTimeout(() => {
        window.sim.getCurrent().then((c2) => {
          if (c2 && c2.ok) {
            loadedPort = c2.port;
            renderApkInfo(c2.info);
            $("stPort").textContent = "127.0.0.1:" + c2.port;
            loadIntoFrame();
          } else retry();
        });
      }, 250);
    };
    retry();
  });
  window.sim.onApkLoaded((payload) => {
    if (!payload) return;
    loadedPort = payload.port;
    renderApkInfo(payload.info);
    $("stPort").textContent = "127.0.0.1:" + payload.port;
    rememberTab(payload.id, payload.info, payload.port);
    loadIntoFrame();
  });
});

/* ═══════════════════════════════════════════════════════════
   原生模式：启动官方 Android Emulator，实时回传屏幕帧，
   通过 adb 安装并启动原生 APK。
   ═══════════════════════════════════════════════════════════ */
let runMode = "web";         // "web" | "native"
let nativeBusy = false;

// ── 原生模式启动状态（画面区显式进度确认）──
let nativeStage = "idle";    // idle | booting | waiting | installing | ready | error
function setNativeStage(stage, desc) {
  nativeStage = stage;
  const box = $("nativeStatus");
  if (!box) return;
  if (stage === "ready") { box.classList.add("hidden"); return; }
  box.classList.remove("hidden");
  const spinner = $("nsSpinner"), icon = $("nsIcon"), steps = $("nsSteps");
  const title = $("nsTitle"), d = $("nsDesc");
  if (stage === "idle") {
    spinner.classList.add("hidden"); icon.classList.remove("hidden");
    steps.classList.add("hidden");
    title.textContent = "原生模式已就绪";
    d.textContent = desc || "未启动模拟器。在左侧面板点「启动 Android 模拟器」开始。";
  } else {
    spinner.classList.remove("hidden"); icon.classList.add("hidden");
    steps.classList.remove("hidden");
    const titles = { booting: "正在启动 Android 模拟器", waiting: "等待 Android 系统开机", installing: "正在安装并运行应用", error: "启动未完成" };
    title.textContent = titles[stage] || "原生模式";
    d.textContent = desc || (stage === "error" ? "请查看下方提示，或重试。" : "首次启动约需 30~60 秒，请稍候…");
    const order = ["booting", "waiting", "installing"];
    const cur = order.indexOf(stage);
    order.forEach((s, i) => {
      const el = $("nsStep" + (i + 1));
      if (!el) return;
      el.classList.toggle("done", i < cur);
      el.classList.toggle("doing", i === cur);
    });
  }
}

function setRunMode(mode) {
  runMode = mode;
  document.querySelectorAll(".ms-btn").forEach(b => b.classList.toggle("active", b.dataset.mode === mode));
  const nativeOn = mode === "native", iosOn = mode === "ios";
  $("nativePanel").classList.toggle("hidden", !nativeOn);
  $("iosPanel").classList.toggle("hidden", !iosOn);
  $("appFrame").classList.toggle("hidden", nativeOn || iosOn);
  // iOS 与原生模式共用画面元素（两者不同时激活）
  $("nativeFrame").classList.toggle("hidden", !(nativeOn || iosOn));
  if (!nativeOn) {
    window.sim.nativeFrameOff().catch(() => {});
    if (immersive) restoreImmersiveResolution();
    if (loadedInfo && !iosOn) loadIntoFrame();
    const st = $("nativeStatus"); if (st) st.classList.add("hidden");
    // 映射框/准星是原生模式专用叠加层，切回 Web/iOS 必须清掉（否则绿框残留）
    const g = $("mapGuide"), c = $("mapCross");
    if (g) g.classList.add("hidden");
    if (c) c.classList.add("hidden");
  } else {
    // 每次进入原生模式都重新点亮抓帧（离开时 nativeFrameOff 会停掉）
    window.sim.nativeFrameOn().catch(() => {});
    window._lastNativeFrameAt = Date.now();
    // 有帧缓存先短暂显示旧画面；若 3 秒内没有新帧，兜底提示改回等待态
    if (window._nativeFrameSeen) {
      setNativeStage("ready");
      clearTimeout(window._nativeStaleTimer);
      window._nativeStaleTimer = setTimeout(() => {
        if (runMode === "native" && Date.now() - (window._lastNativeFrameAt || 0) > 3000) {
          setNativeStage("waiting", "画面回传中断，正在等待模拟器重新出图…");
          window.sim.nativeFrameOn().catch(() => {});
        }
      }, 3500);
    } else setNativeStage("idle");
  }
  if (iosOn) { renderIosPanel(); startIosFrames(); }
  else stopIosFrames();
  renderNativePanel();
}

// ---------- iOS 模式（解耦：只探测 + 调用外部运行时） ----------
let iosTimer = null;
let iosFrame = null;
async function renderIosPanel() {
  let p = null;
  try { p = await window.sim.iosProbe(); } catch {}
  if (!p) return;
  const set = (dot, val, ok, text) => {
    const d = $(dot), v = $(val);
    if (d) d.className = "np-dot " + (ok ? "ok" : "warn");
    if (v) v.textContent = text;
  };
  set("iosDotRt", "iosRt", p.found && !!p.controller,
    p.found ? (p.controller ? "已就绪" : "缺控制脚本") : "未安装（点「一键安装指引」）");
  set("iosDotFw", "iosFw", p.phoneReady,
    p.phoneReady ? p.phone : "未就绪（需自行制作，约 13.5 GB）");
  const badge = $("iosBadge");
  if (badge) {
    const ready = p.found && p.controller && p.phoneReady;
    badge.className = "np-badge " + (ready ? "ok" : "warn");
    badge.textContent = ready ? "可启动" : "待配置";
  }
}

function startIosFrames() {
  stopIosFrames();
  const tick = async () => {
    if (runMode !== "ios") return;
    try {
      const url = await window.sim.iosScreenshot();
      if (url && runMode === "ios") {
        $("nativeFrame").src = url;
        if (!iosFrame) {
          iosFrame = await window.sim.iosFrameSize().catch(() => ({ w: 1170, h: 2532 }));
          frameSizeCache = iosFrame;
          drawMapGuide(); updateMapReadout();
        }
      }
    } catch {}
    if (runMode === "ios") iosTimer = setTimeout(tick, 700);
  };
  tick();
}

function stopIosFrames() {
  if (iosTimer) { clearTimeout(iosTimer); iosTimer = null; }
}

// 应用内说明弹窗（iOS 引导，不跳外部网页）
function showIosGuide(title, html) {
  $("iosGuideTitle").textContent = title;
  $("iosGuideBody").innerHTML = html;
  $("iosGuide").classList.remove("hidden");
}
function closeIosGuide() { $("iosGuide").classList.add("hidden"); }

const IOS_INSTALL_GUIDE = `
<h4>一键自动安装（推荐）</h4>
<p>点「一键自动安装运行时」，程序会在后台下载官方 vphone-windows 安装器（约 80 MB）并静默安装，<b>不会</b>在启动时自动运行。</p>
<h4>手动安装</h4>
<ol>
<li>打开官方发布页，下载 <code>vphone-windows-*-setup.exe</code>；</li>
<li>双击安装，默认装到 <code>%LOCALAPPDATA%\\Programs\\vphone-windows</code>；</li>
<li>回到本面板点「重新检测」，运行时一栏显示「已就绪」即可。</li>
</ol>
<h4>这套机制说明</h4>
<p>手机盒子<b>不内置</b>任何 iOS 固件，也不分发 Apple 文件；运行时只是调用外部命令行工具。
安装运行时后还需自行制作固件（约 13.5 GB），见「固件制作说明」。</p>`;

const IOS_DOCS_GUIDE = `
<h4>固件是什么</h4>
<p>固件是一个 <code>phone</code> 目录，必须包含 <code>Disk.img</code> 等文件（约 13.5 GB）。
本盒子只负责探测并调用它，不提供、不分发固件。</p>
<h4>怎么获得</h4>
<ol>
<li>按官方运行时自带的制作工具，在自己的 Windows 上生成本地固件目录；</li>
<li>生成完成后，回到本面板点「选择固件目录」，选中那个 <code>phone</code> 文件夹；</li>
<li>面板「固件目录」一栏显示路径即接入成功，再点「启动 iOS」。</li>
</ol>
<h4>能力边界</h4>
<p>这是外部运行时方案，启动较慢（首次约 10 分钟）；部分依赖特定系统服务的 App 可能受限。
手机盒子不打包固件、不自动下载固件。</p>`;

function initIosButtons() {
  $("btnIosStart").onclick = async () => {
    const r = await window.sim.iosStart();
    toast(r.ok ? (r.msg || "已启动") : ("启动失败：" + r.msg));
    $("iosReadout").textContent = "状态：" + (r.ok ? "启动中（首次约 10 分钟）" : r.msg);
  };
  $("btnIosStop").onclick = async () => {
    const r = await window.sim.iosStop();
    toast(r.ok ? "已停止" : ("停止失败：" + r.msg));
    $("iosReadout").textContent = "状态：已停止";
  };
  $("btnIosPick").onclick = async () => {
    const r = await window.sim.iosPickPhone();
    if (!r.ok) toast(r.msg || "已取消");
    else { toast("固件目录已接入"); renderIosPanel(); }
  };
  $("btnIosAutoInstall").onclick = async () => {
    const r = await window.sim.iosAutoInstall();
    toast(r.ok ? r.msg : ("安装启动失败：" + r.msg));
  };
  // 原生模式：手机 / 手表 AVD 切换
  const setNativeMode = async (m) => {
    if (nativeMode === m) return;
    nativeMode = m;
    const r = await window.sim.nativeSetMode(m);
    $("btnNativeModePhone").classList.toggle("active", m === "phone");
    $("btnNativeModeWatch").classList.toggle("active", m === "watch");
    $("btnNativeStart").textContent = m === "watch" ? "启动手表模拟器" : "启动 Android 模拟器";
    toast(r.ok ? (m === "watch" ? "已切换到手表（Wear OS），首次需下载 4.2 GB 镜像" : "已切换到手机模式") : "切换失败：" + r.msg);
    renderNativePanel();
  };
  $("btnNativeModePhone").onclick = () => setNativeMode("phone");
  $("btnNativeModeWatch").onclick = () => setNativeMode("watch");
  $("btnNativeSetupWatch").onclick = async () => {
    const r = await window.sim.nativeSetupWatch();
    toast(r.ok ? r.msg : ("手表 AVD 创建失败：" + r.msg));
    renderNativePanel();
  };
  $("btnIosInstall").onclick = () => showIosGuide("运行时安装说明", IOS_INSTALL_GUIDE);
  $("btnIosDocs").onclick = () => showIosGuide("固件制作说明", IOS_DOCS_GUIDE);
  $("iosGuideClose").onclick = closeIosGuide;
  $("iosGuideOk").onclick = closeIosGuide;
  $("iosGuide").onclick = (e) => { if (e.target === $("iosGuide")) closeIosGuide(); };
}

function setNpRow(dotId, valId, ok, text) {
  const dot = $(dotId), val = $(valId);
  if (dot) dot.className = "np-dot " + (ok ? "ok" : "warn");
  if (val) val.textContent = text;
}

let nativeMode = "phone"; // "phone" | "watch"

async function renderNativePanel() {
  const p = await window.sim.nativeProbe();
  const c = p.components || {};
  const isWatch = nativeMode === "watch";
  const imgOk = isWatch ? !!c.watchImage : !!c.systemImage;
  const avdOk = !!(p.avd && p.avd.exists && String(p.avd.name).includes(isWatch ? "watch" : "phonebox"));
  const vOk = !!(p.virtualization && p.virtualization.available);
  setNpRow("npDotVirt", "npVirt", vOk,
    vOk ? ("可用（" + p.virtualization.accel + "）") : (p.virtualization.hint || "不可用"));
  setNpRow("npDotEmu", "npEmu", !!c.emulator, c.emulator ? "已安装" : "缺失");
  setNpRow("npDotImg", "npImg", imgOk,
    imgOk ? (isWatch ? "Wear OS 5 (API 34)" : "Android 14 (google_apis)") : "缺失");
  setNpRow("npDotAvd", "npAvd", avdOk,
    (p.avd && p.avd.exists) ? p.avd.name : "未创建（点「手表 AVD」或启动时自动创建）");
  let perf = null;
  try { perf = await window.sim.nativePerf(); } catch {}
  setNpRow("npDotSlim", "npSlim", !!(perf && perf.slim && perf.slim.exists && perf.slim.on === 0),
    perf && perf.slim && perf.slim.exists ? `传感器已关闭 ${perf.slim.off} 项` : "未检测");
  const perfEl = $("npPerf");
  if (perfEl) {
    perfEl.textContent = perf && perf.frames
      ? `${perf.fps || 0} fps · 抓帧 ${perf.avgMs || 0}ms · 帧包 ${Math.round((perf.lastBytes || 0) / 1024)}KB`
      : "尚未开始回传";
  }
  const badge = $("npBadge");
  if (badge) {
    const ready = vOk && !!c.emulator && imgOk && avdOk;
    badge.textContent = ready ? "就绪" : "待配置";
    badge.className = "np-badge " + (ready ? "ok" : "warn");
  }
}

async function nativeStart() {
  if (nativeBusy) return;
  nativeBusy = true;
  const btn = $("btnNativeStart");
  if (btn) { btn.disabled = true; btn.textContent = "启动中…"; }
  // 阶段 1：启动模拟器（IPC 内部会等 adb 上线 + 开机）
  setNativeStage("booting", "正在启动 Android 模拟器，首次约需 30~60 秒…");
  // IPC 是整体的，无法拿到内部进度；用定时器推进步骤，让用户看到「在动」
  const stepTimer = setTimeout(() => { if (nativeStage === "booting") setNativeStage("waiting", "模拟器进程已拉起，正在等待 Android 系统开机…"); }, 15000);
  let r;
  try { r = await window.sim.nativeStart(); }
  catch (e) { r = { ok: false, msg: e.message || String(e) }; }
  clearTimeout(stepTimer);
  nativeBusy = false;
  if (btn) { btn.disabled = false; btn.textContent = "启动 Android 模拟器"; }
  if (!r.ok) {
    setNativeStage("error", "启动失败：" + (r.msg || "未知错误"));
    toast("启动失败：" + r.msg);
    renderNativePanel();
    return;
  }
  // 阶段 3：安装并运行应用
  setNativeStage("installing", "模拟器已就绪，正在安装并运行应用…");
  if (currentApkPath) {
    const ir = await window.sim.nativeInstallLaunch(currentApkPath);
    toast(ir.ok ? ir.msg : "安装/启动失败：" + ir.msg);
    if (!ir.ok) setNativeStage("error", "安装失败：" + (ir.msg || "未知错误"));
  } else {
    setNativeStage("idle", "Android 已启动，请先在上方选择要运行的 APK，然后再次点击启动。");
    toast("Android 已启动，请先在上方选择要运行的 APK");
  }
  $("placeholder").classList.add("hidden");
  renderNativePanel();
}

window.sim.onNativeFrame((b64) => {
  if (runMode !== "native") return;
  const img = $("nativeFrame");
  if (!img || typeof b64 !== "string") return;
  // 直接用 data URL：file:// 页面下 blob: 会被 CSP 拒绝（img-src 不匹配 null origin），
  // data: 则始终可用。主进程送来的是 base64 的 JPEG。
  img.src = "data:image/jpeg;base64," + b64;
  // 收到帧 → 画面已就绪，移除启动进度遮罩（并刷新 staleness 计时）
  window._nativeFrameSeen = true;
  window._lastNativeFrameAt = Date.now();
  clearTimeout(window._nativeStaleTimer);
  setNativeStage("ready");
  // 通知映射层刷新画面尺寸（原生模式刚启动 / 分辨率变化时）
  if (!window._mapFrameNotified) {
    window._mapFrameNotified = true;
    window.dispatchEvent(new Event("native-frame-ready"));
  }
});

// 坐标映射配置（可编辑 + 持久化）
const MAP_KEY = "phonebox-coordinate-mapping-v1";
migrateKey("androidbox-coordinate-mapping-v1", MAP_KEY);
function loadMapCfg() {
  try {
    const o = JSON.parse(localStorage.getItem(MAP_KEY) || "{}");
    return window.Mapping ? window.Mapping.clampCfg(o) : window.Mapping.defaults();
  } catch { return window.Mapping ? window.Mapping.defaults() : {}; }
}
function saveMapCfg(cfg) {
  try { localStorage.setItem(MAP_KEY, JSON.stringify(cfg)); } catch {}
}
let mapCfg = loadMapCfg();

// 原生模式画面渲染的 object-fit 与映射配置保持一致
function applyMapFit() {
  const img = $("nativeFrame");
  if (img) img.style.objectFit = mapCfg.fit === "none" ? "contain" : mapCfg.fit;
}
// 映射框 / 准星叠加层
function drawMapGuide() {
  const img = $("nativeFrame"), guide = $("mapGuide");
  // 仅原生模式 + 非沉浸显示校准框；沉浸是纯净画面，不要绿框
  if (runMode !== "native" || immersive) { if (guide) guide.classList.add("hidden"); return; }
  if (!img || !guide || !frameSizeCache) return;
  const r = img.getBoundingClientRect();
  const a = window.Mapping.activeRect(r.width, r.height, frameSizeCache.w, frameSizeCache.h, mapCfg);
  if (!a) return;
  guide.style.left = a.x + "px"; guide.style.top = a.y + "px";
  guide.style.width = a.w + "px"; guide.style.height = a.h + "px";
  guide.classList.toggle("hidden", !mapCfg.showGuide);
}
function updateMapReadout(extra) {
  const el = $("mcReadout");
  if (!el) return;
  const f = frameSizeCache ? `${frameSizeCache.w}×${frameSizeCache.h}` : "—";
  const img = $("nativeFrame");
  let act = "—";
  if (img && frameSizeCache) {
    const r = img.getBoundingClientRect();
    const a = window.Mapping.activeRect(r.width, r.height, frameSizeCache.w, frameSizeCache.h, mapCfg);
    if (a) act = `${Math.round(a.w)}×${Math.round(a.h)} @${Math.round(a.x)},${Math.round(a.y)}`;
  }
  el.textContent = `画面 ${f} | 有效区 ${act}${extra ? " | " + extra : ""}`;
}

// 面板控件绑定
function initMapControls() {
  const bind = (id, key, fmt) => {
    const el = $(id);
    if (!el || el._bound) return;
    el._bound = true;
    const apply = () => {
      let v = el.type === "checkbox" ? el.checked : el.value;
      mapCfg[key] = v;
      mapCfg = window.Mapping.clampCfg(mapCfg);
      saveMapCfg(mapCfg);
      const label = $("mc" + key[0].toUpperCase() + key.slice(1) + "V");
      if (label && fmt) label.textContent = fmt(v);
      applyMapFit(); drawMapGuide(); updateMapReadout();
    };
    el.addEventListener("input", apply);
    el.addEventListener("change", apply);
    // 初始化控件显示
    if (el.type === "checkbox") el.checked = !!mapCfg[key];
    else el.value = mapCfg[key];
    const label = $("mc" + key[0].toUpperCase() + key.slice(1) + "V");
    if (label && fmt) label.textContent = fmt(el.value);
  };
  bind("mcFit", "fit");
  bind("mcZoom", "zoom", v => Number(v).toFixed(2) + "×");
  bind("mcOffsetX", "offsetX", v => Math.round(Number(v) * 100) + "%");
  bind("mcOffsetY", "offsetY", v => Math.round(Number(v) * 100) + "%");
  bind("mcRotate", "rotate", v => v + "°");
  bind("mcFlipX", "flipX");
  bind("mcFlipY", "flipY");
  // 叠加层开关（独立于映射参数，但也持久化）
  for (const id of ["mcGuide", "mcCross"]) {
    const el = $(id);
    if (!el || el._bound) continue;
    el._bound = true;
    const key = id === "mcGuide" ? "showGuide" : "showCross";
    if (mapCfg[key] !== undefined) el.checked = !!mapCfg[key];
    el.addEventListener("change", () => {
      mapCfg[key] = el.checked;
      saveMapCfg(mapCfg);
      drawMapGuide();
    });
  }
  const reset = $("mcReset");
  if (reset && !reset._bound) {
    reset._bound = true;
    reset.onclick = () => {
      mapCfg = window.Mapping.defaults();
      mapCfg.showGuide = true; mapCfg.showCross = true;
      saveMapCfg(mapCfg);
      $("mcGuide").checked = true; $("mcCross").checked = true;
      initMapControls();
      applyMapFit(); drawMapGuide(); updateMapReadout();
      toast("坐标映射已恢复默认");
    };
  }
  applyMapFit();
}

// 游戏输入转发（原生模式）
let frameSizeCache = null;
(function initGameInput() {
  const img = $("nativeFrame");
  if (!img) return;
  let down = null;

  const toDevice = async (ev) => {
    const r = img.getBoundingClientRect();
    if (!frameSizeCache || !r.width || !r.height) return null;
    const px = ev.clientX - r.left, py = ev.clientY - r.top;
    return window.Mapping.toDevice(px, py, r.width, r.height,
      frameSizeCache.w, frameSizeCache.h, mapCfg);
  };
  const showCross = (dev) => {
    const cross = $("mapCross");
    if (immersive) return; // 沉浸模式不显示点击准星，保持纯净画面
    if (!cross || !frameSizeCache || !mapCfg.showCross) return;
    const r = img.getBoundingClientRect();
    const s = window.Mapping.toScreen(dev.x, dev.y, r.width, r.height,
      frameSizeCache.w, frameSizeCache.h, mapCfg);
    if (!s) return;
    cross.style.left = s.x + "px"; cross.style.top = s.y + "px";
    cross.classList.remove("hidden");
    clearTimeout(showCross._t);
    showCross._t = setTimeout(() => cross.classList.add("hidden"), 1500);
  };

  img.addEventListener("pointerdown", async (e) => {
    if (runMode !== "native" && runMode !== "ios") return;
    if (!frameSizeCache) frameSizeCache = runMode === "ios"
      ? await window.sim.iosFrameSize().catch(() => ({ w: 1170, h: 2532 }))
      : await window.sim.nativeFrameSize();
    const p = await toDevice(e);
    if (!p) return;
    e.preventDefault();
    img.setPointerCapture && img.setPointerCapture(e.pointerId);
    down = { x: p.x, y: p.y, t: Date.now() };
    showCross(p);
    updateMapReadout(`点击 → ${p.x},${p.y}`);
    if (runMode === "ios") {
      window.sim.iosInput("tap", { x: p.x, y: p.y }).catch(() => {});
    } else {
      window.sim.nativeInput("tap", p.x, p.y).catch(() => {});
    }
  });

  img.addEventListener("pointerup", async (e) => {
    if ((runMode !== "native" && runMode !== "ios") || !down) return;
    const start = down;
    down = null;
    const p = await toDevice(e);
    if (!p) return;
    const dist = Math.hypot(p.x - start.x, p.y - start.y);
    if (dist > 24) {
      e.preventDefault();
      if (runMode === "ios") {
        window.sim.iosInput("swipe", { from: [start.x, start.y], to: [p.x, p.y] }).catch(() => {});
      } else {
        window.sim.nativeInput("swipe", start.x, start.y, p.x, p.y).catch(() => {});
      }
    }
  });

  // 键盘按键映射：方向键/WASD/空格/回车/返回等常用游戏键
  const KEYMAP = {
    ArrowUp: 19, ArrowDown: 20, ArrowLeft: 21, ArrowRight: 22,
    w: 19, W: 19, s: 20, S: 20, a: 21, A: 21, d: 22, D: 22,
    " ": 62, Enter: 66, Escape: 4, Backspace: 67,
    "1": 8, "2": 9, "3": 10, "4": 11, "5": 12, "6": 13,
  };
  window.addEventListener("keydown", (e) => {
    if (runMode !== "native" || !immersive) return;
    const code = KEYMAP[e.key];
    if (code === undefined) return;
    if (e.key === "Escape") return;
    e.preventDefault();
    window.sim.nativeInput("key", code).catch(() => {});
  });

  // 画面尺寸缓存：进入原生模式或每次帧到达时刷新
  window.addEventListener("native-frame-ready", () => {
    window.sim.nativeFrameSize().then(f => {
      if (f && (!frameSizeCache || f.w !== frameSizeCache.w || f.h !== frameSizeCache.h)) {
        frameSizeCache = f; drawMapGuide(); updateMapReadout();
      }
    }).catch(() => {});
  });
  window.addEventListener("resize", () => {
    drawMapGuide(); updateMapReadout();
    // 原生沉浸：窗口变化时动态重设模拟器分辨率（节流，避免频繁 adb 调用）
    if (immersive && runMode === "native") {
      clearTimeout(immersiveResizeTimer);
      immersiveResizeTimer = setTimeout(applyImmersiveResolution, 400);
    }
  });
  initMapControls();
})();

// P4：通知横幅（3 秒后自动收起）
let notifBannerTimer = null;
window.sim.onNativeNotification((n) => {
  if (runMode !== "native") return;
  const b = $("notifBanner");
  if (!b || !n) return;
  b.innerHTML = "";
  const t = document.createElement("div"); t.className = "nb-title"; t.textContent = n.title || n.pkg || "通知";
  const x = document.createElement("div"); x.className = "nb-text"; x.textContent = n.text || "";
  b.appendChild(t);
  if (n.text) b.appendChild(x);
  b.classList.remove("hidden");
  clearTimeout(notifBannerTimer);
  notifBannerTimer = setTimeout(() => b.classList.add("hidden"), 3200);
});

document.querySelectorAll(".ms-btn").forEach(b => {
  b.onclick = () => setRunMode(b.dataset.mode);
});
$("btnNativeStart").onclick = () => nativeStart();
$("btnNativeStop").onclick = async () => {
  await window.sim.nativeStop();
  toast("原生模拟器已停止");
  renderNativePanel();
};
$("btnNativeSlim").onclick = async () => {
  // 关闭传感器通过主进程接口；重启模拟器后生效
  try {
    const res = await window.sim.nativeSlim();
    toast(res.ok ? `已关闭 ${res.changed.length} 项传感器（重启模拟器后生效）` : "关闭失败：" + res.msg);
  } catch { toast("当前版本不支持此操作"); }
  renderNativePanel();
};
$("btnNativeInstallSdk").onclick = async () => {
  if (!confirm("将下载 Android Emulator 与系统镜像（数 GB），确定继续？")) return;
  const r = await window.sim.nativeInstallSdk();
  toast(r.ok ? r.msg : "启动下载失败：" + r.msg);
};
$("btnNativeRemoveImage").onclick = async () => {
  if (!confirm("确定删除系统镜像？删除后原生模式需重新下载。")) return;
  const r = await window.sim.nativeRemoveImage();
  toast(r.ok ? r.msg : "删除失败：" + r.msg);
  renderNativePanel();
};
