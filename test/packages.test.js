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

// —— 测试端 bplist 序列化器：构造与 XML 版内容一致的二进制 plist，验证解析等价 ——
function makeBplist(rootValue) {
  const objs = [];
  function add(buf) { objs.push(buf); return objs.length - 1; }
  function intBuf(v) { // 独立整数对象
    if (v < 256) return Buffer.concat([Buffer.from([0x10]), Buffer.from([v])]);
    const b = Buffer.alloc(5); b[0] = 0x11; b.writeUInt16BE(v, 1); return b;
  }
  function strBuf(s) {
    const nb = Buffer.from(s, "ascii");
    if (nb.length < 15) return Buffer.concat([Buffer.from([0x50 | nb.length]), nb]);
    return Buffer.concat([Buffer.from([0x5f]), intBuf(nb.length), nb]);
  }
  function enc(v) {
    if (v === true) return add(Buffer.from([0x09]));
    if (v === false) return add(Buffer.from([0x08]));
    if (typeof v === "string") return add(strBuf(v));
    if (typeof v === "number") return add(intBuf(v));
    if (Array.isArray(v)) {
      const ids = v.map(enc);
      const body = Buffer.from(ids);
      if (ids.length < 15) return add(Buffer.concat([Buffer.from([0x80 | ids.length]), body]));
      return add(Buffer.concat([Buffer.from([0x8f]), intBuf(ids.length), body]));
    }
    if (v && typeof v === "object") {
      const keys = Object.keys(v);
      const kid = keys.map((k) => enc(k));
      const vid = keys.map((k) => enc(v[k]));
      const body = Buffer.from([...kid, ...vid]);
      if (keys.length < 15) return add(Buffer.concat([Buffer.from([0xd0 | keys.length]), body]));
      return add(Buffer.concat([Buffer.from([0xdf]), intBuf(keys.length), body]));
    }
    return add(Buffer.from([0x00]));
  }
  const top = enc(rootValue);
  const n = objs.length;
  const dataBuf = Buffer.concat(objs);
  const offSize = dataBuf.length < 256 ? 1 : 2;
  const offsets = [];
  let off = 8;
  for (const b of objs) { offsets.push(off); off += b.length; }
  const tableOff = off;
  const table = Buffer.alloc(n * offSize);
  offsets.forEach((o, i) => {
    if (offSize === 1) table[i] = o; else table.writeUInt16BE(o, i * 2);
  });
  const trailer = Buffer.alloc(32);
  trailer[6] = offSize; trailer[7] = 1; // refSize=1（对象数 <256）
  trailer.writeUInt32BE(n, 12); // numObjects（8 字节字段的高 4 字节为 0）
  trailer.writeUInt32BE(top, 20); // top
  trailer.writeUInt32BE(tableOff, 28); // offsetTableOffset
  return Buffer.concat([Buffer.from("bplist00", "ascii"), dataBuf, table, trailer]);
}

const bpRoot = {
  CFBundleIdentifier: "com.example.game",
  CFBundleVersion: 88,
  UIRequiredDeviceCapabilities: ["arm64"],
  Nested: { flag: true, off: false },
};
const parsedBp = p.parseBinaryPlist(makeBplist(bpRoot));
check("bplist 包名", parsedBp && parsedBp.CFBundleIdentifier === "com.example.game", JSON.stringify(parsedBp && parsedBp.CFBundleIdentifier));
check("bplist 整数", parsedBp && parsedBp.CFBundleVersion === 88);
check("bplist 数组", parsedBp && Array.isArray(parsedBp.UIRequiredDeviceCapabilities) && parsedBp.UIRequiredDeviceCapabilities[0] === "arm64");
check("bplist 嵌套字典", parsedBp && parsedBp.Nested && parsedBp.Nested.flag === true && parsedBp.Nested.off === false, JSON.stringify(parsedBp && parsedBp.Nested));
// 与 XML 版等价：同一内容两种编码，parsePlist 分派后结果一致
const xmlSame = '<?xml version="1.0"?><plist version="1.0"><dict>' +
  '<key>CFBundleIdentifier</key><string>com.example.game</string>' +
  '<key>CFBundleVersion</key><integer>88</integer>' +
  '<key>UIRequiredDeviceCapabilities</key><array><string>arm64</string></array>' +
  '<key>Nested</key><dict><key>flag</key><true/><key>off</key><false/></dict>' +
  '</dict></plist>';
