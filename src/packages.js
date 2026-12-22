"use strict";
// 静态包信息解析：iOS IPA / 鸿蒙 HAP / Android APK 的统一入口
// 只读取包内元数据，不执行任何包内代码 —— 明确的能力边界。
const fs = require("fs");
const path = require("path");
const { openApk } = require("./apk");

/** 按扩展名识别包类型 */
function detectKind(p) {
  const ext = path.extname(String(p || "")).toLowerCase();
  if (ext === ".ipa") return "ipa";
  if (ext === ".hap" || ext === ".hsp" || ext === ".app") return "hap";
  if (ext === ".apk") return "apk";
  return "unknown";
}

// ── plist 解析（XML + 二进制 bplist00） ────────────────────

// XML plist 解析采用递归下降（审查 P2-19 等价测试暴露：旧的「按 <key> 平铺切分」
// 会把嵌套 <dict> 内的键提升到顶层、外层值截断，必须按标签配对读取）。
const skipWs = (s, i) => { while (i < s.length && /\s/.test(s[i])) i++; return i; };

function parseXmlPlist(text) {
  const s = String(text || "");
  const start = s.indexOf("<dict");
  if (start < 0) return {};
  return readDictRange(s, start).value;
}

/** 从 s[i]（'<dict' 起点）读一个字典，返回 { value, end }，end 在 '</dict>' 之后 */
function readDictRange(s, i) {
  const open = s.indexOf(">", i);
  if (open < 0) return { value: {}, end: s.length };
  const tag = s.slice(i, open + 1);
  if (/\/\s*>$/.test(tag)) return { value: {}, end: open + 1 }; // 空字典 <dict/>
  const out = {};
  let k = open + 1;
  while (true) {
    k = skipWs(s, k);
    if (s.startsWith("</dict>", k)) { k += 7; break; }
    if (k >= s.length) break;
    if (!s.startsWith("<key>", k)) {
      const nx = s.indexOf("<", k + 1);
      if (nx < 0) break;
      k = nx;
      continue;
    }
    const kEnd = s.indexOf("</key>", k);
    if (kEnd < 0) break;
    const key = decodeEntities(s.slice(k + 5, kEnd).trim());
    const r = readValueAt(s, kEnd + 6);
    out[key] = r.value;
    if (r.end <= kEnd + 6) break; // 防死循环
    k = r.end;
  }
  return { value: out, end: k };
}

/** 从 s[i] 读一个值元素，返回 { value, end } */
function readValueAt(s, i) {
  i = skipWs(s, i);
  if (!s.startsWith("<", i)) return { value: null, end: i };
  const open = s.indexOf(">", i);
  if (open < 0) return { value: null, end: s.length };
  const tag = /^<([A-Za-z0-9]+)/.exec(s.slice(i));
  if (!tag) return { value: null, end: open + 1 };
  const name = tag[1];
  if (/>$/.test(s.slice(i, open + 1)) && /\/\s*>$/.test(s.slice(i, open + 1))) {
    // 自闭合：<true/> <false/> <dict/> 等
    const val = name === "true" ? true : name === "false" ? false : name === "dict" ? {} : null;
    return { value: val, end: open + 1 };
  }
  if (name === "dict") return readDictRange(s, i);
  if (name === "array") {
    const arr = [];
    let k = open + 1;
    while (true) {
      k = skipWs(s, k);
      if (s.startsWith("</array>", k)) { k += 8; break; }
      if (k >= s.length) break;
      const r = readValueAt(s, k);
      if (r.end <= k) break; // 防死循环
      arr.push(r.value);
      k = r.end;
    }
    return { value: arr, end: k };
  }
  if (name === "data") {
    const c = s.indexOf("</data>", open + 1);
    return { value: { __data: true }, end: c < 0 ? s.length : c + 7 };
  }
  const c = s.indexOf("</" + name + ">", open + 1);
  if (c < 0) return { value: null, end: s.length };
  const raw = decodeEntities(s.slice(open + 1, c).trim());
  const value = (name === "integer" || name === "real") ? Number(raw) : raw;
  return { value, end: c + name.length + 3 };
}

