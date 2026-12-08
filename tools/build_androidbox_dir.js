"use strict";
// 构建 AndroidBox 产品目录（Windows 文件关联用）
// 产出结构（Electron 标准布局）：
//   AndroidBox/
//     安卓盒子.exe              ← electron.exe 副本，注入品牌图标与版本信息
//     resources/…               ← Electron 运行时自带
//     resources/app/…           ← 应用代码（Electron 自动加载）
//     assets/icon.ico
// 用法: node tools/build_androidbox_dir.js [目标目录]
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const SRC = path.join(ROOT, "cscs-simulator");
const OUT = path.resolve(process.argv[2] || path.join(ROOT, "AndroidBox"));
const ELECTRON_DIST = path.join(SRC, "node_modules", "electron", "dist");
const EXE_NAME = "安卓盒子.exe";
const APP_NAME = "安卓盒子";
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

log("==> 准备目标目录");
rmrf(OUT);
fs.mkdirSync(OUT, { recursive: true });

log("==> 复制 Electron 运行时");
copyDir(ELECTRON_DIST, OUT);

log("==> 复制应用代码到 resources/app");
const appDir = path.join(OUT, "resources", "app");
fs.mkdirSync(appDir, { recursive: true });
for (const item of ["src", "assets"]) {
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
  if (!fs.existsSync(from)) { log(`    [缺失] ${pkgName}`); return; }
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
// 但只需要它的 index.js/package.json —— 运行时本体已在 AndroidBox 根目录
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
pkg.name = "androidbox";
pkg.productName = APP_NAME;
pkg.version = VERSION;
delete pkg.devDependencies;
fs.writeFileSync(path.join(appDir, "package.json"), JSON.stringify(pkg, null, 2));

log("==> 注入品牌图标与版本信息");
const iconPath = path.join(SRC, "assets", "icon.ico");
const targetExe = path.join(OUT, EXE_NAME);
fs.copyFileSync(path.join(ELECTRON_DIST, "electron.exe"), targetExe);
try {
  const rcedit = path.join(ROOT, "cscs-simulator", "node_modules", "rcedit", "bin", "rcedit-x64.exe");
  if (fs.existsSync(rcedit)) {
    execFileSync(rcedit, [
      targetExe,
      "--set-icon", iconPath,
      "--set-version-string", "ProductName", APP_NAME,
      "--set-version-string", "FileDescription", `${APP_NAME} AndroidBox · 在电脑上预览安卓应用`,
      "--set-version-string", "CompanyName", "AndroidBox",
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
fs.writeFileSync(path.join(OUT, "启动安卓盒子.bat"),
  "@echo off\r\n" +
  "cd /d \"%~dp0\"\r\n" +
  `start "" "${path.join(OUT, EXE_NAME)}" %*\r\n`);

fs.writeFileSync(path.join(OUT, "卸载文件关联.bat"),
  "@echo off\r\n" +
  "reg delete \"HKCU\\Software\\Classes\\.apk\" /v AndroidBox.Apk /f >nul 2>&1\r\n" +
  "reg delete \"HKCU\\Software\\Classes\\AndroidBox.Apk\" /f >nul 2>&1\r\n" +
  "echo 已移除 .apk 的「打开方式」关联\r\n" +
  "pause\r\n");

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
