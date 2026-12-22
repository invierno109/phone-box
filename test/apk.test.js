"use strict";
// APK 解析器单元测试：node test/apk.test.js
const path = require("path");
const fs = require("fs");
const { inspectApk, openApk } = require("../src/apk");

const APK = process.argv[2] || process.env.RB_TEST_APK || "";
const EXPECTED_PKG = process.env.RB_TEST_PKG || "";
let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("PASS " + name); }
  else { fail++; console.log("FAIL " + name + (extra ? "  [" + extra + "]" : "")); }
}

(async () => {
  if (!APK || !fs.existsSync(APK)) {
    console.log("跳过：未指定被测 APK（用法：node test/apk.test.js <apk路径>，或设 RB_TEST_APK）");
    process.exit(0);
  }
  check("APK 文件存在", fs.existsSync(APK), APK);
  const info = await inspectApk(APK);
  check("解析出包名", typeof info.package === "string" && info.package.length > 0 &&
    (EXPECTED_PKG ? info.package === EXPECTED_PKG : true), info.package);
  check("解析出版本号", !!info.versionCode && !!info.versionName, `code=${info.versionCode} name=${info.versionName}`);
  check("识别 Web 资源目录", typeof info.webRoot === "string" && info.webRoot.length > 0 && !info.webRoot.endsWith("/"), info.webRoot);
  check("入口为相对路径 index.html", info.entryHtml === "index.html", info.entryHtml);
  check("应用名可读", info.label === null || typeof info.label === "string", String(info.label));
  check("条目数 > 50", info.entries > 50, String(info.entries));
  check("权限清单可读（数组）", Array.isArray(info.permissions), JSON.stringify(info.permissions));

  // zip 可读性抽查（资源名不绑定具体应用）
  const zip = await openApk(APK);
  check("zip 条目可枚举", Array.isArray(zip.names) && zip.names.length > 10, String(zip.names.length));
  const manifest = zip.names.find(n => /AndroidManifest\.xml$/i.test(n));
  check("含 AndroidManifest", !!manifest, String(manifest));
  zip.close();

  console.log(`\n==== ${pass}/${pass + fail} PASS, ${fail} FAIL ====`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("测试异常:", e); process.exit(2); });
