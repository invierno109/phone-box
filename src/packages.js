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

function parseXmlPlist(text) {
  const out = {};
  // 按 <key> 切开，每段内是 key 名 + 紧跟的值；避免正则在嵌套结构里提前截断
  const parts = String(text || "").split(/<key>/).slice(1);
  for (const part of parts) {
    const close = part.indexOf("</key>");
    if (close < 0) continue;
    const key = decodeEntities(part.slice(0, close).trim());
    let raw = part.slice(close + 6).trim();
    // 截到下一个值结构结束：优先取第一个完整元素
    out[key] = parsePlistValue(raw);
  }
  return out;
}

function decodeEntities(s) {
  return String(s).replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

function parsePlistValue(raw) {
  if (!raw) return null;
  // 复合类型优先（否则数组内的第一个 <string> 会被当成顶层值）
  let m = /<array>([\s\S]*?)<\/array>/.exec(raw);
  if (m) {
    const vals = [...m[1].matchAll(/<(string|integer)>([\s\S]*?)<\/\1>/g)]
      .map(x => x[1] === "integer" ? Number(x[2].trim()) : decodeEntities(x[2].trim()));
    if (vals.length) return vals;
    if (/<true\s*\/>/.test(m[1])) return true;
  }
  m = /<dict>([\s\S]*?)<\/dict>/.exec(raw);
  if (m) return parseXmlPlist("<dict>" + m[1] + "</dict>");
  m = /<(string|integer|real|true|false|date)\>([\s\S]*?)<\/\1>/.exec(raw);
  if (m) {
    const t = m[1], v = decodeEntities(m[2].trim());
    if (t === "integer" || t === "real") return Number(v);
    if (t === "true") return true;
    if (t === "false") return false;
    return v;
  }
  if (/<true\s*\/>/.test(raw)) return true;
  if (/<false\s*\/>/.test(raw)) return false;
  return null;
}

/** 精简二进制 plist（bplist00）解析：支持字符串/整数/布尔/数组/字典 */
function parseBinaryPlist(buf) {
  if (!buf || buf.length < 40 || buf.toString("ascii", 0, 8) !== "bplist00") return null;
  // bplist00 头：magic(8) + 保留(6) + offsetSize(1) + refSize(1)
  //             + numObjects(8) + top(8) + offsetTableOffset(8) = 40 字节
  const offSize = buf[14] || 1, refSize = buf[15] || 1;
  const numObjects = Number(buf.readBigUInt64BE(16));
  const top = Number(buf.readBigUInt64BE(24)), tableOff = Number(buf.readBigUInt64BE(32));
  const offsetOf = (i) => {
    let v = 0;
    for (let k = 0; k < offSize; k++) v = v * 256 + buf[tableOff + i * offSize + k];
    return v;
  };
  const refAt = (pos) => {
    let v = 0;
    for (let k = 0; k < refSize; k++) v = v * 256 + buf[pos + k];
    return v;
  };
  const parseObj = (i) => {
    const p = offsetOf(i), marker = buf[p];
    const type = marker >> 4, info = marker & 0x0f;
    if (type === 0) { // 简单
      if (info === 0) return false;
      if (info === 1) return true;
      if (info === 8) return null;
      return info;
    }
    if (type === 1) { // 整数
      const len = 1 << info;
      let v = 0;
      for (let k = 0; k < len; k++) v = v * 256 + buf[p + 1 + k];
      return v;
    }
    if (type === 2) { // real
      const len = 1 << info;
      if (len === 4) return buf.readFloatBE(p + 1);
      if (len === 8) return buf.readDoubleBE(p + 1);
      return 0;
    }
    if (type === 3 && info === 3) return new Date(Date.UTC(2001, 0, 1) + buf.readDoubleBE(p + 1) * 1000).toISOString();
    if (type === 4) { // data —— 元数据解析用不到内容，返回占位对象
      const len = info < 15 ? info : (buf.readUInt32BE(p + 1) & 0x0fffffff);
      return { __data: true, length: len };
    }
    if (type === 5) { // ASCII string
      const len = info < 15 ? info : buf.readUInt32BE(p + 2);
      const start = p + 1 + (info < 15 ? 0 : 4);
      return buf.toString("ascii", start, start + len);
    }
    if (type === 6) { // UTF-16BE string —— Node 只有 utf16le，先交换字节序
      let len = info, start = p + 1;
      if (info === 15) { const n = buf.readUInt32BE(p + 1); len = n & 0x0fffffff; start = p + 1 + 4 + (n >>> 28) * 8; }
      const be = Buffer.allocUnsafe(len * 2);
      for (let k = 0; k < len; k++) {
        be[k * 2] = buf[start + k * 2 + 1];
        be[k * 2 + 1] = buf[start + k * 2];
      }
      return be.toString("utf16le");
    }
    if (type === 8 || type === 10) { // array / set
      let len = info, start = p + 1;
      if (info === 15) { const n = buf.readUInt32BE(p + 1); len = n & 0x0fffffff; start = p + 1 + 4 + (n >>> 28) * 8; }
      const out = [];
      for (let k = 0; k < len; k++) out.push(parseObj(refAt(start + k * refSize)));
      return out;
    }
    if (type === 13) { // dict
      let len = info, start = p + 1;
      if (info === 15) { const n = buf.readUInt32BE(p + 1); len = n & 0x0fffffff; start = p + 1 + 4 + (n >>> 28) * 8; }
      const keys = [], vals = [];
      for (let k = 0; k < len; k++) keys.push(refAt(start + k * refSize));
      for (let k = 0; k < len; k++) vals.push(refAt(start + (len + k) * refSize));
      const out = {};
      for (let k = 0; k < len; k++) out[String(parseObj(keys[k]))] = parseObj(vals[k]);
      return out;
    }
    return null;
  };
  return parseObj(top);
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
  const z = zip || await openApk(ipaPath);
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
  const z = zip || await openApk(hapPath);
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
  const root = app && app.app ? app.app : null;
  if (root) {
    info.package = root.bundleName || null;
    info.versionName = root.versionName || null;
    info.versionCode = root.versionCode || null;
    info.label = root.label || null;
    info.vendor = root.vendor || null;
    if (root.minAPIVersion) info.apiVersion = root.minAPIVersion;
    if (Array.isArray(root.deviceTypes)) info.deviceTypes = root.deviceTypes;
  }
  if (mod && mod.module) {
    const m = mod.module;
    if (!info.package && m.name) info.package = m.name;
    if (m.deviceTypes && !info.deviceTypes.length) info.deviceTypes = m.deviceTypes;
    if (!info.label && m.label) info.label = m.label;
  }
  // 权限：module.json5 的 module.reqPermissions / abilities / extensionAbilities
  const collect = (o) => {
    if (!o || typeof o !== "object") return;
    if (Array.isArray(o.reqPermissions)) o.reqPermissions.forEach(p => {
      const name = typeof p === "string" ? p : (p.name || "");
      if (name && !info.permissions.includes(name)) info.permissions.push(name);
    });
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
async function inspectPackage(p) {
  const kind = detectKind(p);
  if (kind === "ipa") return inspectIpa(p);
  if (kind === "hap") return inspectHap(p);
  if (kind === "apk") {
    const { inspectApk } = require("./apk");
    const info = await inspectApk(p);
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
