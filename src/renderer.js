"use strict";
// 安卓盒子 AndroidBox · 渲染进程
const APP_NAME = "安卓盒子";
const APP_VERSION = "1.0.0";

const DEVICES = [
  { id: "pixel7", name: "Pixel 7", w: 380, h: 780, dpr: 2.75, ua: "Pixel 7" },
  { id: "galaxys24", name: "Galaxy S24", w: 384, h: 832, dpr: 3, ua: "SM-S921B" },
  { id: "xiaomi14", name: "小米 14", w: 393, h: 851, dpr: 3, ua: "23127PN0CC" },
  { id: "oneplus12", name: "一加 12", w: 402, h: 874, dpr: 3, ua: "CPH2581" },
  { id: "fold", name: "折叠屏", w: 344, h: 882, dpr: 2.5, ua: "SM-F956B" },
  { id: "tablet", name: "平板 10.1\"", w: 800, h: 1280, dpr: 2, ua: "SM-X200" },
];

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
}

function applyDevice() {
  const d = currentDevice;
  const scr = document.querySelector(".screen");
  scr.style.width = d.w + "px";
  scr.style.height = d.h + "px";
  $("chipDev").textContent = d.name;
  $("chipRes").textContent = `${d.w}×${d.h}`;
  $("chipDpi").textContent = `${d.dpr}x · ${Math.round(d.dpr * 160)}dpi`;
  fitDevice();
}

// 缩放适配：按可视区域把整机等比缩放，避免内容被窗口截断
function fitDevice() {
  const wrap = $("deviceWrap");
  const scaler = $("deviceScaler");
  const rotate = $("chkRotate").checked;
  const pad = 56;
  const availW = wrap.clientWidth - pad;
  const availH = wrap.clientHeight - pad;
  const baseW = currentDevice.w + 28;
  const baseH = currentDevice.h + 28;
  const needW = rotate ? baseH : baseW;
  const needH = rotate ? baseW : baseH;
  const scale = $("chkZoom").checked ? Math.min(1, availW / needW, availH / needH) : 1;
  scaler.style.transform = `scale(${scale})`;
}

function renderApkInfo(info) {
  loadedInfo = info;
  if (info && info.path) currentApkPath = info.path;
  $("apkInfo").hidden = false;
  if (info.iconDataUrl) {
    $("apkIcon").src = info.iconDataUrl;
    $("apkIcon").classList.remove("no-icon");
  } else {
    // APK 没有可用图标时，退回安卓盒子自己的品牌标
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
  $("iWeb").textContent = info.hasWebAssets ? (info.webRoot || "").replace(/\/$/, "") : "无（原生 APK）";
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
  frame.setAttribute("sandbox", "allow-scripts allow-forms allow-modals allow-popups allow-same-origin allow-downloads");
  $("placeholder").classList.add("hidden");
  frame.src = `http://127.0.0.1:${loadedPort}/index.html?dev=${encodeURIComponent(d.id)}`;
  $("stState").textContent = "运行中";
  $("stageTip").textContent = `正在运行 ${loadedInfo ? loadedInfo.fileName : "APK"}`;
}

async function loadApkViaDialog() {
  const res = await window.sim.pickApk();
  if (!res || !res.ok) return;
  loadedPort = res.port;
  renderApkInfo(res.info);
  $("stPort").textContent = "127.0.0.1:" + res.port;
  loadIntoFrame();
}

function initButtons() {
  $("btnPick").onclick = loadApkViaDialog;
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
    if (!/\.apk$/i.test(f.name)) return toast("请拖入 .apk 文件");
    const p = window.sim.pathForFile(f);
    if (!p) return toast("无法读取文件路径，请用「打开 APK 文件」按钮");
    const res = await window.sim.loadApkPath(p);
    if (res && res.ok) {
      loadedPort = res.port;
      renderApkInfo(res.info);
      $("stPort").textContent = "127.0.0.1:" + res.port;
      loadIntoFrame();
    }
  });
}

function tickClock() {
  const d = new Date();
  $("sbClock").textContent = `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}

window.addEventListener("DOMContentLoaded", async () => {
  document.title = `${APP_NAME} AndroidBox · v${APP_VERSION}`;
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
    loadIntoFrame();
  });
});

/* ═══════════════════════════════════════════════════════════
   原生模式：启动官方 Android Emulator，实时回传屏幕帧，
   通过 adb 安装并启动原生 APK。
   ═══════════════════════════════════════════════════════════ */
let runMode = "web";         // "web" | "native"
let nativeBusy = false;

function setRunMode(mode) {
  runMode = mode;
  document.querySelectorAll(".ms-btn").forEach(b => b.classList.toggle("active", b.dataset.mode === mode));
  const nativeOn = mode === "native";
  $("nativePanel").classList.toggle("hidden", !nativeOn);
  $("appFrame").classList.toggle("hidden", nativeOn);
  $("nativeFrame").classList.toggle("hidden", !nativeOn);
  if (!nativeOn) {
    window.sim.nativeFrameOff().catch(() => {});
    if (loadedInfo) loadIntoFrame();
  } else {
    window.sim.nativeFrameOn().catch(() => {});
  }
  renderNativePanel();
}

function setNpRow(dotId, valId, ok, text) {
  const dot = $(dotId), val = $(valId);
  if (dot) dot.className = "np-dot " + (ok ? "ok" : "warn");
  if (val) val.textContent = text;
}

async function renderNativePanel() {
  const p = await window.sim.nativeProbe();
  const c = p.components || {};
  const vOk = !!(p.virtualization && p.virtualization.available);
  setNpRow("npDotVirt", "npVirt", vOk,
    vOk ? ("可用（" + p.virtualization.accel + "）") : (p.virtualization.hint || "不可用"));
  setNpRow("npDotEmu", "npEmu", !!c.emulator, c.emulator ? "已安装" : "缺失");
  setNpRow("npDotImg", "npImg", !!c.systemImage, c.systemImage ? "Android 14 (google_apis)" : "缺失");
  setNpRow("npDotAvd", "npAvd", !!(p.avd && p.avd.exists),
    (p.avd && p.avd.exists) ? p.avd.name : "未创建（启动时自动创建）");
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
    badge.textContent = p.ready ? "就绪" : "待配置";
    badge.className = "np-badge " + (p.ready ? "ok" : "warn");
  }
}

async function nativeStart() {
  if (nativeBusy) return;
  nativeBusy = true;
  const btn = $("btnNativeStart");
  if (btn) { btn.disabled = true; btn.textContent = "启动中…"; }
  toast("正在启动 Android 模拟器，首次约需 30~60 秒…");
  const r = await window.sim.nativeStart();
  nativeBusy = false;
  if (btn) { btn.disabled = false; btn.textContent = "启动 Android 模拟器"; }
  if (!r.ok) {
    toast("启动失败：" + r.msg);
    renderNativePanel();
    return;
  }
  toast("Android 已启动，正在安装并运行 APK…");
  if (currentApkPath) {
    const ir = await window.sim.nativeInstallLaunch(currentApkPath);
    toast(ir.ok ? ir.msg : "安装/启动失败：" + ir.msg);
  } else {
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
});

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
