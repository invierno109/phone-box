"use strict";
// APK 解析：读取 zip 条目、解析二进制 AndroidManifest.xml（AXML）、提取图标与权限
const fs = require("fs");
const path = require("path");
const yauzl = require("yauzl");

/** 打开 apk（本质是 zip），返回条目列表与读取函数 */
function openApk(apkPath) {
  return new Promise((resolve, reject) => {
    yauzl.open(apkPath, { lazyEntries: true, autoClose: false }, (err, zip) => {
      if (err) return reject(err);
      const entries = [];
      zip.readEntry();
      zip.on("entry", (entry) => {
        entries.push(entry);
        zip.readEntry();
      });
      zip.on("end", () => {
        zip._entries = entries;
        resolve({
          entries,
          names: entries.map((e) => e.fileName),
          read: (name) => readEntry(zip, name),
          close: () => zip.close(),
        });
      });
      zip.on("error", reject);
    });
  });
}

function readEntry(zip, name) {
  return new Promise((resolve, reject) => {
    const entry = (zip._entries || []).find(e => e.fileName === name);
    if (!entry) return reject(new Error("条目不存在: " + name));
    zip.openReadStream(entry, (err, stream) => {
      if (err) return reject(err);
      const chunks = [];
      stream.on("data", (c) => chunks.push(c));
      stream.on("end", () => resolve(Buffer.concat(chunks)));
      stream.on("error", reject);
    });
  });
}

// ---------- 二进制 AXML 解析 ----------

function parseAxml(buf) {
  const out = { package: null, versionCode: null, versionName: null, label: null, permissions: [], activities: [] };
  if (buf.length < 8) return out;
  let off = 0;
  const u16 = () => { const v = buf.readUInt16LE(off); off += 2; return v; };
  const u32 = () => { const v = buf.readUInt32LE(off); off += 4; return v; };

  // 文件头
  const fileType = buf.readUInt16LE(0);
  if (fileType !== 0x0003) return out; // RES_XML_TYPE
  off = 8;

  let stringPool = null;
  while (off + 8 <= buf.length) {
    const start = off;
    const type = buf.readUInt16LE(off);
    const headerSize = buf.readUInt16LE(off + 2);
    const size = buf.readUInt32LE(off + 4);
    if (size <= 0 || start + size > buf.length) break;

    if (type === 0x0001) { // RES_STRING_POOL_TYPE
      stringPool = parseStringPool(buf, start, size);
    } else if (type === 0x0102) { // RES_XML_START_ELEMENT_TYPE
      parseStartElement(buf, start, headerSize, stringPool, out);
    } else if (type === 0x0103) { // RES_XML_END_ELEMENT_TYPE
      // 无需处理
    }
    off = start + size;
  }
  return out;
}

function parseStringPool(buf, base, size) {
  const count = buf.readUInt32LE(base + 8);
  const flags = buf.readUInt32LE(base + 16);
  const stringsStart = buf.readUInt32LE(base + 20);
  const isUtf8 = (flags & 0x100) !== 0;
  const offsets = [];
  for (let i = 0; i < count; i++) offsets.push(buf.readUInt32LE(base + 28 + i * 4));
  const dataStart = base + stringsStart;
  const strings = [];
  for (const o of offsets) {
    const p = dataStart + o;
    try {
      if (isUtf8) {
        // UTF-8: 2 个长度字段（字符数、字节数）再是数据
        let p1 = p + 1;
        if (buf[p1] & 0x80) p1 += 2; else p1 += 1;
        let byteLen = buf[p1];
        if (byteLen & 0x80) {
          byteLen = ((byteLen & 0x7f) << 8) | buf[p1 + 1];
          p1 += 2;
        } else p1 += 1;
        strings.push(buf.slice(p1, p1 + byteLen).toString("utf8"));
      } else {
        // UTF-16: uint16 长度（UTF-16 代码单元数），随后数据，再跟 0x0000
        let len = buf.readUInt16LE(p);
        let dataOff;
        if (len & 0x8000) {
          len = ((len & 0x7fff) << 16) | buf.readUInt16LE(p + 2);
          dataOff = p + 4;
        } else {
          dataOff = p + 2;
        }
        strings.push(buf.slice(dataOff, dataOff + len * 2).toString("utf16le"));
      }
    } catch { strings.push(""); }
  }
  return strings;
}

