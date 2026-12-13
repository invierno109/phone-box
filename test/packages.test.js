"use strict";
// 包解析单测：node test/packages.test.js（无需 Electron / 无需真实 IPA/HAP）
const p = require("../src/packages");
let pass = 0, fail = 0;
function check(n, c, x) { if (c) { pass++; console.log("PASS " + n); } else { fail++; console.log("FAIL " + n + (x ? " [" + x + "]" : "")); } }

console.log("=== 包类型识别 ===");
check(".ipa → ipa", p.detectKind("App.ipa") === "ipa");
check(".hap → hap", p.detectKind("entry.hap") === "hap");
check(".hsp → hap", p.detectKind("lib.hsp") === "hap");
check(".apk → apk", p.detectKind("a.apk") === "apk");
check("未知 → unknown", p.detectKind("a.txt") === "unknown");

console.log("\n=== XML plist ===");
const xml = `<?xml version="1.0"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.example.game</string>
<key>CFBundleShortVersionString</key><string>2.3.1</string>
<key>CFBundleVersion</key><string>88</string>
<key>CFBundleDisplayName</key><string>示例游戏</string>
<key>MinimumOSVersion</key><string>15.0</string>
<key>UIRequiredDeviceCapabilities</key><array><string>arm64</string></array>
<key>NSCameraUsageDescription</key><string>需要相机</string>
<key>NSPhotoLibraryUsageDescription</key><string>需要相册</string>
</dict></plist>`;
const xp = p.parseXmlPlist(xml);
check("包名", xp.CFBundleIdentifier === "com.example.game", JSON.stringify(xp.CFBundleIdentifier));
check("版本名", xp.CFBundleShortVersionString === "2.3.1");
check("版本号", xp.CFBundleVersion === "88");
check("显示名（实体解码）", xp.CFBundleDisplayName === "示例游戏");
check("数组值", Array.isArray(xp.UIRequiredDeviceCapabilities) && xp.UIRequiredDeviceCapabilities[0] === "arm64");
check("UsageDescription 键", !!xp.NSCameraUsageDescription);

console.log("\n=== 二进制 plist（bplist00）===");
check("识别 bplist00 magic", p.parseBinaryPlist(Buffer.from("bplist00" + "0".repeat(32))) !== undefined);
check("非 bplist 返回 null", p.parseBinaryPlist(Buffer.from("<?xml version=1.0?>")) === null);
check("parsePlist 分派 XML", p.parsePlist(Buffer.from('<plist><dict><key>A</key><string>B</string></dict></plist>')).A === "B");

console.log("\n=== JSON5（HAP）===");
const j5 = `{
  // 应用配置
  "app": {
    bundleName: 'com.example.harmony',
    versionName: '1.0.0',
    versionCode: 10000,
    vendor: '示例厂商',
    minAPIVersion: 9,
    deviceTypes: ['phone', 'tablet'],
  },
  /* 模块 */
  "module": {
    reqPermissions: [{ name: 'ohos.permission.CAMERA' }, { name: 'ohos.permission.INTERNET' }],
    abilities: [{ name: 'MainAbility' }],
  }
}`;
const jp = p.parseJson5(j5);
check("bundleName", jp.app.bundleName === "com.example.harmony");
check("单引号字符串", jp.app.vendor === "示例厂商");
check("裸键", jp.app.versionCode === 10000);
check("尾逗号", Array.isArray(jp.app.deviceTypes) && jp.app.deviceTypes.length === 2);
check("权限数组", jp.module.reqPermissions.length === 2);

console.log("\n=== 内嵌 Web 资源探测（能否打开使用的关键）===");
check("IPA www 目录", JSON.stringify(p.detectIpaWeb([
  "Payload/G.app/Info.plist", "Payload/G.app/www/index.html", "Payload/G.app/www/js/a.js"]))
  === JSON.stringify({ root: "Payload/G.app/www", entry: "index.html" }));
check("HAP rawfile", JSON.stringify(p.detectHapWeb([
  "resources/rawfile/index.html", "resources/rawfile/js/a.js", "module.json5"]))
  === JSON.stringify({ root: "resources/rawfile", entry: "index.html" }));
check("HAP 自定义 uatfile 子目录", JSON.stringify(p.detectHapWeb([
  "entry/resources/rawfile/uatfile/index.html", "entry/resources/rawfile/uatfile/js/a.js"]))
  === JSON.stringify({ root: "entry/resources/rawfile/uatfile", entry: "index.html" }));
check("纯原生 IPA 无 Web 资源", p.detectIpaWeb(["Payload/A.app/Info.plist", "Payload/A.app/icon.png"]) === null);
check("HAP 入口唯一 html", !!(p.detectHapWeb(["resources/rawfile/main.html"]) || {}).entry);

console.log("\n=== 真实合成包端到端（IPA / HAP）===");
(async () => {
  for (const f of ["E:/rmf/_testipa.ipa", "E:/rmf/_testhap.hap"]) {
    if (!require("fs").existsSync(f)) continue;
    try {
      const i = await p.inspectPackage(f);
      check(`${require("path").basename(f)} 解析成功`, !!i.package && i.hasWebAssets === true,
        JSON.stringify({ pkg: i.package, web: i.webRoot }));
      check(`${require("path").basename(f)} 平台标注`, !!i.platform && !!i.kind, `${i.platform}/${i.kind}`);
    } catch (e) { check(`${require("path").basename(f)} 解析`, false, e.message); }
  }
  console.log(`\n==== ${pass}/${pass + fail} PASS, ${fail} FAIL ====`);
  process.exit(fail ? 1 : 0);
})();
