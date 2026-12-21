"use strict";
/**
 * 原生模式（Native Mode）—— 让手机盒子运行任意原生 APK
 *
 * 原理：复用 Google 官方 Android Emulator（Apache-2.0），提供完整的
 *      Dalvik/ART、系统服务与通知机制；本模块负责：
 *        · 环境检测（虚拟化加速 / SDK 组件 / AVD 就绪状态）
 *        · AVD 生命周期（创建 / 启动 / 停止）
 *        · 通过 adb 安装并启动 APK
 *        · 窗口内嵌（把 emulator 窗口 HWND 挂到 Electron 窗口里）
 *
 * 依赖：Android SDK（emulator + system-images + platform-tools）
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync, execFile, spawn } = require("child_process");

// Windows 安全更新后（CVE-2024-27980），Node ≥ 22 直接 spawn .bat/.cmd 会抛 EINVAL，
// 必须显式经 cmd.exe /c 转发。所有 SDK 批处理调用统一走这里。
function toCmd(cmd, args) {
  return /\.bat$|\.cmd$/i.test(cmd) ? ["cmd.exe", ["/c", cmd, ...args]] : [cmd, args];
}
function sdkEnv(extra) {
  return Object.assign({}, process.env, {
    ANDROID_HOME: SDK, ANDROID_SDK_ROOT: SDK, JAVA_HOME: ANDROID_JAVA_HOME,
  }, extra || {});
}

// ────────────────────────── SDK 路径探测 ──────────────────────────
function findSdkRoot() {
  const cands = [
    process.env.ANDROID_SDK_ROOT,
    process.env.ANDROID_HOME,
    path.join(os.homedir(), "AppData", "Local", "Android", "Sdk"),
    path.join(os.homedir(), "Android", "Sdk"),
    "E:\\dev\\android-sdk",
    "C:\\Android\\Sdk",
  ].filter(Boolean);
  for (const c of cands) {
    try { if (fs.existsSync(path.join(c, "platform-tools", "adb.exe"))) return c; } catch {}
  }
  return null;
}

const SDK = findSdkRoot();
const PATHS = SDK ? {
  root: SDK,
  emulator: path.join(SDK, "emulator", "emulator.exe"),
  adb: path.join(SDK, "platform-tools", "adb.exe"),
  avdmanager: path.join(SDK, "cmdline-tools", "latest", "bin", "avdmanager.bat"),
  sdkmanager: path.join(SDK, "cmdline-tools", "latest", "bin", "sdkmanager.bat"),
  systemImage: path.join(SDK, "system-images", "android-34", "google_apis", "x86_64"),
} : null;

const AVD_NAME = "phonebox";
// 兼容旧品牌时期创建的 AVD：优先用新名，没有则回退旧名，避免用户重下环境
const AVD_LEGACY_NAMES = ["androidbox"];

// 手表 AVD（Wear OS 5 / API 34 / x86_64）；手机与手表两套 AVD 共存
const WATCH_AVD_NAME = "phonebox_watch";
const WATCH_SYSTEM_IMAGE_PKG = "system-images;android-34;android-wear;x86_64";
let mode = "phone"; // "phone" | "watch"，由 setMode 切换

function setMode(next) { mode = next === "watch" ? "watch" : "phone"; }
function getMode() { return mode; }

function resolveAvdName() {
  const avdHome = path.join(os.homedir(), ".android", "avd");
  if (mode === "watch") {
    if (fs.existsSync(path.join(avdHome, WATCH_AVD_NAME + ".avd"))) return WATCH_AVD_NAME;
    return WATCH_AVD_NAME;
  }
  if (fs.existsSync(path.join(avdHome, AVD_NAME + ".avd"))) return AVD_NAME;
  for (const legacy of AVD_LEGACY_NAMES) {
    if (fs.existsSync(path.join(avdHome, legacy + ".avd"))) return legacy;
  }
  return AVD_NAME;
}
const SYSTEM_IMAGE_PKG = "system-images;android-34;google_apis;x86_64";
const ANDROID_JAVA_HOME = process.env.JAVA_HOME || "E:\\Java\\jdk-21";

// ────────────────────────── 通用工具 ──────────────────────────
function run(cmd, args, opts = {}) {
  const [file, argv] = toCmd(cmd, args);
  try {
    return execFileSync(file, argv, {
      encoding: "utf8", timeout: opts.timeout || 60000,
      input: opts.input !== undefined ? opts.input : "no\n",
      env: sdkEnv(),
      stdio: opts.stdio || "pipe",
    });
  } catch (e) {
    if (opts.throwOnFail) throw e;
    return (e.stdout || "") + (e.stderr || "");
  }
}

function adb(args, opts = {}) {
  if (!PATHS) return { ok: false, out: "未找到 Android SDK" };
  try {
    const out = run(PATHS.adb, args, { timeout: opts.timeout || 60000 });
    return { ok: true, out: String(out).trim() };
  } catch (e) {
    return { ok: false, out: String((e.stdout || "") + (e.stderr || e.message)).trim() };
  }
}

/** 异步调用（不阻塞主进程事件循环），批处理自动经 cmd.exe */
function runAsync(cmd, args, timeoutMs = 60000) {
  return new Promise((resolve) => {
    const [file, argv] = toCmd(cmd, args);
    try {
      execFile(file, argv, { timeout: timeoutMs, env: sdkEnv(), windowsHide: true },
        (err, stdout, stderr) => resolve({
          ok: !err,
          out: String(stdout || "").trim(),
          err: String((stderr || "") + (err && err.message ? err.message : "")).trim(),
        }));
    } catch (e) { resolve({ ok: false, out: "", err: e.message }); }
  });
}

