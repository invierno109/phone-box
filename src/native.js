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

const AVD_NAME = "phonebox";
// 兼容旧品牌时期创建的 AVD：优先用新名，没有则回退旧名，避免用户重下环境
const AVD_LEGACY_NAMES = ["androidbox"];

// 手表 AVD（Wear OS 5 / API 34 / x86_64）；手机与手表两套 AVD 共存
const WATCH_AVD_NAME = "phonebox_watch";
const WATCH_SYSTEM_IMAGE_PKG = "system-images;android-34;android-wear;x86_64";
const SYSTEM_IMAGE_PKG = "system-images;android-34;google_apis;x86_64";
const ANDROID_JAVA_HOME = process.env.JAVA_HOME || "E:\\Java\\jdk-21";
let mode = "phone"; // "phone" | "watch"，由 setMode 切换

function setMode(next) { mode = next === "watch" ? "watch" : "phone"; }
function getMode() { return mode; }

// 各模式的系统镜像目录（删除/探测都以模式为准，不能写死手机路径）
function imageDir(m) {
  if (!SDK) return null;
  return m === "watch"
    ? path.join(SDK, "system-images", "android-34", "android-wear", "x86_64")
    : path.join(SDK, "system-images", "android-34", "google_apis", "x86_64");
}
function imagePkg(m) { return m === "watch" ? WATCH_SYSTEM_IMAGE_PKG : SYSTEM_IMAGE_PKG; }
function avdNames(m) { return m === "watch" ? [WATCH_AVD_NAME] : [AVD_NAME, ...AVD_LEGACY_NAMES]; }

const SDK = findSdkRoot();
const PATHS = SDK ? {
  root: SDK,
  emulator: path.join(SDK, "emulator", "emulator.exe"),
  adb: path.join(SDK, "platform-tools", "adb.exe"),
  avdmanager: path.join(SDK, "cmdline-tools", "latest", "bin", "avdmanager.bat"),
  sdkmanager: path.join(SDK, "cmdline-tools", "latest", "bin", "sdkmanager.bat"),
  get systemImage() { return imageDir("phone"); },
  get watchImage() { return imageDir("watch"); },
} : null;

function resolveAvdName(forMode) {
  const m = forMode || mode;
  const avdHome = path.join(os.homedir(), ".android", "avd");
  if (m === "watch") return WATCH_AVD_NAME;
  if (fs.existsSync(path.join(avdHome, AVD_NAME + ".avd"))) return AVD_NAME;
  for (const legacy of AVD_LEGACY_NAMES) {
    if (fs.existsSync(path.join(avdHome, legacy + ".avd"))) return legacy;
  }
  return AVD_NAME;
}

// ────────────────────────── 通用工具 ──────────────────────────
/** 同步执行，返回 { ok, out }（ok 反映真实退出码，不再把失败吞成空字符串成功） */
function runResult(cmd, args, opts = {}) {
  const [file, argv] = toCmd(cmd, args);
  try {
    const out = execFileSync(file, argv, {
      encoding: "utf8", timeout: opts.timeout || 60000,
      input: opts.input !== undefined ? opts.input : "no\n",
      env: sdkEnv(),
      stdio: opts.stdio || "pipe",
    });
    return { ok: true, out: String(out || "") };
  } catch (e) {
    return {
      ok: false,
      out: String((e.stdout || "") + (e.stderr || "") || e.message),
      code: typeof e.status === "number" ? e.status : -1,
    };
  }
}
/** 同步执行，只要文本（探测类调用用，成败由调用方按内容判断） */
function run(cmd, args, opts = {}) {
  return runResult(cmd, args, opts).out;
}

// adb 输出里出现这些行意味着失败（即便退出码 0，如 "device offline" 提示）
const ADB_FAIL_RE = /(^|\n)\s*(error:|adb: error|.*device offline.*)/im;

