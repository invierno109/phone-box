"use strict";
// 构建 PhoneBox 产品目录（Windows 文件关联用）
// 产出结构（Electron 标准布局）：
//   PhoneBox/
//     手机盒子.exe              ← electron.exe 副本，注入品牌图标与版本信息
//     resources/…               ← Electron 运行时自带
//     resources/app/…           ← 应用代码（Electron 自动加载）
//     assets/icon.ico
// 用法: node tools/build_phonebox_dir.js [目标目录]
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const SRC = ROOT;   // 脚本位于项目根的 tools/ 下，项目根即源码根
const OUT = path.resolve(process.argv[2] || path.join(ROOT, "PhoneBox"));
const ELECTRON_DIST = path.join(SRC, "node_modules", "electron", "dist");
const EXE_NAME = "手机盒子.exe";
const APP_NAME = "手机盒子";
const VERSION = "1.0.0";

function log(s) { console.log(s); }
function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true }); } catch {} }
function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    // 跳过临时/缓存目录
    if (e.name.startsWith("_") && e.name !== "_locate_partial.py") continue;
    if (e.name === "node_modules" && dst.includes("node_modules")) continue;
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

// ── 目标目录护栏（审查 P0-03：此前接受任意 OUT 且在复制前直接递归清空） ──
const BUILD_MARK = "phonebox-build.json"; // 生成标识：证明该目录由本脚本产出
function assertSafeOut(out) {
  const root = path.parse(out).root;
  if (out === root) throw new Error(`拒绝以文件系统根为目标: ${out}`);
  if (path.normalize(out) === path.normalize(SRC)) throw new Error("拒绝以源码目录本身为目标");
  // 目标是源码目录的上级 → 清体会连带删掉源码
  if (path.normalize(SRC + path.sep).startsWith(path.normalize(out + path.sep))) {
    throw new Error(`拒绝以源码目录的上级为目标: ${out}`);
  }
  let st = null;
  try { st = fs.lstatSync(out); } catch {}
  if (st && st.isSymbolicLink()) throw new Error(`目标是符号链接，拒绝: ${out}`);
  if (st && !st.isDirectory()) throw new Error("输出路径已被文件占用");
  if (st && st.isDirectory()) {
    const entries = fs.readdirSync(out);
    // 非空目录必须带有本脚本的生成标识，否则可能是用户的数据目录
    if (entries.length && !entries.includes(BUILD_MARK)) {
      throw new Error(`目标目录非空且没有生成标识（${BUILD_MARK}），拒绝清空: ${out}`);
    }
  }
}

// 先确认构建原料齐全，再碰任何目录（缺 Electron 时不再先清理）
if (!fs.existsSync(ELECTRON_DIST)) {
  console.error(`[中止] 未找到 Electron 运行时: ${ELECTRON_DIST}\n       请先在 ${SRC} 执行 npm install`);
  process.exit(1);
}
assertSafeOut(OUT);

// 构建到全新暂存目录，成功后原子换入；失败保留上次成品
const STAGING = OUT + ".staging-" + Date.now();
log(`==> 构建到暂存目录 ${path.basename(STAGING)}`);
const OUT_OLD = OUT + ".old-" + Date.now();
let swapped = false;
try {
  buildInto(STAGING);
  // 换入：旧成品先挪开而不是删除，换入成功后才清理
  assertSafeOut(OUT); // 复核：构建期间外部可能动了目标
  if (fs.existsSync(OUT)) fs.renameSync(OUT, OUT_OLD);
  fs.renameSync(STAGING, OUT);
  swapped = true;
  log("正式启动路径 " + path.join(OUT, EXE_NAME));
  rmrf(OUT_OLD);
} catch (e) {
  rmrf(STAGING);
  // 极端情况（换入中途失败）：把旧成品挪回来
  if (!swapped && fs.existsSync(OUT_OLD) && !fs.existsSync(OUT)) {
    try { fs.renameSync(OUT_OLD, OUT); } catch {}
  }
  console.error("[失败] 构建中断，上次成品未受影响：", e && e.message || e);
  process.exit(1);
}