function parseStartElement(buf, base, headerSize, pool, out) {
  // AXML start element：块头(8) + ns(4) + uri(4) + name(4) + attrStart(2) attrSize(2) attrCount(2) id/class/style(6)
  // 实测（AGP 8.13 产出）：name 索引在 base+20，三个计数字段在 base+24/+26/+28，属性区起点 = base+24+attrStart-8
  const nameIdx = buf.readInt32LE(base + 20);
  const attrStart = buf.readUInt16LE(base + 24);
  const attrSize = buf.readUInt16LE(base + 26);
  const attrCount = buf.readUInt16LE(base + 28);
  const name = pool && pool[nameIdx] ? pool[nameIdx] : "";
  const attrs = {};
  const attrBase = base + 24 + attrStart - 8;
  for (let i = 0; i < attrCount; i++) {
    const p = attrBase + i * attrSize;
    if (p + 20 > buf.length) break;
    const aNameIdx = buf.readInt32LE(p + 4);
    const rawIdx = buf.readInt32LE(p + 8);
    const dataType = buf[p + 15];
    const data = buf.readInt32LE(p + 16);
    const aName = pool && pool[aNameIdx] ? pool[aNameIdx] : "";
    let value;
    if (dataType === 0x03) value = pool && pool[data] ? pool[data] : "";
    else if (dataType === 0x10) value = data; // int
    else if (dataType === 0x12) value = (data !== 0); // boolean
    else value = rawIdx >= 0 && pool ? pool[rawIdx] : data;
    if (aName) attrs[aName] = value;
  }
  if (name === "manifest") {
    out.package = attrs.package || null;
    out.versionCode = attrs.versionCode != null ? attrs.versionCode : null;
    out.versionName = attrs.versionName != null ? attrs.versionName : null;
  } else if (name === "application") {
    out.label = attrs.label != null ? attrs.label : null;
  } else if (name === "uses-permission") {
    if (attrs.name) out.permissions.push(attrs.name);
  } else if (name === "activity") {
    if (attrs.name) out.activities.push(attrs.name);
  }
}

/** 提取 APK 信息：清单 + 图标 + web 资源根目录 */
async function inspectApk(apkPath) {
  const zip = await openApk(apkPath);
  const names = zip.names;
  const info = {
    path: apkPath,
    fileName: path.basename(apkPath),
    size: fs.statSync(apkPath).size,
    package: null, versionCode: null, versionName: null,
    permissions: [], activities: [],
    iconEntry: null,
    webRoot: null,
    entryHtml: null,
    entries: names.length,
    hasWebAssets: false,
  };
  try {
    if (names.includes("AndroidManifest.xml")) {
      const mf = await zip.read("AndroidManifest.xml");
      const parsed = parseAxml(mf);
      info.package = parsed.package;
      info.versionCode = parsed.versionCode;
      info.versionName = parsed.versionName;
      info.permissions = parsed.permissions;
      info.activities = parsed.activities;
    }
    // 图标：优先完整图标（ic_launcher），其次 round，再次前景图（前景图多为深色透明，不宜单独用）
    const iconPicks = names.filter(n => /^res\/mipmap.*\/(ic_launcher|ic_launcher_round|icon)\.(png|webp|jpg)$/i.test(n));
    const fg = names.filter(n => /^res\/drawable.*\/ic_launcher_foreground\.png$/i.test(n));
    const adaptive = names.find(n => /^res\/mipmap.*\/ic_launcher\.xml$/i.test(n));
    const full = iconPicks.find(n => /ic_launcher\.(png|webp|jpg)$/i.test(n) && !/round|foreground/i.test(n));
    const round = iconPicks.find(n => /ic_launcher_round\./i.test(n));
    info.iconEntry = full || round || iconPicks[0] || fg[0] || null;
    info.adaptiveIcon = !!adaptive;

    // Web 资源：Capacitor 用 assets/public，Cordova 用 assets/www
    if (names.some(n => n.startsWith("assets/public/"))) {
      info.webRoot = "assets/public/";
      info.hasWebAssets = true;
    } else if (names.some(n => n.startsWith("assets/www/"))) {
      info.webRoot = "assets/www/";
      info.hasWebAssets = true;
    }
    if (info.hasWebAssets) {
      const html = names.find(n => n === info.webRoot + "index.html");
      info.entryHtml = html || null;
    }
  } finally {
    zip.close();
  }
  return info;
}

module.exports = { openApk, inspectApk, parseAxml };