/** 异步调用（不阻塞主进程事件循环），批处理自动经 cmd.exe */
function runAsync(cmd, args, timeoutMs = 60000, input = "no\n") {
  return new Promise((resolve) => {
    const [file, argv] = toCmd(cmd, args);
    try {
      const p = execFile(file, argv, { timeout: timeoutMs, env: sdkEnv(), windowsHide: true },
        (err, stdout, stderr) => {
          const out = String(stdout || "").trim();
          const errt = String((stderr || "") + (err && err.message ? err.message : "")).trim();
          resolve({ ok: !err, out, err: errt, code: err && typeof err.code === "number" ? err.code : (err ? -1 : 0) });
        });
      if (p.stdin && input !== null) { try { p.stdin.end(input); } catch {} }
    } catch (e) { resolve({ ok: false, out: "", err: e.message, code: -1 }); }
  });
}

/** 异步 adb：与同步 adb 同样的成败判定，但不阻塞主进程。timeout 可传数字或 { timeout } */
async function adb(args, opts = {}) {
  if (!PATHS) return { ok: false, out: "未找到 Android SDK" };
  const timeoutMs = typeof opts === "number" ? opts : (opts.timeout || 60000);
  const r = await runAsync(PATHS.adb, args, timeoutMs, null);
  const out = String(r.out || r.err || "").trim();
  const fail = !r.ok || (ADB_FAIL_RE.test(out) && !/^OK\b/m.test(out));
  return { ok: !fail, out, code: r.code };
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
  return {
    emulator: fs.existsSync(PATHS.emulator),
    systemImage: fs.existsSync(imageDir("phone")),
    adb: fs.existsSync(PATHS.adb),
    watchImage: fs.existsSync(imageDir("watch")),
  };
}

function detectAvd() {
  // 优先看目录（avdmanager 会等待输入，不可靠）
  const avdHome = path.join(os.homedir(), ".android", "avd");
  const own = avdNames(mode);
  const name = resolveAvdName();
  const dir = path.join(avdHome, name + ".avd");
  if (fs.existsSync(dir)) return { exists: true, name, isWatchAvd: name === WATCH_AVD_NAME, path: dir };
  if (!PATHS || !fs.existsSync(PATHS.avdmanager)) return { exists: false };
  // 目录法没命中时查 avdmanager 列表：必须精确匹配自己的 AVD 名，
  // 不能因为列表里有任意（如 Android Studio 建的）AVD 就误判「已创建」
  const out = run(PATHS.avdmanager, ["list", "avd"], { timeout: 30000 });
  const listed = [...String(out).matchAll(/Name:\s*([^\r\n]+)/g)].map(m => m[1].trim());
  const hit = own.find(n => listed.includes(n));
  return { exists: !!hit, name: hit || null, isWatchAvd: hit === WATCH_AVD_NAME };
}

// 汇总检测结果（给界面用）。就绪判定跟随当前模式（手表看手表镜像）。
function probe() {
  const comp = detectComponents();
  const virt = detectVirtualization();
  const avd = detectAvd();
  const isWatch = mode === "watch";
  const imgOk = isWatch ? comp.watchImage : comp.systemImage;
  const ready = comp.emulator && imgOk && comp.adb && virt.available && avd.exists;
  const missing = [];
  if (!comp.emulator) missing.push("Android Emulator");
  if (!imgOk) missing.push(`系统镜像 (${imagePkg(mode)})`);
  if (!comp.adb) missing.push("platform-tools (adb)");
  if (!virt.available) missing.push("CPU 虚拟化加速");
  if (!avd.exists) missing.push(`AVD (${isWatch ? WATCH_AVD_NAME : AVD_NAME})`);
  return {
    sdkRoot: SDK,
    mode,
    components: comp,
    virtualization: virt,
    avd,
    imageDir: imageDir(mode),
    missing,
    ready,
    summary: ready
      ? "原生模式可用"
      : `原生模式尚不可用，缺：${missing.join("、")}`,
  };
}

