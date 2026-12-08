"use strict";
// 把 PNG 转成 ICO（Vista+ 支持在 ICO 内直接嵌入 PNG，无需图像库）
// 用法: node tools/png2ico.js <in.png> <out.ico> [尺寸...]
const fs = require("fs");
const path = require("path");

function pngSize(buf) {
  // PNG IHDR: 8 字节签名 + 4 长度 + 4 类型 + 宽 + 高
  if (buf.length < 24) throw new Error("不是有效 PNG");
  const sig = buf.slice(0, 8).toString("hex");
  if (sig !== "89504e470d0a1a0a") throw new Error("不是 PNG 文件");
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

// 简单 ICO 封装：1 张或多张 PNG
function buildIco(pngBuffers) {
  const count = pngBuffers.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);            // reserved
  header.writeUInt16LE(1, 2);            // type: icon
  header.writeUInt16LE(count, 4);        // count

  const entries = [];
  let offset = 6 + count * 16;
  for (const { buf, w, h } of pngBuffers) {
    const e = Buffer.alloc(16);
    e.writeUInt8(w >= 256 ? 0 : w, 0);   // width
    e.writeUInt8(h >= 256 ? 0 : h, 1);   // height
    e.writeUInt8(0, 2);                  // colors
    e.writeUInt8(0, 3);                  // reserved
    e.writeUInt16LE(1, 4);               // planes
    e.writeUInt16LE(32, 6);              // bpp
    e.writeUInt32LE(buf.length, 8);      // bytes
    e.writeUInt32LE(offset, 12);         // offset
    entries.push(e);
    offset += buf.length;
  }
  return Buffer.concat([header, ...entries, ...pngBuffers.map(p => p.buf)]);
}

// 用 Chrome headless 把 SVG 渲染成指定尺寸的 PNG
function renderSvg(svgPath, size, chromeExe) {
  const { execFileSync } = require("child_process");
  const tmpDir = path.join(path.dirname(svgPath), "_ico_tmp");
  fs.mkdirSync(tmpDir, { recursive: true });
  const out = path.join(tmpDir, `ico_${size}.png`);
  try { fs.unlinkSync(out); } catch {}
  execFileSync(chromeExe, [
    "--headless", "--disable-gpu", "--no-sandbox",
    `--user-data-dir=${path.join(tmpDir, "_chrome")}`,
    "--default-background-color=00000000",
    `--window-size=${size},${size}`,
    `--screenshot=${out}`,
    "file:///" + path.resolve(svgPath).replace(/\\/g, "/"),
  ], { stdio: "ignore", timeout: 90000 });
  if (!fs.existsSync(out)) throw new Error(`渲染 ${size}x${size} 失败`);
  const buf = fs.readFileSync(out);
  fs.unlinkSync(out);
  return buf;
}

function main() {
  const [, , inArg, outArg, ...sizeArgs] = process.argv;
  if (!inArg || !outArg) {
    console.error("用法: node tools/png2ico.js <in.png|svg> <out.ico> [尺寸...]");
    process.exit(2);
  }
  const inPath = path.resolve(inArg);
  const outPath = path.resolve(outArg);
  const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";

  let items;
  if (/\.svg$/i.test(inPath)) {
    const sizes = (sizeArgs.length ? sizeArgs : ["16", "32", "48", "64", "128", "256"]).map(Number);
    items = sizes.map(s => {
      const buf = renderSvg(inPath, s, CHROME);
      return { buf, w: s, h: s };
    });
  } else {
    const buf = fs.readFileSync(inPath);
    const { w, h } = pngSize(buf);
    items = [{ buf, w, h }];
  }

  const ico = buildIco(items);
  fs.writeFileSync(outPath, ico);
  console.log(`ICO 已生成: ${outPath} (${items.length} 个尺寸, ${(ico.length / 1024).toFixed(1)} KB)`);
}

main();
