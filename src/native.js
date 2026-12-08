"use strict";
/**
 * 原生模式（Native Mode）—— 让安卓盒子运行任意原生 APK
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
const { execFileSync, spawn, execSync } = require("child_process");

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

const AVD_NAME = "androidbox";
const SYSTEM_IMAGE_PKG = "system-images;android-34;google_apis;x86_64";
const ANDROID_JAVA_HOME = process.env.JAVA_HOME || "E:\\Java\\jdk-21";

// ────────────────────────── 通用工具 ──────────────────────────
function run(cmd, args, opts = {}) {
  try {
    return execFileSync(cmd, args, {
      encoding: "utf8", timeout: opts.timeout || 60000,
      input: opts.input !== undefined ? opts.input : "no\n",
      env: Object.assign({}, process.env, {
        ANDROID_HOME: SDK, ANDROID_SDK_ROOT: SDK, JAVA_HOME: ANDROID_JAVA_HOME,
      }),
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

// ────────────────────────── 环境检测 ──────────────────────────
function detectVirtualization() {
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
  return {
    available: usable,
    accel: usable ? "WHPX" : "无",
    detail: out.split("\n").map(s => s.trim()).filter(Boolean).slice(0, 4).join(" · "),
    hint: usable
      ? `硬件加速可用（${whpx ? "WHPX" : "HAXM"}）`
      : "CPU 虚拟化未启用或被占用。请在 BIOS 开启 Intel VT-x / AMD-V；Windows 11 还需启用「虚拟机平台」。",
  };
}

function detectComponents() {
  if (!PATHS) return { emulator: false, systemImage: false, adb: false };
  return {
    emulator: fs.existsSync(PATHS.emulator),
    systemImage: fs.existsSync(PATHS.systemImage),
    adb: fs.existsSync(PATHS.adb),
  };
}

function detectAvd() {
  // 优先看目录（avdmanager 会等待输入，不可靠）
  const avdHome = path.join(os.homedir(), ".android", "avd");
  const dir = path.join(avdHome, AVD_NAME + ".avd");
  if (fs.existsSync(dir)) return { exists: true, name: AVD_NAME, path: dir };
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

function emulatorSerial() {
  const out = run(PATHS.adb, ["devices"], { timeout: 15000 });
  const m = /emulator-\d+\s+device/.exec(out);
  return m ? m[0].split(/\s+/)[0] : null;
}

function isEmulatorRunning() {
  return !!emulatorSerial();
}

function createAvd() {
  if (!PATHS || !fs.existsSync(PATHS.avdmanager)) return { ok: false, msg: "缺少 avdmanager" };
  const out = run(PATHS.avdmanager, ["create", "avd", "-n", AVD_NAME, "-k", SYSTEM_IMAGE_PKG, "-d", "pixel_6", "--force"], { timeout: 120000 });
  return { ok: true, out: String(out).trim() };
}

/** 启动 emulator（无窗口模式，窗口由 Electron 承载） */
function startEmulator() {
  if (!PATHS || !fs.existsSync(PATHS.emulator)) return { ok: false, msg: "缺少 emulator" };
  if (isEmulatorRunning()) return { ok: true, msg: "emulator 已在运行", serial: emulatorSerial() };

  const args = [
    "-avd", AVD_NAME,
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

/** 等待 Android 启动完成 */
function waitBoot(timeoutMs = 180000) {
  const t0 = Date.now();
  const serial = emulatorSerial();
  if (!serial) return { ok: false, msg: "emulator 未连接" };
  while (Date.now() - t0 < timeoutMs) {
    const r = adb(["-s", serial, "shell", "getprop", "sys.boot_completed"], { timeout: 10000 });
    if (r.ok && r.out.trim() === "1") return { ok: true, serial };
    execSync("timeout /t 2 /nobreak >nul 2>&1", { shell: "cmd.exe" });
  }
  return { ok: false, msg: "等待启动超时" };
}

function stopEmulator() {
  if (!PATHS) return { ok: false };
  adb(["emu", "kill"], { timeout: 15000 });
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

/** 从 APK 里读包名（复用安卓盒子的解析器） */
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

module.exports = {
  SDK, PATHS, AVD_NAME, SYSTEM_IMAGE_PKG,
  probe, detectVirtualization, detectComponents, detectAvd,
  startEmulator, stopEmulator, waitBoot, isEmulatorRunning, emulatorSerial,
  installAndLaunch, createAvd, adb,
  captureScreen, setScreenSize, listPackages,
};