// 列出依赖某个镜像目录的 AVD 名（删除确认时展示归属，防误删共享镜像）
function avdsUsingImage(imgDir) {
  const home = path.join(os.homedir(), ".android");
  const dirs = new Set([path.join(home, "avd"), process.env.ANDROID_AVD_HOME]);
  for (const h of [process.env.ANDROID_USER_HOME, process.env.ANDROID_EMULATOR_HOME]) {
    if (h) dirs.add(path.join(h, "avd"));
  }
  const configs = new Set(), users = new Set();
  const canon = p => path.resolve(p).toLowerCase();
  for (const dir of dirs) {
    if (!dir) continue;
    const explicit = dir === process.env.ANDROID_AVD_HOME;
    if (!explicit && !fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      const full = path.join(dir, file);
      if (/\.avd$/i.test(file)) configs.add(full);
      if (/\.ini$/i.test(file)) {
        const ini = fs.readFileSync(full, "utf8");
        const location = /^\s*path\s*=\s*(.+)$/mi.exec(ini);
        const rel = /^\s*path\.rel\s*=\s*(.+)$/mi.exec(ini);
        if (location) configs.add(location[1].trim());
        else if (rel) configs.add(path.resolve(dir, "..", rel[1].trim()));
        else throw Error("无法确定 AVD 路径：" + file);
      }
    }
  }
  for (const folder of configs) {
    const ini = fs.readFileSync(path.join(folder, "config.ini"), "utf8");
    const images = [...ini.matchAll(/^\s*image\.(?:path|sysdir\.\d+)\s*=\s*(.+)$/gmi)];
    if (!images.length) throw Error("无法确定镜像依赖：" + folder);
    for (const [, raw] of images) {
      const ref = raw.trim();
      if (!path.isAbsolute(ref) && !/^system-images[\\/]/i.test(ref)) throw Error("无法解析镜像路径：" + ref);
      if (canon(path.resolve(SDK, ref)) === canon(imgDir)) users.add(path.basename(folder, ".avd"));
    }
  }
  return [...users];
}

let emuProc = null;
let emuOwnSerial = null; // 本次由我们启动/确认归属的设备序列号

// 序列号缓存：抓帧循环每秒多次调用 emulatorSerial，每次都要跑
// adb devices + 逐台确认归属（Windows 进程创建开销大）。缓存 3 秒。
let serialCache = { at: 0, mode: null, serial: null };

/** 用 emulator 控制台命令确认某序列号的 AVD 名（比 ro.product.model 猜测可靠） */
function emuAvdName(serial) {
  const out = run(PATHS.adb, ["-s", serial, "emu", "avd", "name"], { timeout: 8000 });
  const m = /^\s*([A-Za-z0-9_.-]+)\s*(\r?\nOK)?\s*$/m.exec(String(out || ""));
  return m ? m[1] : null;
}

/** 找出「属于手机盒子自己 AVD」的设备；Android Studio 等外部模拟器一律不认领 */
function scanOwnSerial() {
  if (!PATHS) return null;
  const r = runResult(PATHS.adb, ["devices", "-l"], { timeout: 15000 });
  const lines = String(r.out || "").split(/\r?\n/).filter(l => /emulator-\d+\s+device/.test(l));
  if (!lines.length) return null;
  const own = avdNames(mode);
  // 优先认领本次启动记住的序列号
  if (emuOwnSerial && lines.some(l => l.startsWith(emuOwnSerial))) {
    const n = emuAvdName(emuOwnSerial);
    if (n && own.includes(n)) return emuOwnSerial;
  }
  for (const l of lines) {
    const serial = l.split(/\s+/)[0];
    const n = emuAvdName(serial);
    if (n && own.includes(n)) { emuOwnSerial = serial; return serial; }
  }
  return null;
}

function emulatorSerial() {
  if (serialCache.mode === mode && Date.now() - serialCache.at < 3000) return serialCache.serial;
  const serial = scanOwnSerial();
  serialCache = { at: Date.now(), mode, serial };
  return serial;
}

