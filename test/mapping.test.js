"use strict";
// 坐标映射纯函数单测：node test/mapping.test.js
const m = require("../src/mapping");
let pass = 0, fail = 0;
function check(n, c, x) { if (c) { pass++; console.log("PASS " + n); } else { fail++; console.log("FAIL " + n + (x ? " [" + x + "]" : "")); } }
function near(a, b, tol = 1) { return Math.abs(a - b) <= tol; }

const F = { w: 540, h: 1200 };

console.log("=== contain 默认映射（原行为回归）===");
let box = { w: 800, h: 600 };
let d = m.drawRect(box.w, box.h, F.w, F.h, {});
check("contain 绘制区高度铺满", near(d.h, 600) && near(d.w, 270), JSON.stringify(d));
let a = m.activeRect(box.w, box.h, F.w, F.h, {});
check("默认有效区=绘制区", near(a.x, d.x) && near(a.y, d.y) && near(a.w, d.w));
let p = m.toDevice(265 + 135, 300, box.w, box.h, F.w, F.h, {});
check("letterbox 居中点击精确", p && near(p.x, 270) && near(p.y, 600), JSON.stringify(p));
check("黑边区域点击无效", m.toDevice(50, 300, box.w, box.h, F.w, F.h, {}) === null);

console.log("\n=== fit 模式 ===");
for (const fit of ["contain", "cover", "fill", "none"]) {
  const r = m.drawRect(box.w, box.h, F.w, F.h, { fit });
  check(`fit=${fit} 绘制区有效`, r && r.w > 0 && r.h > 0, JSON.stringify(r));
}
check("cover 绘制区覆盖显示框", (() => { const r = m.drawRect(800, 600, 540, 1200, { fit: "cover" }); return r.w >= 800 && r.h >= 600; })());
check("fill 绘制区=显示框", (() => { const r = m.drawRect(800, 600, 540, 1200, { fit: "fill" }); return near(r.w, 800) && near(r.h, 600); })());

console.log("\n=== zoom / offset ===");
const z = m.activeRect(box.w, box.h, F.w, F.h, { zoom: 2 });
check("zoom=2 有效区减半", near(z.w, d.w / 2) && near(z.h, d.h / 2), JSON.stringify(z));
const off = m.activeRect(box.w, box.h, F.w, F.h, { offsetX: 0.1 });
check("offsetX=0.1 右移 10% 绘制宽", near(off.x - d.x, d.w * 0.1), JSON.stringify(off));

console.log("\n=== 旋转 / 翻转往返一致性 ===");
for (const rotate of [0, 90, 180, 270]) {
  for (const flipX of [false, true]) {
    for (const flipY of [false, true]) {
      const cfg = { rotate, flipX, flipY };
      const dev = { x: 123, y: 456 };
      const s = m.toScreen(dev.x, dev.y, box.w, box.h, F.w, F.h, cfg);
      const back = m.toDevice(s.x, s.y, box.w, box.h, F.w, F.h, cfg);
      check(`往返 r${rotate} fx${+flipX} fy${+flipY}`,
        back && near(back.x, dev.x) && near(back.y, dev.y),
        JSON.stringify({ s, back }));
    }
  }
}

console.log("\n=== 配置边界钳制 ===");
const c = m.clampCfg({ fit: "bad", zoom: 99, offsetX: -9, rotate: 45, flipX: 1 });
check("非法值被钳制", c.fit === "contain" && c.zoom === 3 && c.offsetX === -0.5 && c.rotate === 0 && c.flipX === true, JSON.stringify(c));

console.log(`\n==== ${pass}/${pass + fail} PASS, ${fail} FAIL ====`);
process.exit(fail ? 1 : 0);
