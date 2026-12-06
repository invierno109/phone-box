<div align="center">

# 安卓盒子 AndroidBox

**在电脑上直接打开并体验安卓应用 —— 无需任何第三方模拟器**

[English](README_EN.md) · 许可证 [MIT](LICENSE) · 版本 v1.0.0

<img src="assets/icon.svg" width="96" alt="AndroidBox 图标">

</div>

---

## 这是什么

安卓盒子是一个**自研的桌面 APK 预览器**。双击一个 `.apk` 文件，它会在窗口里画出一台安卓手机，
并把 APK 里内嵌的网页应用跑起来 —— 就像把手机搬到了电脑屏幕上。

**不需要安装雷电 / MuMu / BlueStacks / 夜神**，不下载系统镜像，不占用虚拟化资源，
整个程序只有一个 Electron 运行时。

<p align="center">
  <img src="shots/simulator-window.png" alt="安卓盒子界面">
</p>

## 为什么能这样做

APK 本质上是一个 **zip 包**。绝大多数用 Web 技术打包的应用（Capacitor / Cordova / Hybrid），
它们的界面代码就放在 `assets/public` 或 `assets/www` 里 —— 那就是一份静态网页。

```
APK 文件
  └─ zip 解包 ─→ assets/public/（HTML / CSS / JS / JSON / 图片）
       └─ 本地 HTTP 服务托管（127.0.0.1 随机端口）
            └─ Chromium 内核渲染（与安卓 WebView 同源）
                 └─ 套上安卓手机外壳（状态栏 / 刘海 / 导航条 / 侧键）
```

因为渲染用的是**与手机 WebView 同一个 Chromium 内核**，
所以界面、动画、字体、交互与真机一致，不存在"预览失真"。

## 功能

| 能力 | 说明 |
|---|---|
| **APK 清单解析** | 自研二进制 `AndroidManifest.xml` (AXML) 解析器，读出包名、版本、权限清单、图标、体积、条目数 |
| **真机外壳** | 状态栏时钟 / 信号 / 电量、刘海、底部导航条、侧边音量键与电源键 |
| **6 款设备预设** | Pixel 7 · Galaxy S24 · 小米 14 · 一加 12 · 折叠屏 · 平板 10.1"，各自带真实分辨率与密度 |
| **横竖屏切换** | 一键旋转，手机外壳随之转 90° |
| **缩放适配** | 自动把整机等比缩放到窗口可视区域，窗口再小也不裁切 |
| **拖拽打开** | 把 `.apk` 直接拖进窗口即可加载 |
| **数据管理** | 一键清空应用的 localStorage / 存储数据，一键重载应用 |
| **深色主题** | 精心调校的深色配色，护眼且有层次 |

## 快速开始

### 方式一：绿色目录版（推荐，无需安装任何东西）

下载或拷贝整个目录，双击 `启动模拟器.bat` 即可。目录内已自带 Electron 运行时。

### 方式二：从源码运行

```bash
git clone <repo-url> android-box
cd android-box
npm install
npm start
```

> Windows 用户若 `npm install` 时 Electron 二进制下载失败，可改用国内镜像：
> ```bash
> set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
> npm install
> ```
> 或直接运行 `install-electron-runtime.bat` 手动补装运行时。

### 打开一个 APK

1. 点击左侧「**打开 APK 文件**」，选择 `.apk`；
2. 或把 `.apk` 直接拖进窗口；
3. 或在命令行带上路径启动：`npm start -- "D:/path/to/app.apk"`。

## 能力边界（请先读这段）

安卓盒子 **不执行 APK 内的原生 `.so` 代码**，因此：

- ✅ 适合：Capacitor / Cordova / WebView 混合应用 —— 界面可完整交互、可操作、可填表
- ❌ 不适合：纯原生 App、含原生渲染的游戏 —— 打开后会是空白页
- ❌ 不是完整 Android 系统：没有 Dalvik/ART、没有系统服务、没有传感器、没有通知

如果要运行**任意**原生 APK，那需要真正的 Android 模拟器（系统镜像 + KVM 虚拟化），
那是几百 MB 到数 GB 的系统级投入，与本工具的定位完全不同。

## 开发

```
android-box/
├─ src/
│  ├─ main.js        主进程：窗口、本地 HTTP 服务、APK 加载、IPC
│  ├─ apk.js         APK 解析：zip 读取 + 二进制 AXML 解析 + 图标提取
│  ├─ preload.js     渲染层桥接（contextIsolation 开启）
│  ├─ index.html     界面骨架
│  ├─ style.css      主题与手机外壳样式
│  └─ renderer.js    设备卡片、APK 信息渲染、iframe 装载、拖拽处理
├─ test/
│  ├─ apk.test.js    解析器单元测试
│  ├─ e2e.js         端到端测试（CDP 驱动真实窗口）
│  └─ shot.js        截图脚本
├─ assets/icon.svg   品牌图标
└─ 启动模拟器.bat
```

### 测试

```bash
npm test           # APK 解析器单元测试
npm run test:e2e   # 端到端（需先启动模拟器，带 --remote-debugging-port=9333）
```

### 技术选型说明

- **Electron 45**：与安卓 WebView 同源的 Chromium 内核，渲染一致性与开发效率兼得
- **yauzl**：流式读取 zip，不把整个 APK 解压到磁盘
- **零构建步骤**：`npm install` 后即可运行，不需要打包器

## 路线图

- [ ] 多 APK 标签页并行运行
- [ ] 应用数据导入 / 导出（localStorage 快照）
- [ ] 录屏与截图导出
- [ ] 更多设备预设（可自定义分辨率与密度）
- [ ] 局域网投屏（手机浏览器访问电脑上的模拟器）

## 常见问题

**Q：打开 APK 后是白屏？**
A：该 APK 可能是纯原生应用（无 `assets/public` 或 `assets/www`）。面板会显示「Web 资源：无（原生 APK）」，说明不支持运行。

**Q：能跑微信/淘宝这类 App 吗？**
A：不能。它们是纯原生应用（含大量 `.so`），需要真正的 Android 系统环境。

**Q：Windows 提示"应用程序控制策略已阻止此文件"？**
A：部分企业/安全策略会拦截未签名的可执行文件。本项目源码版直接使用官方 Electron 运行时，一般不受影响。

## 许可证

[MIT](LICENSE) © 2026 AndroidBox Contributors
