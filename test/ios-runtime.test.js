"use strict";
// iOS 运行时探测单测：node test/ios-runtime.test.js（不依赖真实安装 / Electron）
const r = require("../src/ios-runtime");
const fs = require("fs"), os = require("os"), path = require("path");
let pass = 0, fail = 0;
function check(n, c, x) { if (c) { pass++; console.log("PASS " + n); } else { fail++; console.log("FAIL " + n + (x ? " [" + x + "]" : "")); } }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ios-rt-test-"));
const root = path.join(tmp, "runtime");
const phone = path.join(tmp, "phone");
fs.mkdirSync(path.join(root, "app"), { recursive: true });
fs.writeFileSync(path.join(root, "vphone.cmd"), "");
fs.writeFileSync(path.join(root, "app", "vphone-ctl.ps1"), "");
fs.mkdirSync(phone, { recursive: true });
fs.writeFileSync(path.join(phone, "Disk.img"), "x".repeat(16));
const env = { RUNTIME_IOS_DIR: root, RUNTIME_IOS_PHONE: phone, LOCALAPPDATA: path.join(tmp, "none") };

console.log("=== 运行时探测（解耦核心）===");
const p = r.probeRuntime(env);
check("探测到运行时", p.found === true && p.root === root, JSON.stringify(p.root));
check("探测到控制脚本", !!p.controller && fs.existsSync(p.controller));
check("探测到固件目录", p.phoneReady === true && p.phone === phone);
check("无缺失项", p.missing.length === 0, JSON.stringify(p.missing));
check("提供安装链接", /^https:\/\//.test(p.installUrl));

console.log("\n=== 缺件场景 ===");
const emptyEnv = { RUNTIME_IOS_DIR: path.join(tmp, "nope"), LOCALAPPDATA: path.join(tmp, "none2") };
const e = r.probeRuntime(emptyEnv);
check("未安装时 found=false", e.found === false);
check("未安装时给出指引", e.missing.some(x => /运行时未安装/.test(x)), JSON.stringify(e.missing));
const noPhoneEnv = { RUNTIME_IOS_DIR: root, RUNTIME_IOS_PHONE: path.join(tmp, "empty"), LOCALAPPDATA: path.join(tmp, "none3") };
fs.mkdirSync(path.join(tmp, "empty"), { recursive: true });
const np = r.probeRuntime(noPhoneEnv);
check("固件未就绪有提示", np.phoneReady === false && np.missing.some(x => /固件/.test(x)), JSON.stringify(np.missing));

console.log("\n=== 命令行生成（不执行）===");
check("启动命令 -VM", JSON.stringify(r.launchCommand(root, phone).args) === JSON.stringify(["-VM", phone]));
check("停止命令 -Stop", r.stopCommand(root).args[0] === "-Stop");
const sc = r.screenshotCommand(root, "C:/tmp/a.jpg");
check("截图命令用 powershell", sc.file === "powershell.exe" && sc.args.some(a => a === "-Screenshot"));
check("RPC 命令含方法名", (() => { const c = r.rpcCommand(root, "tap", { x: 1 }); return c.args.some(a => a === "-Rpc") && c.args.includes("tap"); })());

console.log("\n=== 固件判定 ===");
check("有 Disk.img 视为有效", r.isPhoneFolder(phone) === true);
check("无 Disk.img 视为无效", r.isPhoneFolder(path.join(tmp, "empty")) === false);
check("不存在路径视为无效", r.isPhoneFolder(path.join(tmp, "ghost")) === false);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n==== ${pass}/${pass + fail} PASS, ${fail} FAIL ====`);
process.exit(fail ? 1 : 0);
