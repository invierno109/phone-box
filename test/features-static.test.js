"use strict";
// 新增功能静态一致性检查（Electron 被系统策略阻止启动时使用）
// 覆盖：IPC 通道、DOM 元素、关键实现标记、品牌合规
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..");
const read = f => fs.readFileSync(path.join(ROOT, f), "utf8");

const main = read("src/main.js");
const preload = read("src/preload.js");
const renderer = read("src/renderer.js");
const html = read("src/index.html");
const css = read("src/style.css");

let pass = 0, fail = 0;
function check(n, c, x) { if (c) { pass++; console.log("PASS " + n); } else { fail++; console.log("FAIL " + n + (x ? " [" + x + "]" : "")); } }

console.log("=== IPC 通道一致性 ===");
const handlers = [...main.matchAll(/ipcMain\.handle\("([^"]+)"/g)].map(m => m[1]);
const invokes = [...preload.matchAll(/ipcRenderer\.invoke\("([^"]+)"/g)].map(m => m[1]);
check("每个 preload 调用都有主进程 handler", invokes.every(x => handlers.includes(x)),
  invokes.filter(x => !handlers.includes(x)).join(","));
check("IPC 数量匹配", handlers.length === invokes.length, `${handlers.length} vs ${invokes.length}`);

console.log("\n=== DOM 元素完整 ===");
const ids = [...html.matchAll(/id="([^"]+)"/g)].map(m => m[1]);
const used = [...renderer.matchAll(/\$\("([^"]+)"\)/g)].map(m => m[1]);
const missing = used.filter(x => !ids.includes(x));
check("渲染层引用的元素都存在", missing.length === 0, missing.join(","));
["tabbar", "btnAddDev", "btnShot", "btnRec", "btnExportData", "btnImportData", "btnLan",
 "notifBanner", "nativePanel", "cdName", "cdW", "cdH", "cdDpr"].forEach(id =>
  check(`界面含 ${id}`, ids.includes(id)));

console.log("\n=== 五项功能实现标记 ===");
check("多标签：session 管理", /const sessions = new Map/.test(main) && /session-open/.test(main) && /renderTabs/.test(renderer));
check("数据快照：导入导出", /save-snapshot/.test(main) && /load-snapshot/.test(main) && /btnExportData/.test(renderer));
check("截图录屏：CDP screencast + MediaRecorder", /record-start/.test(main) && /MediaRecorder/.test(renderer) && /captureStream/.test(renderer));
check("自定义设备：持久化", /DEVICES_KEY/.test(renderer) && /custom_/.test(renderer) && /saveCustomDevices/.test(renderer));
check("局域网投屏：MJPEG", /multipart\/x-mixed-replace/.test(main) && /0\.0\.0\.0/.test(main) && /lan-start/.test(main));

console.log("\n=== 沉浸模式 + 游戏输入 ===");
check("沉浸模式：UI 开关", /btnImmersive/.test(html) && /btnExitImmersive/.test(html));
check("沉浸模式：CSS 隐藏机身按键", /body\.immersive \.side-keys/.test(css) && /body\.immersive \.navbar/.test(css));
check("沉浸模式：JS 切换 + Esc", /function setImmersive/.test(renderer) && /e\.key === "Escape"/.test(renderer));
check("游戏输入：坐标映射", /function toDevice|const toDevice/.test(renderer) && /nativeFrameSize/.test(renderer));
check("游戏输入：tap/swipe/key", /send\("tap"/.test(renderer) && /send\("swipe"/.test(renderer) && /KEYMAP/.test(renderer));
check("游戏输入：主进程 adb input", /native\.sendInput\(/.test(main) && /"tap"/.test(read("src/native.js")) && /input.*tap|"tap"/.test(read("src/native.js")));
check("游戏：iframe 允许指针锁定", /allow-pointer-lock/.test(renderer));

console.log("\n=== 可编辑坐标映射 ===");
const mapping = read("src/mapping.js");
check("映射纯函数模块存在", /function toDevice/.test(mapping) && /function toScreen/.test(mapping));
check("支持四种拟合模式", /contain/.test(mapping) && /cover/.test(mapping) && /fill/.test(mapping) && /none/.test(mapping));
check("支持缩放/偏移/旋转/翻转", /zoom/.test(mapping) && /offsetX/.test(mapping) && /rotate/.test(mapping) && /flipX/.test(mapping));
check("映射配置持久化", /MAP_KEY/.test(renderer) && /localStorage\.setItem/.test(renderer));
check("校准面板控件齐全", ["mcFit","mcZoom","mcOffsetX","mcOffsetY","mcRotate","mcFlipX","mcFlipY","mcReset"]
  .every(id => ids.includes(id)));
check("映射框与准星叠加层", /mapGuide/.test(html) && /mapCross/.test(html) && /drawMapGuide/.test(renderer));
check("画面拟合随配置同步", /style\.objectFit = mapCfg\.fit/.test(renderer));
check("映射模块浏览器可用", /window\.Mapping = API/.test(mapping));

console.log("\n=== IPA / HAP 打开使用 ===");
check("包类型识别集成", /inspectPackage/.test(main) && /detectKind/.test(main));
check("文件对话框支持多格式", /"ipa", "hap"/.test(main));
check("拖拽支持多格式", /\.ipa\|hap/.test(renderer) || /ipa|hap/.test(renderer));
check("通用服务支持任意 root", /ctx\.root/.test(main) && /entryHtml/.test(main));
check("平台与边界标注", /iPlatform/.test(renderer) && /仅能静态查看/.test(renderer));
check("Web 资源探测模块", /detectIpaWeb/.test(read("src/packages.js")) && /detectHapWeb/.test(read("src/packages.js")));

console.log("\n=== 审查修复回归（2026-12-19）===");
const nativeSrc = read("src/native.js");
check("批处理经 cmd.exe 转发（Node22 EINVAL）", /function toCmd/.test(nativeSrc) && /\.bat\$\|\\\.cmd/.test(nativeSrc) && /cmd\.exe/.test(nativeSrc));
check("main.js spawn 批处理也走 cmd.exe", /cp\.spawn\("cmd\.exe"/.test(main));
check("createAvd 按手机/手表模式选参数", /createAvd[\s\S]{0,600}wearos_small_round/.test(nativeSrc) && /WATCH_SYSTEM_IMAGE_PKG/.test(nativeSrc));
check("createAvd 失败真实返回（不再假成功）", /r\.ok && cfgExists/.test(nativeSrc) && /cfgExists/.test(nativeSrc) && /return \{ ok: false/.test(nativeSrc));
check("waitBoot 异步且主进程 await", /async function waitBoot/.test(nativeSrc) && /await native\.waitBoot\(/.test(main));
check("投屏 token 进 img 且随机生成", /stream\?t=/.test(main) && /crypto\.randomBytes/.test(main));
check("投屏关闭时断开活动连接", /lanStreams[\s\S]{0,200}res\.end\(\)/.test(main));
check("游戏输入 down 变量已声明", /\(function initGameInput\(\)[\s\S]{0,200}let down = null/.test(renderer));
check("检测缓存（虚拟化/序列号）", /virtCache/.test(nativeSrc) && /serialCache/.test(nativeSrc));
check("无 sleepSync 同步阻塞残留", !/function sleepSync/.test(nativeSrc) && !/Atomics\.wait/.test(nativeSrc));

console.log("\n=== 877d39a 复审修复回归 ===");
const apkSrc = read("src/apk.js");
const pkgSrc = read("src/packages.js");
const mapSrc = read("src/mapping.js");
const iosRt = read("src/ios-runtime.js");
// P0-01 删镜像护栏：主进程接线 imageDir/avdsUsingImage/users 拒绝
check("删镜像先查共享 AVD（P0-01）", /avdsUsingImage/.test(nativeSrc) && /nativeRemoveImage|native-remove-image/.test(main) && /if \(users\.length\)/.test(main) && !/rmSync\(dir/.test(main));
// P0-03 构建目录护栏：标识文件 + 暂存目录原子换入
const buildScript = read("tools/build_phonebox_dir.js");
check("构建目录安全护栏（P0-03）", /assertSafeOut/.test(buildScript) && /phonebox-build\.json/.test(buildScript) && /\.staging-/.test(buildScript));
// P1-04 会话校验：安装启动校验 apkPath 归属当前会话
check("native-install-launch 校验会话（P1-04）", /native-install-launch/.test(main) && /s\.path === apkPath|=== apkPath/.test(main));
// P1-09 存储代理 IPC
check("storage-op IPC 代理（P1-09）", /ipcMain\.handle\("storage-op"/.test(main) && /storageOp/.test(read("src/preload.js")) && /storageOp\(/.test(renderer));
// P1-08 录屏会话化 + 监听器单例
check("录屏监听器单例（P1-08）", /detachRecordListener/.test(main) && /recStopping/.test(renderer));
// P1-12 局域网投屏共享帧
check("投屏共享帧循环（P1-12）", /lanFrameLoop/.test(main) && /lanBroadcast/.test(main) && /lanStreams/.test(main));
// P1-11 iOS 安装脚本随包分发
check("iOS 安装脚本 resources 定位（P1-11）", /findIosInstallScript/.test(main) && /resourcesPath/.test(main) && /install-ios-runtime\.ps1/.test(read("package.json")));
// P1-16 手势互斥（down 只记录，up 才分发）+ longpress
check("手势互斥与长按（P1-16）", /send\("longpress"/.test(renderer) && /pointercancel/.test(renderer) && /longpress/.test(nativeSrc));
// P1-17 帧尺寸缓存按模式隔离
check("帧尺寸缓存重置（P1-17）", /function resetFrameSizeCache/.test(renderer) && /resetFrameSizeCache\(\)/.test(renderer));
// P2-23 每标签独立 iframe
check("标签现场保留（P2-23）", /tabFrames/.test(renderer) && /function ensureTabFrame/.test(renderer));
// P2-25 坐标钳制
check("toDevice 坐标钳制（P2-25）", /max - 1|max-1/.test(mapSrc) && /clamp/.test(mapSrc));
// P2-19 XML plist 递归下降（嵌套 dict 不再平铺）
check("XML plist 递归解析（P2-19）", /function readDictRange/.test(pkgSrc) && /function readValueAt/.test(pkgSrc) && !/function parsePlistValue/.test(pkgSrc));
// P2-21 AXML UTF-8 字符串池双长度字段
check("AXML UTF-8 池修复（P2-21）", /nChars/.test(apkSrc) && /byteLen/.test(apkSrc));
// P2-31 大资源流式读取
check("zip 流式读取（P2-31）", /function readStream|readStream:/.test(apkSrc) && /readStream/.test(main) && /stream\.pipe\(res\)/.test(main));
// P1-10 iOS 命令按 .cmd/.ps1 分派
check("iOS 启动命令按扩展名分派（P1-10）", /launcherCommand/.test(iosRt) && /powershell\.exe/.test(iosRt) && /launchCommand/.test(main));
// bat 调试端口默认关
const bat = read("启动模拟器.bat");
check("调试端口默认关闭（P2-29）", /PHONEBOX_DEBUG_PORT/.test(bat) && !/^set DEBUG_PORT=9333/im.test(bat));

const all = [main, preload, renderer, html, css].join("\n");

console.log("\n=== iOS 模式（解耦）+ 改名 ===");
check("iOS 运行时模块存在", /probeRuntime/.test(read("src/ios-runtime.js")));
check("iOS IPC 齐全", ["ios-probe","ios-start","ios-stop","ios-screenshot","ios-input","ios-frame-size"]
  .every(x => main.includes(x)));
check("iOS 面板 UI", ["iosPanel","btnIosStart","btnIosPick","btnIosInstall","btnIosDocs"]
  .every(x => html.includes(x)));
check("第三模式按钮", /data-mode="ios"/.test(html));
check("解耦声明（固件不入库）", /不含 iOS 固件/.test(html) && /外部运行时/.test(renderer));
check("已改名手机盒子", /手机盒子/.test(html) && /手机盒子/.test(read("package.json")));
check("无旧名残留（源码）", !/安卓盒子|AndroidBox/.test(all));

console.log("\n=== 品牌合规 ===");
// 品牌黑名单按字符拼接构造：这些词本身不该出现在仓库的任何文本里，
// 但测试又需要检测它们 —— 用拼接方式兼顾两者。
const BANNED = [
  ["雷", "电"].join(""),
  ["M", "u", "M", "u"].join(""),
  ["B", "l", "u", "e", "S", "t", "a", "c", "k", "s"].join(""),
  ["夜", "神"].join(""),
  ["C", "S", "C", "S"].join(""),
  ["c", "s", "c", "s"].join(""),
  ["抽", "题"].join(""),
];
BANNED.forEach(w => check(`无「${w}」`, !all.includes(w)));

console.log(`\n==== ${pass}/${pass + fail} PASS, ${fail} FAIL ====`);
process.exit(fail ? 1 : 0);
