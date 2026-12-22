"use strict";
// 原生模式坐标映射：屏幕坐标 ↔ 设备像素坐标
// 纯函数模块，不依赖 Electron/DOM —— 可被 Node 直接单测。

/**
 * 默认配置。fit 与 CSS object-fit 取值一致，保证画面渲染与坐标映射同源。
 * zoom / offsetX / offsetY 作用于「有效映射区域」（相对画面显示矩形）：
 *   zoom > 1 表示映射区域缩小（点击更灵敏）；offset 为显示矩形宽高的比例偏移。
 * rotate / flip 作用于设备侧：画面被旋转/翻转时，点击需做逆变换。
 */
function defaults() {
  return {
    fit: "contain",      // contain | cover | fill | none
    zoom: 1,             // 0.3 ~ 3
    offsetX: 0,          // -0.5 ~ 0.5（相对显示宽）
    offsetY: 0,          // -0.5 ~ 0.5（相对显示高）
    rotate: 0,           // 0 | 90 | 180 | 270
    flipX: false,
    flipY: false,
    showGuide: true,     // 显示映射框
    showCross: true,     // 显示点击准星
  };
}

function clampCfg(cfg) {
  const d = defaults();
  const c = cfg && typeof cfg === "object" ? cfg : {};
  const num = (v, lo, hi, def) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
  };
  return {
    fit: ["contain", "cover", "fill", "none"].includes(c.fit) ? c.fit : d.fit,
    zoom: num(c.zoom, 0.3, 3, d.zoom),
    offsetX: num(c.offsetX, -0.5, 0.5, d.offsetX),
    offsetY: num(c.offsetY, -0.5, 0.5, d.offsetY),
    rotate: [0, 90, 180, 270].includes(Number(c.rotate)) ? Number(c.rotate) : 0,
    flipX: !!c.flipX,
    flipY: !!c.flipY,
    // 界面叠加层开关属于扩展字段，校验时原样保留
    showGuide: c.showGuide !== undefined ? !!c.showGuide : true,
    showCross: c.showCross !== undefined ? !!c.showCross : true,
  };
}

/** 计算画面图像在显示矩形内的实际绘制区域（等价于 CSS object-fit） */
function drawRect(boxW, boxH, frameW, frameH, cfg) {
  const c = clampCfg(cfg);
  if (!(boxW > 0 && boxH > 0 && frameW > 0 && frameH > 0)) return null;
  const ar = frameW / frameH, br = boxW / boxH;
  let w, h;
  if (c.fit === "fill") {
    w = boxW; h = boxH;
  } else if (c.fit === "cover") {
    if (ar > br) { h = boxH; w = h * ar; } else { w = boxW; h = w / ar; }
  } else { // contain | none —— 界面层把 none 渲染为 contain（applyMapFit），
           // 映射必须与显示一致，否则 none 下点击换算错位（审查 P2-25）
    if (ar > br) { w = boxW; h = w / ar; } else { h = boxH; w = h * ar; }
  }
  return { x: (boxW - w) / 2, y: (boxH - h) / 2, w, h };
}

/** 有效映射区域 = 绘制区域经 zoom/offset 调整后的矩形 */
function activeRect(boxW, boxH, frameW, frameH, cfg) {
  const base = drawRect(boxW, boxH, frameW, frameH, cfg);
  if (!base) return null;
  const c = clampCfg(cfg);
  const w = base.w / c.zoom, h = base.h / c.zoom;
  return {
    x: base.x + (base.w - w) / 2 + c.offsetX * base.w,
    y: base.y + (base.h - h) / 2 + c.offsetY * base.h,
    w, h,
  };
}

/** 屏幕坐标（相对显示矩形左上角）→ 设备像素坐标；越界返回 null */
function toDevice(px, py, boxW, boxH, frameW, frameH, cfg) {
  const a = activeRect(boxW, boxH, frameW, frameH, cfg);
  if (!a) return null;
  let u = (px - a.x) / a.w, v = (py - a.y) / a.h;
  if (u < 0 || v < 0 || u > 1 || v > 1) return null;
  const c = clampCfg(cfg);
  // 逆翻转
  if (c.flipX) u = 1 - u;
  if (c.flipY) v = 1 - v;
  // 逆旋转（画面顺时针转了 rotate，点击要逆时针还原）
  switch (c.rotate) {
    case 90:  { const t = u; u = v; v = 1 - t; break; }
    case 180: u = 1 - u; v = 1 - v; break;
    case 270: { const t = u; u = 1 - v; v = t; break; }
  }
  // 结果钳制到有效像素范围：u==1 时 Math.round(u*frameW) 会得到 frameW，越界 1px（审查 P2-25）
  const clamp = (v, max) => Math.max(0, Math.min(max - 1, Math.round(v)));
  return { x: clamp(u * frameW, frameW), y: clamp(v * frameH, frameH) };
}

/** 设备像素坐标 → 屏幕坐标（画调试准星/映射框用） */
function toScreen(devX, devY, boxW, boxH, frameW, frameH, cfg) {
  const a = activeRect(boxW, boxH, frameW, frameH, cfg);
  if (!a) return null;
  const c = clampCfg(cfg);
  let u = devX / frameW, v = devY / frameH;
  switch (c.rotate) {
    case 90:  { const t = u; u = 1 - v; v = t; break; }
    case 180: u = 1 - u; v = 1 - v; break;
    case 270: { const t = u; u = v; v = 1 - t; break; }
  }
  if (c.flipX) u = 1 - u;
  if (c.flipY) v = 1 - v;
  return { x: a.x + u * a.w, y: a.y + v * a.h };
}

const API = { defaults, clampCfg, drawRect, activeRect, toDevice, toScreen };
if (typeof module !== "undefined" && module.exports) module.exports = API;
if (typeof window !== "undefined") window.Mapping = API;