// ────────────────────────── 环境检测 ──────────────────────────
let virtCache = null; // { at, result }，-accel-check 要跑模拟器进程（秒级），缓存 60s
function detectVirtualization() {
  if (virtCache && Date.now() - virtCache.at < 60000) return virtCache.result;
  // 用 emulator 自带的 -accel-check（最权威，直接问 WHPX/Hyper-V）
  if (!PATHS || !fs.existsSync(PATHS.emulator)) {
    return { available: false, reason: "未安装 Android Emulator", detail: "缺少 emulator 组件" };
  }
  let out = "";
  try {
    out = run(PATHS.emulator, ["-accel-check"], { timeout: 30000 });
  } catch (e) {
    out = String((e.stdout || "") + (e.stderr || ""));
  }
  const usable = /is installed and usable|accel:\s*1/i.test(out);
  const whpx = /WHPX/i.test(out);
  const haxm = /HAXM/i.test(out);
  const result = {
    available: usable,
    accel: usable ? (whpx ? "WHPX" : "HAXM") : "无",
    detail: out.split("\n").map(s => s.trim()).filter(Boolean).slice(0, 4).join(" · "),
    hint: usable
      ? `硬件加速可用（${whpx ? "WHPX" : "HAXM"}）`
      : "CPU 虚拟化未启用或被占用。请在 BIOS 开启 Intel VT-x / AMD-V；Windows 11 还需启用「虚拟机平台」。",
  };
  virtCache = { at: Date.now(), result };
  return result;
}

function detectComponents() {
  if (!PATHS) return { emulator: false, systemImage: false, adb: false, watchImage: false };
  const watchImg = path.join(SDK, "system-images", "android-34", "android-wear", "x86_64");
  return {
    emulator: fs.existsSync(PATHS.emulator),
    systemImage: fs.existsSync(PATHS.systemImage),
    adb: fs.existsSync(PATHS.adb),
    watchImage: fs.existsSync(watchImg),
  };
}

function detectAvd() {
  // 优先看目录（avdmanager 会等待输入，不可靠）
  const avdHome = path.join(os.homedir(), ".android", "avd");
  const name = resolveAvdName();
  const dir = path.join(avdHome, name + ".avd");
  if (fs.existsSync(dir)) return { exists: true, name, path: dir };
  if (!PATHS || !fs.existsSync(PATHS.avdmanager)) return { exists: false };
  const out = run(PATHS.avdmanager, ["list", "avd"], { timeout: 30000 });
  const m = /Name:\s*([^\r\n]+)/.exec(out);
  return { exists: !!m, name: m ? m[1].trim() : null };
}

