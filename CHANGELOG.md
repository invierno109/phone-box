# 更新日志

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [1.0.0] - 2026-12-06

首个正式版本。

### 新增
- **APK 预览核心**：解析 APK（zip）中的 `assets/public` / `assets/www`，本地 HTTP 托管后用
  Chromium 内核渲染，与安卓 WebView 同源。
- **APK 清单解析器**：手写二进制 AXML 解析（`src/apk.js`），输出包名、版本号、权限清单、
  应用图标、体积、zip 条目数、Web 资源根目录。
- **安卓手机外壳**：状态栏（时钟/信号/电量）、刘海、底部导航条、侧边音量键与电源键，
  横竖屏可切换，支持自动缩放适配窗口。
- **6 款设备预设**：Pixel 7、Galaxy S24、小米 14、一加 12、折叠屏、10.1" 平板，
  各自带真实分辨率与像素密度。
- **交互**：拖拽 `.apk` 打开、命令行直接指定 APK 路径、重载应用、清空应用本地数据。
- **品牌化**：安卓盒子 AndroidBox 品牌标识、矢量图标（`assets/icon.svg` + PNG）、深色主题。

### 测试
- `test/apk.test.js`：APK 解析器单元测试（10 条断言）。
- `test/e2e.js`：端到端测试，经 CDP 驱动真实窗口完成设备切换、选题量、开始练习、
  选项点击、提交判分等真实交互（25 条断言）。

### 已知限制
- 不执行 APK 内的原生 `.so` 代码，仅支持网页型（Capacitor / Cordova）应用。
- 最近任务多任务切换暂未实现。

## [Unreleased] — 规划中

### 规划
- **原生模式（Native Mode）**：让 AndroidBox 可运行任意原生 APK，具备真实的 Dalvik/ART、
  系统服务与通知机制。复用官方 Android Emulator，用户本地下载系统镜像，不进仓库分发。
  前提为 BIOS 开启 CPU 虚拟化（VT-x）；明确**不做传感器**。
  完整方案见 [docs/native-mode-plan.md](docs/native-mode-plan.md)，实施分 P1~P5 阶段渐进交付。
- 上述能力**尚未实现**，当前版本仅提供 WebView 预览模式。