function buildInto(OUT) {
log("==> 复制 Electron 运行时");
copyDir(ELECTRON_DIST, OUT);

log("==> 复制应用代码到 resources/app");
const appDir = path.join(OUT, "resources", "app");
fs.mkdirSync(appDir, { recursive: true });
for (const item of ["src", "assets", "tools"]) {
  copyDir(path.join(SRC, item), path.join(appDir, item));
}
// 应用自身的依赖：递归拷贝所有传递依赖（yauzl 依赖 pend / buffer-crc32，
// 只拷直接依赖会导致运行时 "Cannot find module 'pend'"）
const appNodeModules = path.join(appDir, "node_modules");
fs.mkdirSync(appNodeModules, { recursive: true });

function copyPkgWithDeps(pkgName, destRoot, seen = new Set()) {
  if (seen.has(pkgName)) return;
  seen.add(pkgName);
  const from = path.join(SRC, "node_modules", pkgName);
  if (!fs.existsSync(from)) { throw new Error(`    [缺失] ${pkgName}`); return; }
  const to = path.join(destRoot, pkgName);
  if (!fs.existsSync(to)) copyDir(from, to);
  // 读取它自己的依赖并递归
  let pj;
  try { pj = JSON.parse(fs.readFileSync(path.join(from, "package.json"), "utf8")); } catch { return; }
  for (const dep of Object.keys(pj.dependencies || {})) {
    copyPkgWithDeps(dep, destRoot, seen);
  }
}

// electron 包本身也要能被 require 到（main.js 里 require("electron")），
// 但只需要它的 index.js/package.json —— 运行时本体已在 PhoneBox 根目录
const electronPkgSrc = path.join(SRC, "node_modules", "electron");
const electronPkgDst = path.join(appNodeModules, "electron");
fs.mkdirSync(electronPkgDst, { recursive: true });
for (const f of ["index.js", "package.json"]) {
  fs.copyFileSync(path.join(electronPkgSrc, f), path.join(electronPkgDst, f));
}
log("    dep: electron (运行时本体已复制到根目录)");

const prodDeps = Object.keys(require(path.join(SRC, "package.json")).dependencies || {});
for (const dep of prodDeps) {
  copyPkgWithDeps(dep, appNodeModules);
  log(`    dep: ${dep} (+ 传递依赖)`);
}
// package.json：改 main 指向 src/main.js，去掉开发期脚本
const pkg = require(path.join(SRC, "package.json"));
pkg.main = "src/main.js";
pkg.name = "phone-box";
pkg.productName = APP_NAME;
pkg.version = VERSION;
delete pkg.devDependencies;
fs.writeFileSync(path.join(appDir, "package.json"), JSON.stringify(pkg, null, 2));

log("==> 注入品牌图标与版本信息");
const iconPath = path.join(SRC, "assets", "icon.ico");
const targetExe = path.join(OUT, EXE_NAME);
fs.copyFileSync(path.join(ELECTRON_DIST, "electron.exe"), targetExe);
try {
  const rcedit = path.join(SRC, "node_modules", "rcedit", "bin", "rcedit-x64.exe");
  if (fs.existsSync(rcedit)) {
    execFileSync(rcedit, [
      targetExe,
      "--set-icon", iconPath,
      "--set-version-string", "ProductName", APP_NAME,
      "--set-version-string", "FileDescription", `${APP_NAME} PhoneBox · 在电脑上预览手机应用`,
      "--set-version-string", "CompanyName", "PhoneBox",
      "--set-version-string", "LegalCopyright", "MIT License",
      "--set-file-version", VERSION,
      "--set-product-version", VERSION,
    ], { stdio: "inherit" });
    log("    图标与版本信息已注入");
  } else {
    log("    [跳过] 未找到 rcedit，图标保持默认");
  }
} catch (e) {
  log(`    [警告] rcedit 执行失败: ${e.message}`);
}

log("==> 写入启动脚本");
fs.writeFileSync(path.join(OUT, "启动手机盒子.bat"),
  "@echo off\r\nchcp 65001 >nul\r\nset ELECTRON_RUN_AS_NODE=\r\n" +
  "cd /d \"%~dp0\"\r\n" +
  `start "" "%~dp0${EXE_NAME}" %*\r\n`);

fs.writeFileSync(path.join(OUT, "卸载文件关联.bat"),
  "@echo off\r\nchcp 65001 >nul\r\nset ELECTRON_RUN_AS_NODE=\r\n" +
  "reg delete \"HKCU\\Software\\Classes\\.apk\\OpenWithProgids\" /v PhoneBox.Apk /f >nul 2>&1\r\n" +
  "reg delete \"HKCU\\Software\\Classes\\.apk\" /v PhoneBox.Apk /f >nul 2>&1\r\n" +
  "reg delete \"HKCU\\Software\\Classes\\PhoneBox.Apk\" /f >nul 2>&1\r\n" +
  "echo 已移除 .apk 的「打开方式」关联\r\n" +
  "pause\r\n");

// 生成标识：声明此目录由本脚本产出（assertSafeOut 依据它允许重建覆盖）
fs.writeFileSync(path.join(OUT, BUILD_MARK), JSON.stringify({
  product: APP_NAME, version: VERSION, builtAt: new Date().toISOString(),
}, null, 2));

const size = (p) => {
  let total = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const fp = path.join(d, e.name);
      if (e.isDirectory()) walk(fp);
      else total += fs.statSync(fp).size;
    }
  };
  walk(p);
  return (total / 1048576).toFixed(0) + " MB";
};

log(`\n[完成] ${OUT}  (${size(OUT)})`);
log(`  启动: ${path.join(OUT, EXE_NAME)}`);
}
