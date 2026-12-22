"use strict";
// 模拟器端到端测试（CDP 驱动真实 Electron 窗口）
// 覆盖：APK 解析 → iframe 装载 → 应用内真实点击（选模式/选题量/开始练习/答题）
// 前置（审查 P2-32）：启动时必须显式开启调试端口，例如
//   set PHONEBOX_DEBUG_PORT=9333 && 启动模拟器.bat && 加载被测 APK
// 通用断言默认可跑；应用内容相关断言（题库/模式/题量）仅在
//   RB_DEEP_APP=1 时执行，避免绑定某一款具体被测应用。
const fs = require("fs");
const http = require("http");
const path = require("path");

const PORT = Number(process.env.PHONEBOX_DEBUG_PORT || process.env.RB_TEST_PORT || 9333);
// 被测 APK 的包名由外部传入（RB_TEST_PKG），不绑定具体应用
const EXPECTED_PKG = process.env.RB_TEST_PKG || "";
// 应用内容深度断言开关：只有被测包确实是那款练习应用时才开
const DEEP_APP = process.env.RB_DEEP_APP === "1";
const WEB_DIR_EXPECT = process.env.RB_TEST_WEBDIR || "";
let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("PASS " + name); }
  else { fail++; console.log("FAIL " + name + (extra ? "  [" + extra + "]" : "")); }
}
function httpJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, r => { let d = ""; r.on("data", c => d += c); r.on("end", () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } }); }).on("error", reject);
  });
}
class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.seq = 0; this.pending = new Map();
    this.ready = new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; });
    this.ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) { const { resolve, reject } = this.pending.get(m.id); this.pending.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); }
    };
  }
  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  async eval(expression) {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + " " + JSON.stringify(r.exceptionDetails.exception));
    return r.result.value;
  }
}

