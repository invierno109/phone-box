"use strict";
// iOS 运行时适配层（解耦）：本盒子不包含 iOS 固件，也不分发任何 Apple 文件。
// 只做三件事：探测外部运行时是否就绪、提供安装指引、调用其命令行接口。
// 固件（约 13.5 GB）由用户自行制作/提供，通过「链接一键安装」或选择本地目录接入。
const fs = require("fs");
const path = require("path");
const os = require("os");

// 官方发布页（仅作为安装入口链接，不内嵌任何二进制）
const INSTALL_URL = "https://github.com/atomsprout/vphone-windows/releases/latest";
const DOCS_URL = "https://github.com/atomsprout/vphone-windows#readme";

/** 候选运行时根目录（按优先级）。可用 RUNTIME_IOS_DIR 环境变量覆盖。 */
function runtimeCandidates(env) {
  const e = env || process.env;
  const list = [];
  if (e.RUNTIME_IOS_DIR) list.push(e.RUNTIME_IOS_DIR);
  const local = e.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  list.push(path.join(local, "Programs", "phone-runtime"));       // 占位：实际安装名见下
  list.push(path.join(local, "Programs", "vphone-windows"));      // 官方默认安装位置
  return [...new Set(list)];
}

/** 候选固件目录（phone folder：须含 Disk.img 等文件） */
function phoneCandidates(env, runtimeDir) {
  const e = env || process.env;
  const list = [];
  if (e.RUNTIME_IOS_PHONE) list.push(e.RUNTIME_IOS_PHONE);
  const local = e.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  list.push(path.join(local, "phone-data", "phone"));
  list.push(path.join(local, "vphone-windows", "phone"));
  if (runtimeDir) list.push(path.join(runtimeDir, "phone"));
  return [...new Set(list)];
}

/** 判断一个目录是否为有效固件目录（必须是含 Disk.img 的 phone folder） */
function isPhoneFolder(dir) {
  if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return false;
  return fs.existsSync(path.join(dir, "Disk.img"));
}

/** 探测运行时是否完整可用 */
function probeRuntime(env) {
  const e = env || process.env;
  const candidates = runtimeCandidates(e);
  let root = null, launcher = null, ctl = null;
  for (const dir of candidates) {
    if (!fs.existsSync(dir)) continue;
    const l = ["vphone.cmd", "vphone.ps1"].map(n => path.join(dir, n)).find(fs.existsSync);
    if (!l) continue;
    root = dir; launcher = l;
    ctl = path.join(dir, "app", "vphone-ctl.ps1");
    if (!fs.existsSync(ctl)) ctl = null;
    break;
  }
  const phoneDirs = phoneCandidates(e, root);
  const phone = phoneDirs.find(isPhoneFolder) || null;
  return {
    found: !!root,
    root,
    launcher,
    controller: ctl,
    phone,
    phoneReady: !!phone,
    missing: [
      !root && "运行时未安装",
      root && !ctl && "控制脚本缺失",
      root && !phone && "固件目录未就绪（需自行制作，约 13.5 GB）",
    ].filter(Boolean),
    installUrl: INSTALL_URL,
    docsUrl: DOCS_URL,
  };
}

/** 生成调用控制脚本的命令行（不执行，便于测试与审计） */
function ctlCommand(root, args) {
  const ctl = path.join(root, "app", "vphone-ctl.ps1");
  return {
    file: "powershell.exe",
    args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ctl].concat(args || []),
  };
}

/** 按启动器实际类型构造命令：.cmd/.bat 交给调用方经 cmd.exe /c 转发，
 *  .ps1 走 powershell（审查 P1-10：此前写死 vphone.cmd，探测到 .ps1 时必失败；
 *  且 Node ≥22 直接 spawn .cmd 会 EINVAL）。launcher 缺省时回退探测。 */
function launcherCommand(root, launcher) {
  let l = launcher;
  if (!l) l = ["vphone.cmd", "vphone.ps1"].map(n => path.join(root, n)).find(fs.existsSync);
  if (!l) l = path.join(root, "vphone.cmd"); // 保持旧行为兜底，调用方负责报错
  if (/\.ps1$/i.test(l)) {
    return { file: "powershell.exe", args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", l] };
  }
  return { file: l, args: [] };
}

/** 生成启动虚拟机的命令行 */
function launchCommand(root, phoneDir, launcher) {
  const c = launcherCommand(root, launcher);
  c.args = c.args.concat(["-VM", phoneDir]);
  return c;
}

/** 停止命令 */
function stopCommand(root, launcher) {
  const c = launcherCommand(root, launcher);
  c.args = c.args.concat(["-Stop"]);
  return c;
}

/** 截图命令：ctl -Screenshot <jpg> */
function screenshotCommand(root, outFile) {
  return ctlCommand(root, ["-Screenshot", outFile]);
}

/** 通用 RPC 命令：ctl -Rpc <method> -Params '<json>' */
function rpcCommand(root, method, params) {
  return ctlCommand(root, ["-Rpc", method, "-Params", JSON.stringify(params || {})]);
}

module.exports = {
  INSTALL_URL, DOCS_URL,
  runtimeCandidates, phoneCandidates, isPhoneFolder,
  probeRuntime, ctlCommand, launchCommand, stopCommand, screenshotCommand, rpcCommand,
};