// 汇总检测结果（给界面用）
function probe() {
  const comp = detectComponents();
  const virt = detectVirtualization();
  const avd = detectAvd();
  const ready = comp.emulator && comp.systemImage && comp.adb && virt.available && avd.exists;
  const missing = [];
  if (!comp.emulator) missing.push("Android Emulator");
  if (!comp.systemImage) missing.push(`系统镜像 (${SYSTEM_IMAGE_PKG})`);
  if (!comp.adb) missing.push("platform-tools (adb)");
  if (!virt.available) missing.push("CPU 虚拟化加速");
  if (!avd.exists) missing.push(`AVD (${AVD_NAME})`);
  return {
    sdkRoot: SDK,
    components: comp,
    virtualization: virt,
    avd,
    missing,
    ready,
    summary: ready
      ? "原生模式可用"
      : `原生模式尚不可用，缺：${missing.join("、")}`,
  };
}

// ────────────────────────── AVD 生命周期 ──────────────────────────
let emuProc = null;

// 序列号缓存：抓帧循环每秒多次调用 emulatorSerial，每次都要跑
// adb devices + 逐台 getprop（Windows 进程创建开销大）。缓存 3 秒。
let serialCache = { at: 0, mode: null, serial: null };

function emulatorSerial() {
  if (serialCache.mode === mode && Date.now() - serialCache.at < 3000) return serialCache.serial;
  const scan = () => {
    const out = run(PATHS.adb, ["devices"], { timeout: 15000 });
    const lines = out.split(/\r?\n/).filter(l => /emulator-\d+\s+device/.test(l));
    if (!lines.length) return null;
    // 手机/手表模拟器可能同时在线：按 AVD 模式选对应设备
    // 手表型号含 gwear / wear；手机型号含 gphone / sdk_gphone
    const wantWatch = mode === "watch";
    for (const l of lines) {
      const serial = l.split(/\s+/)[0];
      let model = "";
      try { model = run(PATHS.adb, ["-s", serial, "shell", "getprop", "ro.product.model"], { timeout: 8000 }).trim(); } catch {}
      const isWatch = /gwear|wear/i.test(model);
      if (isWatch === wantWatch) return serial;
    }
    // 没找到匹配型号时回退第一个（兼容旧 AVD 型号识别失败）
    return lines[0].split(/\s+/)[0];
  };
  const serial = PATHS ? scan() : null;
  serialCache = { at: Date.now(), mode, serial };
  return serial;
}

function isEmulatorRunning() {
  return !!emulatorSerial();
}

async function createAvd(forceMode) {
  if (!PATHS || !fs.existsSync(PATHS.avdmanager)) return { ok: false, out: "缺少 avdmanager" };
  // 按传入模式（或当前模式）选 AVD 名 / 系统镜像 / 设备形状（手表用圆形表盘设备）
  const isWatch = (forceMode || mode) === "watch";
  const name = isWatch ? WATCH_AVD_NAME : AVD_NAME;
  const pkg = isWatch ? WATCH_SYSTEM_IMAGE_PKG : SYSTEM_IMAGE_PKG;
  const device = isWatch ? "wearos_small_round" : "pixel_6";
  const r = await runAsync(PATHS.avdmanager, ["create", "avd", "-n", name, "-k", pkg, "-d", device, "--force"], 120000);
  const text = String(r.out || "") + String(r.err || "");
  // 经 cmd.exe 转发后失败会真实反映在输出里：镜像缺失时 avdmanager 会报 Error，
  // 这里没有 "Created" 字样即视为失败，不再假成功
  if (!/created avd|already exists/i.test(text)) {
    return { ok: false, out: (text.trim() || "avdmanager 无输出（可能缺少系统镜像）").slice(0, 300) };
  }
  // P5：新建 AVD 后立即关掉传感器硬件定义
  const slim = slimAvd();
  return { ok: true, out: text.trim(), slim };
}