async function emulatorSerialAsync() {
  if (serialCache.mode === mode && Date.now() - serialCache.at < 3000) return serialCache.serial;
  const r = await runAsync(PATHS.adb, ["devices", "-l"], 15000, null);
  const lines = String(r.out || "").split(/\r?\n/).filter(l => /emulator-\d+\s+device/.test(l));
  let serial = null;
  if (lines.length) {
    const own = avdNames(mode);
    for (const l of lines) {
      const s = l.split(/\s+/)[0];
      const rr = await runAsync(PATHS.adb, ["-s", s, "emu", "avd", "name"], 8000, null);
      const m = /^\s*([A-Za-z0-9_.-]+)\s*(\r?\nOK)?\s*$/m.exec(String(rr.out || ""));
      if (m && own.includes(m[1])) { serial = s; break; }
    }
  }
  if (serial) emuOwnSerial = serial;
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
  const pkg = imagePkg(isWatch ? "watch" : "phone");
  const device = isWatch ? "wearos_small_round" : "pixel_6";
  const r = await runAsync(PATHS.avdmanager, ["create", "avd", "-n", name, "-k", pkg, "-d", device], 120000);
  const text = String(r.out || "") + "\n" + String(r.err || "");
  // 成功判定 = 退出码与产物双重确认：config.ini 真实存在才算数；
  const cfgExists = fs.existsSync(path.join(os.homedir(), ".android", "avd", name + ".avd", "config.ini"));
  if (r.ok && cfgExists) {
    // P5：新建 AVD 后立即关掉传感器硬件定义（对该 AVD 本身，不受当前模式影响）
    const slim = slimAvd(name);
    return { ok: true, out: text.trim().slice(0, 300), slim };
  }
  return { ok: false, out: (text.trim() || "avdmanager 无输出（可能缺少系统镜像）").slice(0, 300) };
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
  const started = emuProc;
  const clearProc = () => { if (emuProc === started) emuProc = null; };
  started.once("exit", clearProc);
  started.once("error", clearProc);
  emuProc.unref();
  return { ok: true, msg: "emulator 启动中", pid: emuProc.pid };
}

/** 等待 Android 启动完成（异步，不阻塞主进程事件循环；cancelled 由调用方注入取消判定） */
async function waitBoot(timeoutMs = 180000, isCancelled = null) {
  const t0 = Date.now();
  let serial = null;
  // 等 adb 设备上线：startEmulator 只是 spawn 进程，设备要几秒后才连上。
  while (Date.now() - t0 < timeoutMs) {
    if (isCancelled && isCancelled()) return { ok: false, cancelled: true, msg: "已取消" };
    serialCache = { at: 0, mode, serial: null }; // 强制重新扫描
    serial = await emulatorSerialAsync();
    if (serial) break;
    await delay(2000);
  }
  if (!serial) return { ok: false, msg: "emulator 未连接（等待设备上线超时，或检测到的模拟器不属于手机盒子）" };
  while (Date.now() - t0 < timeoutMs) {
    if (isCancelled && isCancelled()) return { ok: false, cancelled: true, msg: "已取消" };
    const r = await adb(["-s", serial, "shell", "getprop", "sys.boot_completed"], 10000);
    if (r.ok && r.out === "1") return { ok: true, serial };
    await delay(2000);
  }
  return { ok: false, msg: "等待启动超时" };
}

function delay(ms) { return new Promise(r => setTimeout(r, ms)); }