check("二进制与 XML 解析等价",
  JSON.stringify(parsedBp) === JSON.stringify(p.parseXmlPlist(xmlSame)));
// 长字符串（≥15 字节，走 0x5f 扩展长度）路径
const longStr = "abcdefghijklmnopqrstuvwxyz";
const parsedLong = p.parseBinaryPlist(makeBplist({ K: longStr }));
check("bplist 扩展长度字符串", parsedLong && parsedLong.K === longStr, parsedLong && parsedLong.K);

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
const fs = require("fs"), os = require("os"), path = require("path");

// 构造最小 ZIP（store 模式），让测试自包含、不依赖外部样例文件
function makeZip(entries) {
  const parts = [], central = [];
  let off = 0;
  for (const [name, data] of entries) {
    const nb = Buffer.from(name), db = Buffer.from(data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt32LE(db.length, 18);
    h.writeUInt32LE(db.length, 22); h.writeUInt16LE(nb.length, 26);
    parts.push(h, nb, db);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6);
    c.writeUInt32LE(db.length, 20); c.writeUInt32LE(db.length, 24); c.writeUInt16LE(nb.length, 28);
    central.push({ buf: c, nb, off });
    off += h.length + nb.length + db.length;
  }
  let cdOff = 0; for (const x of parts) cdOff += x.length;
  const cds = [];
  for (const x of central) { x.buf.writeUInt32LE(x.off, 42); cds.push(x.buf, x.nb); }
  let cdSize = 0; for (const b of cds) cdSize += b.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10); end.writeUInt32LE(cdSize, 12); end.writeUInt32LE(cdOff, 16);
  return Buffer.concat([...parts, ...cds, end]);
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ab-pkg-test-"));
  const plist = '<?xml version="1.0"?><plist version="1.0"><dict>' +
    '<key>CFBundleIdentifier</key><string>com.test.game</string>' +
    '<key>CFBundleShortVersionString</key><string>1.2.0</string></dict></plist>';
  const samples = [
    ["_testipa.ipa", [
      ["Payload/G.app/Info.plist", plist],
      ["Payload/G.app/www/index.html", "<h1>IPA WEB OK</h1>"],
      ["Payload/G.app/www/app.js", "console.log(1)"],
    ]],
    ["_testhap.hap", [
      ["module.json5", '{ module: { name: "com.test.hap", reqPermissions: [{name: "ohos.permission.INTERNET"}] } }'],
      ["resources/rawfile/index.html", "<h1>HAP WEB OK</h1>"],
    ]],
  ];
  for (const [name, entries] of samples) {
    const f = path.join(tmp, name);
    fs.writeFileSync(f, makeZip(entries));
    try {
      const i = await p.inspectPackage(f);
      check(`${name} 解析成功`, !!i.package && i.hasWebAssets === true,
        JSON.stringify({ pkg: i.package, web: i.webRoot }));
      check(`${name} 平台标注`, !!i.platform && !!i.kind, `${i.platform}/${i.kind}`);
    } catch (e) { check(`${name} 解析`, false, e.message); }
    try { fs.unlinkSync(f); } catch {}
  }
  try { fs.rmdirSync(tmp); } catch {}
  console.log(`\n==== ${pass}/${pass + fail} PASS, ${fail} FAIL ====`);
  process.exit(fail ? 1 : 0);
})();
