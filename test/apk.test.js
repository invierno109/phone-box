"use strict";
// APK 解析器单元测试：node test/apk.test.js
const path = require("path");
const fs = require("fs");
const { inspectApk, openApk } = require("../src/apk");

const APK = process.argv[2] || path.join(__dirname, "..", "..", "CSCS抽题练习-安装包.apk");
let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("PASS " + name); }
  else { fail++; console.log("FAIL " + name + (extra ? "  [" + extra + "]" : "")); }
}

(async () => {
  check("APK 文件存在", fs.existsSync(APK), APK);
  const info = await inspectApk(APK);
  check("解析出包名 com.cscs.quiz", info.package === "com.cscs.quiz", info.package);
  check("解析出版本号", !!info.versionCode && info.versionName === "1.0", `code=${info.versionCode} name=${info.versionName}`);
  check("识别 Web 资源目录 assets/public/", info.webRoot === "assets/public/", info.webRoot);
  check("入口 index.html 存在", info.entryHtml === "assets/public/index.html", info.entryHtml);
  check("条目数 > 50", info.entries > 50, String(info.entries));
  check("权限清单可读（数组）", Array.isArray(info.permissions), JSON.stringify(info.permissions));

  // 直接从 zip 读内容校验
  const zip = await openApk(APK);
  check("zip 可读取 bank.json", zip.names.includes("assets/public/data/bank.json"));
  const buf = await zip.read("assets/public/data/bank.json");
  const bank = JSON.parse(buf.toString("utf8"));
  check("题库 1142 题", bank.questions.length === 1142, String(bank.questions.length));
  check("图片 13 张已打包", zip.names.filter(n => n.startsWith("assets/public/images/")).length === 13,
    String(zip.names.filter(n => n.startsWith("assets/public/images/")).length));
  zip.close();

  console.log(`\n==== ${pass}/${pass + fail} PASS, ${fail} FAIL ====`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("测试异常:", e); process.exit(2); });