async function stopEmulator() {
  if (!PATHS) return { ok: false, msg: "未找到 Android SDK" };
  const proc = emuProc;
  serialCache.at = 0;
  const serial = await emulatorSerialAsync();
  serialCache.at = 0;
  emuOwnSerial = null;
  if (serial) {
    const stop = await adb(["-s", serial, "emu", "kill"], 15000);
    if (!stop.ok) return {ok:false, msg:stop.out || "停止命令失败"};
    for (let i = 0; i < 12; i++) {
      const list = await adb(["devices"], 3000);
      if (!list.ok) return {ok:false, msg:"无法确认设备已离线"};
      if (!list.out.split(/\s+/).includes(serial)) return {ok:true, killed:true};
      await delay(300);
    }
    return {ok:false, msg:"设备尚未离线"};
  }
  if (proc && proc === emuProc && proc.exitCode == null) {
    try {
      if (!proc.kill()) return {ok:false, msg:"未能取消启动进程"};
      for (let i = 0; i < 10 && emuProc === proc; i++) await delay(200);
      if (emuProc === proc) return {ok:false, msg:"启动进程尚未退出"};
      return {ok:true, killed:true};
    } catch (e) { return {ok:false, msg:e.message}; }
  }
  return {ok:false, msg:"未找到可确认归属的在线模拟器"};
}