/** 启动 emulator（无窗口模式，窗口由 Electron 承载） */
function startEmulator() {
  if (!PATHS || !fs.existsSync(PATHS.emulator)) return { ok: false, msg: "缺少 emulator" };
  if (isEmulatorRunning()) return { ok: true, msg: "emulator 已在运行", serial: emulatorSerial() };

  const args = [
    "-avd", resolveAvdName(),
    "-no-window",            // 不自己开窗口（我们用 HWND 模式时去掉）
    "-no-audio",
    "-no-boot-anim",
    "-no-snapshot",
    "-gpu", "swiftshader_indirect",
    "-accel", "auto",
  ];
  emuProc = spawn(PATHS.emulator, args, {
    detached: true, stdio: "ignore",
    env: Object.assign({}, process.env, {
      ANDROID_HOME: SDK, ANDROID_SDK_ROOT: SDK, JAVA_HOME: ANDROID_JAVA_HOME,
    }),
  });
  emuProc.unref();
  return { ok: true, msg: "emulator 启动中", pid: emuProc.pid };
}

/** 等待 Android 启动完成（异步，不阻塞主进程事件循环） */
async function waitBoot(timeoutMs = 180000) {
  const t0 = Date.now();
  let serial = null;
  // 等 adb 设备上线：startEmulator 只是 spawn 进程，设备要几秒后才连上。
  // 旧实现开头就检查、没有则直接失败 → 竞态导致「emulator 未连接」假失败。
  while (Date.now() - t0 < timeoutMs) {
    serialCache = { at: 0, mode, serial: null }; // 强制重新扫描
    serial = emulatorSerial();
    if (serial) break;
    await delay(2000);
  }
  if (!serial) return { ok: false, msg: "emulator 未连接（等待设备上线超时）" };
  while (Date.now() - t0 < timeoutMs) {
    const r = await runAsync(PATHS.adb, ["-s", serial, "shell", "getprop", "sys.boot_completed"], 10000);
    if (r.ok && r.out === "1") return { ok: true, serial };
    await delay(2000);
  }
  return { ok: false, msg: "等待启动超时" };
}

function delay(ms) { return new Promise(r => setTimeout(r, ms)); }

function stopEmulator() {
  if (!PATHS) return { ok: false };
  // 手机+手表可能同时在线：只杀当前模式的设备，不盲杀第一个
  const serial = emulatorSerial();
  if (serial) adb(["-s", serial, "emu", "kill"], { timeout: 15000 });
  else adb(["emu", "kill"], { timeout: 15000 });
  serialCache = { at: 0, mode, serial: null };
  if (emuProc) { try { emuProc.kill(); } catch {} emuProc = null; }
  return { ok: true };
}

/** 安装 APK 到 emulator 并启动 */
async function installAndLaunch(apkPath) {
  const serial = emulatorSerial();
  if (!serial) return { ok: false, msg: "emulator 未运行" };
  const inst = adb(["-s", serial, "install", "-r", "-t", apkPath], { timeout: 180000 });
  if (!inst.ok || !/Success/i.test(inst.out)) {
    return { ok: false, msg: "安装失败：" + (inst.out || "").slice(-200) };
  }
  // 取启动 Activity
  const pkg = await readPackageName(apkPath);
  if (!pkg) return { ok: true, msg: "安装成功（未能识别包名，未自动启动）", installed: true };
  const act = adb(["-s", serial, "shell", "monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1"], { timeout: 30000 });
  return {
    ok: true, installed: true, pkg,
    msg: act.ok ? `已安装并启动 ${pkg}` : `已安装 ${pkg}（启动指令失败）`,
  };
}

/** 从 APK 里读包名（复用手机盒子的解析器） */
async function readPackageName(apkPath) {
  try {
    const { inspectApk } = require("./apk");
    const info = await inspectApk(apkPath);
    return (info && info.package) || null;
  } catch {
    return null;
  }
}

/** 从 emulator 抓一帧屏幕（PNG 字节流） */
function captureScreen() {
  if (!PATHS) return null;
  const serial = emulatorSerial();
  if (!serial) return null;
  try {
    const buf = execFileSync(PATHS.adb, ["-s", serial, "exec-out", "screencap", "-p"], {
      timeout: 15000, maxBuffer: 32 * 1024 * 1024,
      env: Object.assign({}, process.env, { ANDROID_HOME: SDK, ANDROID_SDK_ROOT: SDK }),
    });
    // PNG 魔数校验，避免 adb 混入错误文本
    if (!buf || buf.length < 100 || buf[0] !== 0x89 || buf[1] !== 0x50) return null;
    return buf;
  } catch { return null; }
}