(async () => {
  const tabs = await httpJson(`http://127.0.0.1:${PORT}/json/list`);
  const page = tabs.find(t => t.type === "page");
  const shell = new CDP(page.webSocketDebuggerUrl);
  await shell.ready;
  await shell.send("Runtime.enable");

  // 面板信息
  const panel = await shell.eval(`(() => ({
    pkg: document.getElementById('iPkg')?.textContent,
    ver: document.getElementById('iVer')?.textContent,
    web: document.getElementById('iWeb')?.textContent,
    perms: document.getElementById('iPerms')?.textContent,
    state: document.getElementById('stState')?.textContent,
    hasScale: !!document.getElementById('deviceScaler'),
    zoomChecked: document.getElementById('chkZoom')?.checked,
    brand: document.querySelector('.brand-text h1')?.textContent,
    sub: document.querySelector('.brand-sub')?.textContent.trim(),
    tagline: document.querySelector('.tagline')?.textContent.trim(),
    devCards: document.querySelectorAll('.dev-card').length,
    activeCard: document.querySelector('.dev-card.active .dc-name')?.textContent,
  }))()`);
  check("品牌名为 手机盒子", panel.brand === "手机盒子", panel.brand);
  check("副标题含 PhoneBox 与版本号", /PhoneBox/.test(panel.sub || "") && /v1\.0\.0/.test(panel.sub || ""), panel.sub);
  check("有一句话定位标语", (panel.tagline || "").length > 8, panel.tagline);
  check("设备卡片数量合理（>=6，不硬编码具体张数）", panel.devCards >= 6, String(panel.devCards));
  check("默认选中首个设备 Pixel 7", panel.activeCard === "Pixel 7", panel.activeCard);
  check("面板显示包名", EXPECTED_PKG ? panel.pkg === EXPECTED_PKG : typeof panel.pkg === "string" && panel.pkg.length > 0, JSON.stringify(panel));
  if (DEEP_APP) check("面板显示版本", /1\.0/.test(panel.ver || ""), panel.ver);
  if (WEB_DIR_EXPECT) check("面板识别 Web 资源目录", panel.web === WEB_DIR_EXPECT, panel.web);
  check("面板显示权限数", Number(panel.perms) >= 1, panel.perms);
  check("状态为运行中", panel.state === "运行中", panel.state);
  check("存在缩放容器且默认开启", panel.hasScale && panel.zoomChecked === true);

  // 设备卡片切换
  await shell.eval(`(() => { const c = [...document.querySelectorAll('.dev-card')].find(x => x.dataset.id === 'galaxys24'); c.click(); return true; })()`);
  const dev = await shell.eval(`(() => {
    // P2-23 起应用装在活动标签 iframe（#appFrame 只是占位兜底）
    const vf = document.getElementById('viewport');
    const frames = [...vf.querySelectorAll('iframe')].filter(f => !f.classList.contains('hidden') && f.id !== 'appFrame');
    return {
      chip: document.getElementById('chipDev').textContent,
      res: document.getElementById('chipRes').textContent,
      frame: (frames[0] || document.getElementById('appFrame')).src,
      active: document.querySelector('.dev-card.active .dc-name')?.textContent,
    };
  })()`);
  check("点击设备卡片 → Galaxy S24", dev.chip === "Galaxy S24" && dev.res === "384×832" && dev.active === "Galaxy S24", JSON.stringify(dev));
  check("切换设备后 iframe 重新装载", /dev=galaxys24/.test(dev.frame), dev.frame);

  // 找到 iframe target（APK 加载可能慢一点，轮询等待）
  let iframe = null;
  for (let i = 0; i < 40 && !iframe; i++) {
    const tabs2 = await httpJson(`http://127.0.0.1:${PORT}/json/list`);
    iframe = tabs2.find(t => t.type === "iframe" && /index\.html/.test(t.url));
    if (!iframe) await new Promise(r => setTimeout(r, 300));
  }
  check("APK 应用 iframe 存在", !!iframe);
  if (!iframe) { console.log(`\n==== ${pass}/${pass + fail} PASS, ${fail} FAIL ====`); process.exit(1); }
  const app = new CDP(iframe.webSocketDebuggerUrl);
  await app.ready;
  await app.send("Runtime.enable");
  await new Promise(r => setTimeout(r, 1500));

  const st = await app.eval(`(() => ({
    total: document.getElementById('totalCount')?.textContent,
    modes: [...document.querySelectorAll('.mode-title')].map(e=>e.textContent),
    sizeCard: !!document.getElementById('sizeCard'),
    startTxt: document.getElementById('btnStart')?.textContent,
    frameW: window.innerWidth, frameH: window.innerHeight,
  }))()`);
  check("iframe 视口为手机尺寸", st.frameW > 300 && st.frameW < 500 && st.frameH > 700, `${st.frameW}x${st.frameH}`);

  if (DEEP_APP) {
    check("APK 内题库加载 1142", st.total === "1142", st.total);
    check("APK 内四模式正确", st.modes.join("/") === "智能随机/顺序练习/错题演练/错次排序", st.modes.join("/"));
    check("APK 内题量卡片存在", st.sizeCard === true);
    check("APK 内开始按钮含题量", /本轮 \d+ 题/.test(st.startTxt || ""), st.startTxt);

    // 真实点击：选 10 题
    await app.eval(`document.querySelector('.chip-btn[data-size="10"]').click()`);
    const after10 = await app.eval(`({ input: document.getElementById('numQuizSize').value, txt: document.getElementById('btnStart').textContent })`);
    check("点击 10 题 → 输入框同步", after10.input === "10", JSON.stringify(after10));
    check("点击 10 题 → 开始按钮更新", /本轮 10 题/.test(after10.txt), after10.txt);

    // 真实点击：开始练习 → 选选项 → 提交
    await app.eval(`document.getElementById('btnStart').click()`);
    // 题库里含 8 道简答题（无选项），随机抽到时跳到下一题，保证断言针对选择题
    for (let i = 0; i < 12; i++) {
      const n = await app.eval(`document.querySelectorAll('#qOptions .option').length`);
      if (n >= 2) break;
      await app.eval(`document.getElementById('btnSkip') ? document.getElementById('btnSkip').click() : document.getElementById('btnNext').click()`);
      await new Promise(r => setTimeout(r, 250));
    }
    const inQuiz = await app.eval(`({ view: !document.getElementById('viewQuiz').classList.contains('hidden'), title: document.getElementById('qTitle').textContent, opts: document.querySelectorAll('#qOptions .option').length })`);
    check("点击开始 → 进入答题页", inQuiz.view === true && inQuiz.title.length > 0 && inQuiz.opts >= 2, JSON.stringify(inQuiz));
    await app.eval(`document.querySelector('#qOptions .option').click()`);
    check("点击选项 → 选中态", await app.eval(`document.querySelector('#qOptions .option').classList.contains('selected')`));
    await app.eval(`document.getElementById('btnSubmit').click()`);
    const graded = await app.eval(`({ fb: !document.getElementById('qFeedback').classList.contains('hidden'), done: document.getElementById('sesDone').textContent, next: !document.getElementById('btnNext').classList.contains('hidden') })`);
    check("提交 → 显示反馈与下一题", graded.fb && graded.next && graded.done === "1", JSON.stringify(graded));
    const total2 = await app.eval(`document.getElementById('sesTotalRate').textContent`);
    check("答题页显示总正确率", /%$/.test(total2 || ""), total2);
  } else {
    console.log("  （RB_DEEP_APP≠1：跳过应用内容断言，仅验证装载本身）");
  }

  console.log(`\n==== ${pass}/${pass + fail} PASS, ${fail} FAIL ====`);
  app.ws.close(); shell.ws.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("测试异常:", e); process.exit(2); });
