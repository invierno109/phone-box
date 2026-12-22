"use strict";
// APK 解析：读取 zip 条目、解析二进制 AndroidManifest.xml（AXML）、提取图标与权限
const fs = require("fs");
const path = require("path");
const yauzl = require("yauzl");

/** 打开 apk（本质是 zip），返回条目列表与读取函数。
 *  同一 yauzl 实例不支持并发开流，这里用 promise 链串行化所有读取；
 *  大文件（≥2MB）提供 readStream 走管道，避免整块驻留内存（审查 P2-31）。 */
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
        let chain = Promise.resolve();
        const serialized = (fn) => {
          const p = chain.then(fn, fn); // 前一个失败不阻断后续
          chain = p.then(() => {}, () => {});
          return p;
        };
        resolve({
          entries,
          names: entries.map((e) => e.fileName),
          sizeOf: (name) => {
            const e = entries.find(x => x.fileName === name);
            return e ? e.uncompressedSize : -1;
          },
          read: (name) => serialized(() => readEntry(zip, name)),
          // 流式读取：另开一个只读实例，避免与共享句柄的串行锁互相牵制
          readStream: (name) => streamEntry(apkPath, name),
          close: () => zip.close(),
        });
      });
      zip.on("error", reject);
    });
  });
}

function openStream(zip, name) {
  return new Promise((resolve, reject) => {
    const entry = (zip._entries || []).find(e => e.fileName === name);
    if (!entry) return reject(new Error("条目不存在: " + name));
    zip.openReadStream(entry, (err, stream) => {
      if (err) return reject(err);
      resolve(stream);
    });
  });
}

// 为单个条目另开一个 yauzl 实例做流式读取：调用方消费流后自动关闭句柄。
// 用于 HTTP 服务转发大资源（审查 P2-31：整块 Buffer 进内存 + 串行锁拖慢并发请求）。
function streamEntry(apkPath, name) {
  return new Promise((resolve, reject) => {
    yauzl.open(apkPath, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(err);
      let found = false;
      const fail = (e) => { try { zip.close(); } catch {} reject(e); };
      zip.on("error", fail);
      zip.on("end", () => { if (!found) fail(new Error("条目不存在: " + name)); });
      zip.on("entry", (entry) => {
        if (found) return;
        if (entry.fileName === name) {
          found = true;
          zip.openReadStream(entry, (e2, stream) => {
            if (e2) return fail(e2);
            let settled = false;
            const done = () => { if (!settled) { settled = true; try { zip.close(); } catch {} } };
            stream.on("end", done);
            stream.on("close", done);
            stream.on("error", () => { done(); });
            resolve(stream);
          });
        } else {
          zip.readEntry();
        }
      });
      zip.readEntry();
    });
  });
}

// readEntry 保留原实现，供内部小文件读取复用
function readEntry(zip, name) {
  return new Promise((resolve, reject) => {
    openStream(zip, name).then((stream) => {
      const chunks = [];
      stream.on("data", (c) => chunks.push(c));
      stream.on("end", () => resolve(Buffer.concat(chunks)));
      stream.on("error", reject);
    }, reject);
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
        // UTF-8: 两个变长长度字段（字符数、字节数），各自 1 或 2 字节（高位置 1 表双字节）
        // 审查 P2-21：此前只看了第二个字节的最高位，字符数为双字节时会错位
        let q = p;
        if (buf[q] & 0x80) q += 2; else q += 1; // nChars（跳过）
        let byteLen = buf[q];
        if (byteLen & 0x80) {
          byteLen = ((byteLen & 0x7f) << 8) | buf[q + 1];
          q += 2;
        } else q += 1;
        strings.push(buf.slice(q, q + byteLen).toString("utf8"));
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
      // 应用名回填（审查 P2-21：此前 parseAxml 解析出 label 但从未传回）。
      // label 可能是资源引用（如 "@layout/..." 或 "@0x7f..."），无意义时退回包名末段
      const lbl = parsed.label;
      info.label = (typeof lbl === "string" && lbl && !lbl.startsWith("@")) ? lbl : null;
    }
    // 图标：优先完整图标（ic_launcher），其次 round，再次前景图（前景图多为深色透明，不宜单独用）
    const iconPicks = names.filter(n => /^res\/mipmap.*\/(ic_launcher|ic_launcher_round|icon)\.(png|webp|jpg)$/i.test(n));
    const fg = names.filter(n => /^res\/drawable.*\/ic_launcher_foreground\.png$/i.test(n));
    const adaptive = names.find(n => /^res\/mipmap.*\/ic_launcher\.xml$/i.test(n));
    const full = iconPicks.find(n => /ic_launcher\.(png|webp|jpg)$/i.test(n) && !/round|foreground/i.test(n));
    const round = iconPicks.find(n => /ic_launcher_round\./i.test(n));
    info.iconEntry = full || round || iconPicks[0] || fg[0] || null;
    info.adaptiveIcon = !!adaptive;

    // Web 资源：Capacitor 用 assets/public，Cordova 用 assets/www。
    // 约定（审查 P1-13）：webRoot = 目录（无尾斜杠），entryHtml = 相对 webRoot 的入口文件名
    if (names.some(n => n.startsWith("assets/public/"))) {
      info.webRoot = "assets/public";
      info.hasWebAssets = true;
    } else if (names.some(n => n.startsWith("assets/www/"))) {
      info.webRoot = "assets/www";
      info.hasWebAssets = true;
    }
    if (info.hasWebAssets) {
      const html = names.find(n => n === info.webRoot + "/index.html");
      info.entryHtml = html ? "index.html" : null;
    }
  } finally {
    zip.close();
  }
  return info;
}

module.exports = { openApk, inspectApk, parseAxml };