function decodeEntities(s) {
  return String(s).replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

/** 精简二进制 plist（bplist00）解析：支持字符串/整数/布尔/数组/字典
 *  关键（审查 P2-19）：offsetSize/refSize/numObjects/top/offsetTableOffset
 *  在文件**尾部 32 字节 trailer** 中，不是文件头部固定偏移。 */
function parseBinaryPlist(buf) {
  if (!buf || buf.length < 40 || buf.toString("ascii", 0, 8) !== "bplist00") return null;
  const tr = buf.length - 32; // trailer: 6 保留 + offSize + refSize + num(8) + top(8) + tableOff(8)
  const offSize = buf[tr + 6] || 1, refSize = buf[tr + 7] || 1;
  const numObjects = Number(buf.readBigUInt64BE(tr + 8));
  const top = Number(buf.readBigUInt64BE(tr + 16));
  const tableOff = Number(buf.readBigUInt64BE(tr + 24));
  if (!(numObjects > 0) || tableOff <= 8 || tableOff + numObjects * offSize > buf.length) return null;
  const readBE = (pos, size) => {
    let v = 0;
    for (let k = 0; k < size; k++) v = v * 256 + buf[pos + k];
    return v;
  };
  const offsetOf = (i) => readBE(tableOff + i * offSize, offSize);
  // info == 0xf 时，真实长度跟在下一个「整数对象」里（标记 0x1X，数据宽 1<<X 字节）
  const readExtLen = (pos) => {
    if (pos >= buf.length || (buf[pos] >> 4) !== 1) return null;
    const sz = 1 << (buf[pos] & 0x0f);
    return { len: readBE(pos + 1, sz), next: pos + 1 + sz };
  };
  const parseObj = (i, depth) => {
    if (i < 0 || i >= numObjects || depth > 64) return null;
    const p = offsetOf(i), marker = buf[p];
    const type = marker >> 4, info = marker & 0x0f;
    if (type === 0) { // 简单值（bplist 规范：0x08=false, 0x09=true, 0x0F=null, 0x00=填充）
      if (info === 8) return false;
      if (info === 9) return true;
      if (info === 15) return null;
      return null; // 0x00 padding 或其它：无法作为独立对象
    }
    if (type === 1) { // 整数
      const len = 1 << info;
      if (len <= 8) return readBE(p + 1, len);
      return null;
    }
    if (type === 2) { // real
      const len = 1 << info;
      if (len === 4) return buf.readFloatBE(p + 1);
      if (len === 8) return buf.readDoubleBE(p + 1);
      return 0;
    }
    if (type === 3) { // date：info=3 → 8 字节 double（2001 纪元）
      if (info === 3) return new Date(Date.UTC(2001, 0, 1) + buf.readDoubleBE(p + 1) * 1000).toISOString();
      return null;
    }
    if (type === 4) { // data（元数据解析用不到内容，返回占位）
      let len = info, start = p + 1;
      if (info === 15) { const L = readExtLen(start); if (!L) return null; len = L.len; }
      return { __data: true, length: len };
    }
    if (type === 5) { // ASCII string
      let len = info, start = p + 1;
      if (info === 15) { const L = readExtLen(start); if (!L) return null; len = L.len; start = L.next; }
      return buf.toString("ascii", start, start + len);
    }
    if (type === 6) { // UTF-16BE string —— Node 只有 utf16le，先交换字节序
      let len = info, start = p + 1;
      if (info === 15) { const L = readExtLen(start); if (!L) return null; len = L.len; start = L.next; }
      const be = Buffer.allocUnsafe(len * 2);
      for (let k = 0; k < len; k++) {
        be[k * 2] = buf[start + k * 2 + 1];
        be[k * 2 + 1] = buf[start + k * 2];
      }
      return be.toString("utf16le");
    }
    if (type === 9) { // uid
      return { __uid: readBE(p + 1, info + 1) };
    }
    if (type === 8 || type === 10) { // array / set
      let len = info, start = p + 1;
      if (info === 15) { const L = readExtLen(start); if (!L) return null; len = L.len; start = L.next; }
      const out = [];
      for (let k = 0; k < len; k++) out.push(parseObj(readBE(start + k * refSize, refSize), depth + 1));
      return out;
    }
    if (type === 13) { // dict
      let len = info, start = p + 1;
      if (info === 15) { const L = readExtLen(start); if (!L) return null; len = L.len; start = L.next; }
      const keys = [], vals = [];
      for (let k = 0; k < len; k++) keys.push(readBE(start + k * refSize, refSize));
      for (let k = 0; k < len; k++) vals.push(readBE(start + (len + k) * refSize, refSize));
      const out = {};
      for (let k = 0; k < len; k++) out[String(parseObj(keys[k], depth + 1))] = parseObj(vals[k], depth + 1);
      return out;
    }
    return null;
  };
  return parseObj(top, 0);
}

function parsePlist(buf) {
  const head = buf.toString("ascii", 0, 8);
  if (head.startsWith("bplist00")) return parseBinaryPlist(buf);
  return parseXmlPlist(buf.toString("utf8").replace(/^\uFEFF/, ""));
}

// ── JSON5 宽松解析（HAP 的 app.json5 / module.json5） ──────
function parseJson5(text) {
  let s = String(text || "").replace(/^\uFEFF/, "");
  // 去掉 // 与 /* */ 注释（小心 URL：HAP 配置里一般没有）
  s = s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  // 去尾逗号
  s = s.replace(/,\s*([}\]])/g, "$1");
  // 单引号字符串 → 双引号
  s = s.replace(/'([^'\\]*(?:\\.[^'\\]*)*)'/g, (_, v) => JSON.stringify(v.replace(/\\'/g, "'")));
  // 裸键 → 加引号
  s = s.replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, '$1"$2":');
  return JSON.parse(s);
}

// ── Web 资源探测（决定能否像 APK 一样打开使用） ────────────
// 返回 { root, entry } —— root 是包内 zip 前缀，entry 是相对 root 的入口 HTML

/** 在一组候选前缀里找 index.html（或唯一 html） */
function findWebRoot(names, prefixes) {
  for (const prefix of prefixes) {
    const p = prefix ? prefix.replace(/\/$/, "") + "/" : "";
    // 精确 index.html（大小写不敏感）
    const idx = names.find(n => n.toLowerCase() === (p + "index.html").toLowerCase());
    if (idx) {
      const root = prefix ? prefix.replace(/\/$/, "") : "";
      return { root, entry: idx.slice(root ? root.length + 1 : 0) };
    }
    // 入口可能是其他 html（如 main.html / app.html）
    const htmls = names.filter(n => {
      const rest = p ? n.slice(p.length) : n;
      return n.toLowerCase().startsWith(p.toLowerCase()) && /\.html?$/i.test(rest) &&
        !rest.includes("/") && !/^(test|debug|example)/i.test(rest);
    });
    if (htmls.length === 1) {
      const root = prefix ? prefix.replace(/\/$/, "") : "";
      return { root, entry: htmls[0].slice(root ? root.length + 1 : 0) };
    }
  }
  return null;
}

/** IPA：Cordova/Capacitor/Ionic 的 www 目录；或 .app 根下的 html */
function detectIpaWeb(names) {
  const apps = [...new Set(names.filter(n => /^Payload\/[^/]+\.app\//i.test(n))
    .map(n => n.match(/^(Payload\/[^/]+\.app)/i)[1]))];
  const prefixes = [];
  for (const app of apps) {
    prefixes.push(app + "/www", app + "/public", app + "/assets/public", app);
  }
  return findWebRoot(names, prefixes);
}

/** HAP：resources/rawfile 是官方本地 Web 页面目录；也支持自定义资源目录 */
function detectHapWeb(names) {
  // 先按任意 html 所在目录反推前缀（支持 rawfile/uatfile 这类自定义子目录）
  const htmlDirs = [...new Set(names.filter(n => /\.html?$/i.test(n) && !n.includes("/AppIcon"))
    .map(n => n.includes("/") ? n.slice(0, n.lastIndexOf("/")) : ""))];
  const deep = htmlDirs.filter(d => /rawfile|uatfile|resources/i.test(d)).sort((a, b) => b.length - a.length);
  const byDeep = findWebRoot(names, deep);
  if (byDeep) return byDeep;
  const prefixes = [];
  // 官方 rawfile（含多 module：entry/src/main/resources/rawfile 在包内为 resources/rawfile）
  for (const n of names) {
    const m = /(^|\/)resources\/rawfile\/?/i.exec(n);
    if (m) {
      const prefix = n.slice(0, n.toLowerCase().indexOf(m[0].toLowerCase()) + m[0].length).replace(/\/$/, "");
      if (prefix && !prefixes.includes(prefix)) prefixes.push(prefix);
    }
  }
  prefixes.push("resources/rawfile", "resources/uatfile", "rawfile", "");
  // 去重保序
  return findWebRoot(names, [...new Set(prefixes)]);
}

// ── 图标选取 ───────────────────────────────────────────────
function pickIpaIcon(names) {
  const cands = names.filter(n => /\.(png|jpe?g|webp)$/i.test(n) &&
    /(?:AppIcon|Icon|icon)/i.test(n) && !/watch|notification/i.test(n));
  // 优先 1024 或最大的 one
  const sized = cands.map(n => {
    const m = /(\d{2,4})x(\d{2,4})/.exec(n);
    return { n, area: m ? Number(m[1]) * Number(m[2]) : 0 };
  }).sort((a, b) => b.area - a.area);
  return sized.length ? sized[0].n : null;
}

function pickHapIcon(names) {
  // 鸿蒙图标常在 resources/base/media/ 或 resources/rawfile/ 下
  const cands = names.filter(n => /\.(png|jpe?g|webp|svg)$/i.test(n) &&
    /(?:icon|Icon|app_icon|start_icon|foreground)/i.test(n));
  const exact = cands.find(n => /app_icon|ic_launcher|start_icon/i.test(n));
  return exact || cands[0] || null;
}

// ── IPA ────────────────────────────────────────────────────
async function inspectIpa(ipaPath, zip) {
  if (!zip) {
    const owned = await openApk(ipaPath);
    try { return await inspectIpa(ipaPath, owned); } finally { owned.close(); }
  }
  const z = zip;
  const names = z.names;
  const info = {
    path: ipaPath, fileName: path.basename(ipaPath), size: fs.statSync(ipaPath).size,
    kind: "ipa", platform: "iOS",
    package: null, versionCode: null, versionName: null,
    label: null, permissions: [], activities: [],
    iconEntry: null, webRoot: null, entryHtml: null,
    entries: names.length, hasWebAssets: false,
    minOS: null, devices: [], frameworks: [],
  };
  const plistName = names.find(n => /^Payload\/[^/]+\.app\/Info\.plist$/i.test(n));
  if (plistName) {
    let plist = null;
    try { plist = parsePlist(await z.read(plistName)); } catch {}
    if (plist && typeof plist === "object") {
      info.package = plist.CFBundleIdentifier || null;
      info.versionName = plist.CFBundleShortVersionString || null;
      info.versionCode = plist.CFBundleVersion || null;
      info.label = plist.CFBundleDisplayName || plist.CFBundleName || null;
      info.minOS = plist.MinimumOSVersion || null;
      info.devices = Array.isArray(plist.UIRequiredDeviceCapabilities)
        ? plist.UIRequiredDeviceCapabilities : (plist.UIRequiredDeviceCapabilities ? [plist.UIRequiredDeviceCapabilities] : []);
      info.activities = Object.keys(plist.URLTypes || plist.CFBundleURLTypes || {});
      info.frameworks = Object.keys(plist || {}).filter(k => /Framework|Services|Capabilities/i.test(k));
      const bg = plist.UIBackgroundModes;
      if (Array.isArray(bg)) info.permissions = bg.map(x => "后台模式: " + x);
      if (plist.NSAppTransportSecurity && plist.NSAppTransportSecurity.NSAllowsArbitraryLoads)
        info.permissions.push("允许任意网络加载 (ATS)");
      for (const k of Object.keys(plist)) if (/^NS.*UsageDescription$/.test(k))
        info.permissions.push(k.replace(/^NS|UsageDescription$/g, ""));
    }
  }
  info.iconEntry = pickIpaIcon(names);
  const web = detectIpaWeb(names);
  if (web) {
    info.webRoot = web.root;
    info.entryHtml = web.entry;
    info.hasWebAssets = true;
  }
  return info;
}

// ── HAP ────────────────────────────────────────────────────
async function inspectHap(hapPath, zip) {
  if (!zip) {
    const owned = await openApk(hapPath);
    try { return await inspectHap(hapPath, owned); } finally { owned.close(); }
  }
  const z = zip;
  const names = z.names;
  const info = {
    path: hapPath, fileName: path.basename(hapPath), size: fs.statSync(hapPath).size,
    kind: "hap", platform: "HarmonyOS",
    package: null, versionCode: null, versionName: null,
    label: null, permissions: [], activities: [], modules: [],
    iconEntry: null, webRoot: null, entryHtml: null,
    entries: names.length, hasWebAssets: false,
    deviceTypes: [], apiVersion: null,
  };
  const jsonNames = names.filter(n => /(^|\/)(app|module)\.json5?$/i.test(n));
  let app = null, mod = null;
  for (const n of jsonNames) {
    let obj = null;
    try {
      const buf = await z.read(n);
      const txt = buf.toString("utf8").replace(/^\uFEFF/, "");
      obj = /\.json5$/i.test(n) ? parseJson5(txt) : JSON.parse(txt);
    } catch {}
    if (!obj) continue;
    if (/(^|\/)app\.json5?$/i.test(n)) app = obj;
    else mod = obj;
  }
  // app 对象可能出现在 app.json5（官方）或 module.json 内嵌的 app 段（部分打包器）
  const appObj = (app && app.app) || (mod && mod.app) || null;
  if (appObj) {
    info.package = appObj.bundleName || null;
    info.versionName = appObj.versionName || null;
    info.versionCode = appObj.versionCode || null;
    info.label = appObj.label || null;
    info.vendor = appObj.vendor || null;
    if (appObj.minAPIVersion) info.apiVersion = appObj.minAPIVersion;
    if (Array.isArray(appObj.deviceTypes)) info.deviceTypes = appObj.deviceTypes;
  }
  if (mod && mod.module) {
    const m = mod.module;
    // 无 bundleName 时才退回模块名，且必须是包名格式（含点），
    // 否则不把 "entry" 这类模块名当包名展示（审查 P2-20）
    if (!info.package && m.name && m.name.includes(".")) info.package = m.name;
    if (m.deviceTypes && !info.deviceTypes.length) info.deviceTypes = m.deviceTypes;
    if (!info.label && m.label) info.label = m.label;
    if (!info.versionName && m.versionName) info.versionName = m.versionName;
  }
  // 权限：官方字段是 requestPermissions，旧文档/部分打包器写 reqPermissions，两者都收
  const collect = (o) => {
    if (!o || typeof o !== "object") return;
    for (const arr of [o.reqPermissions, o.requestPermissions]) {
      if (!Array.isArray(arr)) continue;
      arr.forEach(p => {
        const name = typeof p === "string" ? p : (p && (p.name || p.permission)) || "";
        if (name && !info.permissions.includes(name)) info.permissions.push(name);
      });
    }
    if (Array.isArray(o.abilities)) o.abilities.forEach(a => {
      const n = typeof a === "string" ? a : a.name;
      if (n && !info.activities.includes(n)) info.activities.push(n);
    });
    if (Array.isArray(o.extensionAbilities)) o.extensionAbilities.forEach(a => {
      const n = typeof a === "string" ? a : a.name;
      if (n) info.activities.push("扩展: " + n);
    });
  };
  if (mod) { collect(mod); collect(mod.module); }
  if (app) collect(app.app);
  info.iconEntry = pickHapIcon(names);
  const web = detectHapWeb(names);
  if (web) {
    info.webRoot = web.root;
    info.entryHtml = web.entry;
    info.hasWebAssets = true;
  }
  return info;
}

/** 统一入口：按扩展名分派；APK 走既有解析器 */
async function inspectPackage(p, zip) {
  const kind = detectKind(p);
  if (kind === "ipa") return inspectIpa(p, zip);
  if (kind === "hap") return inspectHap(p, zip);
  if (kind === "apk") {
    const { inspectApk } = require("./apk");
    const info = await inspectApk(p, zip);
    info.kind = "apk"; info.platform = "Android";
    return info;
  }
  throw new Error("不支持的包类型：" + path.extname(p));
}

module.exports = {
  detectKind, parsePlist, parseXmlPlist, parseBinaryPlist, parseJson5,
  detectIpaWeb, detectHapWeb, findWebRoot,
  inspectIpa, inspectHap, inspectPackage,
};