/** 安装 APK 到 emulator 并启动（全异步，长超时不再冻结主进程） */
async function installAndLaunch(apkPath, valid = () => true) {
  const serial = await emulatorSerialAsync();
  if (!serial) return { ok: false, msg: "emulator 未运行（或检测到的设备不属于手机盒子）" };
  if (!valid()) return {ok:false,msg:"会话已切换，取消安装"};
  const inst = await adb(["-s", serial, "install", "-r", "-t", apkPath], 180000);
  if (!inst.ok || !/Success/i.test(inst.out)) {
    return { ok: false, msg: "安装失败：" + (inst.out || "").slice(-200) };
  }
  // 取启动 Activity
  const pkg = await readPackageName(apkPath);
  if (!pkg) return { ok: true, msg: "安装成功（未能识别包名，未自动启动）", installed: true };
  if (!valid()) return {ok:false,msg:"会话已切换，取消启动应用"};
  const act = await adb(["-s", serial, "shell", "monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1"], 30000);
  return {
    ok: true, installed: true, pkg,
    msg: act.ok ? `已安装并启动 ${pkg}` : `已安装 ${pkg}（启动指令失败：${(act.out || "").slice(-80)}）`,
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

/** 从 emulator 抓一帧屏幕（异步，返回 PNG Buffer 或 null） */
async function captureScreen() {
  if (!PATHS) return null;
  const serial = await emulatorSerialAsync();
  if (!serial) return null;
  try {
    const buf = await new Promise((resolve, reject) => {
      const [file, argv] = toCmd(PATHS.adb, ["-s", serial, "exec-out", "screencap", "-p"]);
      execFile(file, argv, {
        timeout: 15000, maxBuffer: 32 * 1024 * 1024, encoding: "buffer",
        env: Object.assign({}, process.env, { ANDROID_HOME: SDK, ANDROID_SDK_ROOT: SDK }),
        windowsHide: true,
      }, (err, stdout) => err ? reject(err) : resolve(stdout));
    });
    // PNG 魔数校验，避免 adb 混入错误文本
    if (!buf || buf.length < 100 || buf[0] !== 0x89 || buf[1] !== 0x50) return null;
    return buf;
  } catch { return null; }
}

/** 设置模拟器屏幕分辨率（越低截图越快） */
async function setScreenSize(w, h) {
  const serial = await emulatorSerialAsync();
  if (!serial) return { ok: false };
  const r = await adb(["-s", serial, "shell", "wm", "size", `${w}x${h}`], 15000);
  return { ok: r.ok, out: r.out };
}

/** 读取已安装的包列表 */
async function listPackages() {
  const serial = await emulatorSerialAsync();
  if (!serial) return [];
  const r = await adb(["-s", serial, "shell", "pm", "list", "packages"], 20000);
  if (!r.ok) return [];
  return r.out.split("\n").map(s => s.replace(/^package:/, "").trim()).filter(Boolean);
}

/** 读取当前通知栏里的通知（按 key 去重，过滤系统内部条目） */
async function readNotifications() {
  const serial = await emulatorSerialAsync();
  if (!serial) return [];
  const r = await adb(["-s", serial, "shell", "dumpsys", "notification", "--noredact"], 20000);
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
async function applyDeviceProfile(w, h, density) {
  const serial = await emulatorSerialAsync();
  if (!serial) return { ok: false, msg: "emulator 未运行" };
  const size = await adb(["-s", serial, "shell", "wm", "size", `${w}x${h}`], 15000);
  const dens = density
    ? await adb(["-s", serial, "shell", "wm", "density", String(density)], 15000)
    : { ok: true };
  return { ok: size.ok && dens.ok, out: size.out, densityOut: dens.out };
}

/** 镜像瘦身：关闭陀螺仪/加速度计等传感器硬件定义（呼应「不做传感器」边界）。
 *  只改 config.ini 里的硬件定义，不动系统镜像本身；重启 emulator 后生效。
 *  avdNameOverride：显式指定要瘦身哪个 AVD（创建手表时不受当前模式影响）。
 *  返回实际改动项，便于界面展示。 */
function slimAvd(avdNameOverride) {
  const dir = path.join(os.homedir(), ".android", "avd", (avdNameOverride || resolveAvdName()) + ".avd");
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
async function sendInput(kind, a, b, c, d) {
  const serial = await emulatorSerialAsync();
  if (!serial) return { ok: false, msg: "emulator 未运行" };
  let args;
  if (kind === "tap") {
    args = ["shell", "input", "tap", String(Math.round(a)), String(Math.round(b))];
  } else if (kind === "swipe") {
    // x1 y1 x2 y2 [duration(ms)]
    args = ["shell", "input", "swipe", String(Math.round(a)), String(Math.round(b)),
      String(Math.round(c)), String(Math.round(d)), "120"];
  } else if (kind === "longpress") {
    // 原地 swipe + 800ms ≈ 长按（adb input 无独立 longpress 子命令）
    args = ["shell", "input", "swipe", String(Math.round(a)), String(Math.round(b)),
      String(Math.round(a)), String(Math.round(b)), "800"];
  } else if (kind === "key") {
    args = ["shell", "input", "keyevent", String(a)];
  } else if (kind === "text") {
    args = ["shell", "input", "text", String(a)];
  } else {
    return { ok: false, msg: "未知输入类型" };
  }
  const r = await adb(["-s", serial].concat(args), { timeout: 20000 });
  return { ok: r.ok, out: r.out };
}

/** 读取模拟器当前分辨率（坐标换算用） */
async function screenSize() {
  const serial = await emulatorSerialAsync();
  if (!serial) return null;
  const r = await adb(["-s", serial, "shell", "wm", "size"], 15000);
  if (!r.ok) return null;
  const m = [...r.out.matchAll(/(\d+)x(\d+)/g)].pop();
  return m ? { w: Number(m[1]), h: Number(m[2]) } : null;
}

/** 读取 nativeFrame 像素尺寸（adb screencap 的原始分辨率） */
async function frameSize() {
  const buf = await captureScreen();
  if (!buf || buf.length < 24) return null;
  // PNG IHDR: 宽高在字节 16~23
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

module.exports = {
  hasPendingProcess: () => !!emuProc,
  SDK, PATHS, AVD_NAME, SYSTEM_IMAGE_PKG,
  WATCH_AVD_NAME, WATCH_SYSTEM_IMAGE_PKG, setMode, getMode,
  imageDir, imagePkg, avdNames, avdsUsingImage,
  probe, detectVirtualization, detectComponents, detectAvd,
  startEmulator, stopEmulator, waitBoot, isEmulatorRunning,
  emulatorSerial, emulatorSerialAsync,
  installAndLaunch, createAvd, adb, runAsync,
  captureScreen, setScreenSize, listPackages,
  readNotifications, applyDeviceProfile,
  slimAvd, slimStatus,
  sendInput, screenSize, frameSize,
  resolveAvdName,
};