/** 设置模拟器屏幕分辨率（越低截图越快） */
function setScreenSize(w, h) {
  const serial = emulatorSerial();
  if (!serial) return { ok: false };
  const r = adb(["-s", serial, "shell", "wm", "size", `${w}x${h}`], { timeout: 15000 });
  return { ok: r.ok, out: r.out };
}

/** 读取已安装的包列表 */
function listPackages() {
  const serial = emulatorSerial();
  if (!serial) return [];
  const r = adb(["-s", serial, "shell", "pm", "list", "packages"], { timeout: 20000 });
  if (!r.ok) return [];
  return r.out.split("\n").map(s => s.replace(/^package:/, "").trim()).filter(Boolean);
}

/** 读取当前通知栏里的通知（按 key 去重，过滤系统内部条目） */
function readNotifications() {
  const serial = emulatorSerial();
  if (!serial) return [];
  const r = adb(["-s", serial, "shell", "dumpsys", "notification", "--noredact"], { timeout: 20000 });
  if (!r.ok || !r.out) return [];
  const out = [];
  // 每个 NotificationRecord 一块；按 key 唯一标识
  const blocks = r.out.split(/(?=^\s*NotificationRecord[s]?\()/m);
  for (const block of blocks) {
    if (!/^\s*NotificationRecord/.test(block)) continue;
    // key 形如 "-1|android|2147483647|ranker_group|1000|..."，必须取完整串才唯一
    const keyM = /\bkey=(\S+)/.exec(block);
    const pkgM = /\bpkg=([\w.]+)/.exec(block);
    if (!keyM || !pkgM) continue;
    // 系统内部排名分组条目没有可读标题，过滤掉
    const titleM = /android\.title=String \((.*?)\)\s*$/m.exec(block);
    const textM = /android\.text=String \((.*?)\)\s*$/m.exec(block);
    const tickerM = /tickerText=([^\s]+)/.exec(block);
    const title = (titleM && titleM[1] !== "null" ? titleM[1] : "") ||
      (tickerM && tickerM[1] !== "null" ? tickerM[1] : "");
    if (!title) continue;
    out.push({
      key: keyM[1].replace(/\|+$/, ""),
      pkg: pkgM[1],
      title,
      text: textM && textM[1] !== "null" ? textM[1] : "",
    });
  }
  return out;
}

/** 设置模拟器屏幕分辨率与密度（设备预设对齐用） */
function applyDeviceProfile(w, h, density) {
  const serial = emulatorSerial();
  if (!serial) return { ok: false, msg: "emulator 未运行" };
  const size = adb(["-s", serial, "shell", "wm", "size", `${w}x${h}`], { timeout: 15000 });
  const dens = density
    ? adb(["-s", serial, "shell", "wm", "density", String(density)], { timeout: 15000 })
    : { ok: true };
  return { ok: size.ok && dens.ok, out: size.out, densityOut: dens.out };
}

/** 镜像瘦身：关闭陀螺仪/加速度计等传感器硬件定义（呼应「不做传感器」边界）。
 *  只改 config.ini 里的硬件定义，不动系统镜像本身；重启 emulator 后生效。
 *  返回实际改动项，便于界面展示。 */
function slimAvd() {
  const dir = path.join(os.homedir(), ".android", "avd", resolveAvdName() + ".avd");
  const cfg = path.join(dir, "config.ini");
  if (!fs.existsSync(cfg)) return { ok: false, msg: "找不到 AVD 配置文件", changed: [] };
  const SENSOR_OFF = [
    "gyroscope", "gyroscope_uncalibrated", "accelerometer", "accelerometer_uncalibrated",
    "magnetic_field", "magnetic_field_uncalibrated", "orientation", "rotation_vector",
    "pressure", "proximity", "humidity", "temperature", "light", "heading",
    "heart_rate", "wrist_tilt", "step_counter", "step_detector", "rgbclight",
  ];
  const lines = fs.readFileSync(cfg, "utf8").split(/\r?\n/);
  const changed = [];
  const seen = new Set();
  const out = lines.map(line => {
    const m = /^hw\.sensors\.([a-z_]+)\s*=\s*(yes|no)\s*$/i.exec(line);
    if (!m) return line;
    const key = m[1].toLowerCase();
    seen.add(key);
    if (SENSOR_OFF.includes(key) && m[2].toLowerCase() === "yes") {
      changed.push(key);
      return `hw.sensors.${key} = no`;
    }
    return line;
  });
  // 镜像里没列出但属于关闭清单的，补一行（兼容不同镜像版本）
  for (const key of SENSOR_OFF) if (!seen.has(key)) out.push(`hw.sensors.${key} = no`);
  if (changed.length || out.length !== lines.length) {
    fs.writeFileSync(cfg, out.join("\n"));
  }
  return { ok: true, changed, total: SENSOR_OFF.length };
}

/** 读取瘦身状态（界面显示「传感器已关闭 N 项」） */
function slimStatus() {
  const dir = path.join(os.homedir(), ".android", "avd", resolveAvdName() + ".avd");
  const cfg = path.join(dir, "config.ini");
  if (!fs.existsSync(cfg)) return { exists: false, off: 0, on: 0 };
  const text = fs.readFileSync(cfg, "utf8");
  const all = [...text.matchAll(/^hw\.sensors\.([a-z_]+)\s*=\s*(yes|no)\s*$/gim)];
  return {
    exists: true,
    off: all.filter(m => m[2].toLowerCase() === "no").length,
    on: all.filter(m => m[2].toLowerCase() === "yes").length,
  };
}

/** 把窗口内的手势/按键转成 adb input，让原生模式下的游戏可交互 */
function sendInput(kind, a, b, c, d) {
  const serial = emulatorSerial();
  if (!serial) return { ok: false, msg: "emulator 未运行" };
  let args;
  if (kind === "tap") {
    args = ["shell", "input", "tap", String(Math.round(a)), String(Math.round(b))];
  } else if (kind === "swipe") {
    // x1 y1 x2 y2 [duration(ms)]
    args = ["shell", "input", "swipe", String(Math.round(a)), String(Math.round(b)),
      String(Math.round(c)), String(Math.round(d)), "120"];
  } else if (kind === "key") {
    args = ["shell", "input", "keyevent", String(a)];
  } else if (kind === "text") {
    args = ["shell", "input", "text", String(a)];
  } else {
    return { ok: false, msg: "未知输入类型" };
  }
  const r = adb(["-s", serial].concat(args), { timeout: 20000 });
  return { ok: r.ok, out: r.out };
}

/** 读取模拟器当前分辨率（坐标换算用） */
function screenSize() {
  const serial = emulatorSerial();
  if (!serial) return null;
  const r = adb(["-s", serial, "shell", "wm", "size"], { timeout: 15000 });
  if (!r.ok) return null;
  const m = /(\d+)x(\d+)/.exec(r.out);
  return m ? { w: Number(m[1]), h: Number(m[2]) } : null;
}

/** 读取 nativeFrame 像素尺寸（adb screencap 的原始分辨率） */
function frameSize() {
  const buf = captureScreen();
  if (!buf || buf.length < 24) return null;
  // PNG IHDR: 宽高在字节 16~23
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

module.exports = {
  SDK, PATHS, AVD_NAME, SYSTEM_IMAGE_PKG,
  WATCH_AVD_NAME, WATCH_SYSTEM_IMAGE_PKG, setMode, getMode,
  probe, detectVirtualization, detectComponents, detectAvd,
  startEmulator, stopEmulator, waitBoot, isEmulatorRunning, emulatorSerial,
  installAndLaunch, createAvd, adb, runAsync,
  captureScreen, setScreenSize, listPackages,
  readNotifications, applyDeviceProfile,
  slimAvd, slimStatus,
  sendInput, screenSize, frameSize,
};
