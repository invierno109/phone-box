"use strict";
// 默认测试入口：node test/run-all.js（npm test）
// 要求（审查 P2-32）：
//  - 不依赖外部 APK / 真实模拟器 / Electron，也能有真实断言并全绿；
//  - 可选套件（真实 APK、已启动模拟器）在环境缺失时显式 SKIP 并说明原因；
//  - 任一必跑套件失败 → 退出码非 0。
const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const NODE = process.execPath;
const suites = [];

function run(name, file, opts) {
  const args = [path.join(__dirname, file)].concat((opts && opts.args) || []);
  const r = spawnSync(NODE, args, { stdio: "inherit", cwd: path.join(__dirname, "..") });
  suites.push({ name, code: r.status === null ? 1 : r.status, note: (opts && opts.note) || "" });
}

// 被测 APK：命令行参数 > RB_TEST_APK > 仓库约定的本地样例（存在才用）
function findApk() {
  const cli = process.argv[2];
  if (cli && fs.existsSync(cli)) return cli;
  const env = process.env.RB_TEST_APK;
  if (env && fs.existsSync(env)) return env;
  for (const c of [
    path.join(__dirname, "..", "..", "CSCS-quiz.apk"),
    path.join(__dirname, "..", "..", "CSCS抽题练习-安装包.apk"),
  ]) {
    if (fs.existsSync(c)) return c;
  }
  return "";
}

console.log("################ 必跑套件 ################\n");
run("包解析（IPA/HAP/bplist/JSON5）", "packages.test.js");
run("坐标映射纯函数", "mapping.test.js");
run("iOS 运行时探测", "ios-runtime.test.js");
run("功能静态一致性", "features-static.test.js");
run("本地版回归", "regression.test.js");

console.log("\n################ 条件套件 ################\n");
const apk = findApk();
if (apk) {
  console.log(`被测 APK: ${apk}\n`);
  run("APK/AXML 解析（真实包）", "apk.test.js", { args: [apk] });
  if (process.env.PHONEBOX_DEVICE_TEST === "1") run("原生模式集成", "native.test.js", { args: [apk] });
  else suites.push({name: "原生模式集成", skipped: true, note: "默认不修改设备，专用测试机可设 PHONEBOX_DEVICE_TEST=1"});
} else {
  console.log("SKIP apk.test.js —— 未找到被测 APK（传参或设 RB_TEST_APK；合成 AXML 断言已并入 features-static）");
  suites.push({ name: "APK/AXML 解析", code: 0, skipped: true, note: "无外部 APK" });
  console.log("SKIP native.test.js —— 需要 Android SDK 环境（静态标记断言已并入 features-static）");
  suites.push({ name: "原生模式集成", code: 0, skipped: true, note: "需要 SDK" });
}

console.log("\n################ 汇总 ################");
let bad = 0;
for (const s of suites) {
  const mark = s.skipped ? "SKIP" : s.code === 0 ? "OK  " : "FAIL";
  console.log(`  [${mark}] ${s.name}${s.note ? " — " + s.note : ""}`);
  if (!s.skipped && s.code !== 0) bad++;
}
if (bad) {
  console.log(`\n==== ${bad} 个套件失败 ====`);
  process.exit(1);
}
console.log(`\n==== 全部通过（${suites.filter(s => !s.skipped).length} 套件执行，${suites.filter(s => s.skipped).length} 套件跳过）====`);
process.exit(0);
