<div align="center">

# 手机盒子 PhoneBox

**在电脑上直接打开并体验手机应用 —— WebView 秒开，原生模式可跑任意 APK**

[English](README_EN.md) · 许可证 [MIT](LICENSE) · 版本 v1.0.0

<img src="assets/icon.svg" width="96" alt="PhoneBox 图标">

</div>

---

## 这是什么

手机盒子是一个**自研的桌面手机应用运行器**。双击一个 `.apk` 文件，它会在窗口里画出一台手机，
并按文件的性质选择最合适的方式运行它：

- **WebView 模式**（默认，秒开）：跑 APK 内嵌的网页应用，只要一个 Electron 运行时，不下载系统镜像；
- **原生模式**（可选）：借官方 Android Emulator 跑任意原生 APK，具备完整的 Dalvik/ART 与系统服务。
- **iOS / 鸿蒙包**：`.ipa` / `.hap` 内嵌的 WebView 页面可直接预览；纯原生包会明确提示边界。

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
| **8 款设备预设** | Pixel 7 · Galaxy S24 · 小米 14 · 一加 12 · 折叠屏 · 平板 10.1" · **方表** · **圆表**（手表带表带与圆形表盘外观） |
| **横竖屏切换** | 一键旋转，手机外壳随之转 90° |
| **缩放适配** | 自动把整机等比缩放到窗口可视区域，窗口再小也不裁切 |
| **拖拽打开** | 把 `.apk` 直接拖进窗口即可加载 |
| **数据管理** | 一键清空应用的 localStorage / 存储数据，一键重载应用；支持数据快照导出 / 导入 |
| **沉浸模式** | 屏幕铺满窗口，隐藏机身边框/状态栏/导航条/侧键；Esc 退出；游戏画面等比铺满不拉伸 |
| **坐标映射校准** | 拟合模式/缩放/偏移/旋转/翻转全部可调，实时映射框与点击准星，配置本地持久化 |
| **游戏可交互** | 原生模式支持点击/滑动/方向键转发到模拟器（adb input），网页游戏支持指针锁定与键盘 |
| **截图与录屏** | 一键保存当前画面为 PNG；录屏保存为 WebM（浏览器原生编码，零外部依赖） |
| **IPA / HAP 也能打开** | iOS `.ipa`、鸿蒙 `.hap/.hsp` 拖进来直接预览包内 WebView 页面；纯原生包明确提示不可运行 |
| **多 APK 标签页** | 同时打开多个应用，各自独立的本地服务与数据，点标签即可切换 |
| **自定义设备** | 在 6 款预设之外添加任意分辨率 / 密度的设备，本地持久化 |
| **局域网投屏** | 手机浏览器访问电脑上的模拟器画面（MJPEG 实时流，带访问口令） |
| **深色主题** | 精心调校的深色配色，护眼且有层次 |

## 快速开始

### 方式一：绿色目录版（推荐，无需安装任何东西）

下载或拷贝整个目录，双击 `启动模拟器.bat` 即可。目录内已自带 Electron 运行时。

### 方式二：从源码运行

```bash
git clone <repo-url> phone-box
cd phone-box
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

## 在 Windows 的「打开方式」里打开 APK

手机盒子可以注册为 `.apk` 的打开方式 —— 右键 APK →「打开方式」→ 选中「手机盒子 PhoneBox」。

```bash
node tools/build_phonebox_dir.js      # 构建产品目录（含品牌图标）
node tools/register_apk_assoc.js install # 注册关联（HKCU，免管理员）
```

详细说明见 [Windows 文件关联文档](docs/windows-file-association.md)。

## 能力边界（请先读这段）

PhoneBox 采用**三模式**架构：

### 模式 A：WebView 预览（默认，已可用）

解析 APK 中的 `assets/public`，本地 HTTP 托管后由 Chromium 渲染。

- ✅ 适合：Capacitor / Cordova / WebView 混合应用 —— 界面可完整交互、可操作、可填表
- ✅ 启动秒开，无需下载系统镜像
- ❌ 不执行 APK 内的原生 `.so` 代码
- ❌ 不是完整 Android 系统：没有 Dalvik/ART、没有系统服务、没有通知

> **纯原生 App 在 WebView 模式下无法运行** —— 请切到原生模式（模式 B）。
> WebView 模式面板会显示「Web 资源：无（原生 APK）」来提示原因。

### 模式 B：原生模式（已实现 ✅）

让 **任意原生 APK** 都能运行 —— 具备真实的 Dalvik/ART、系统服务与通知机制。

- 复用 **Google 官方 Android Emulator**（Apache-2.0），不自研 Android 运行时
- 系统镜像（`android-34;google_apis;x86_64`）由用户本地安装，不进仓库分发
- 界面左侧可切换模式；面板会如实展示虚拟化、Emulator、系统镜像、AVD 的就绪状态
- **前提条件：CPU 虚拟化可用**（本机实测 `WHPX ... is installed and usable`，
  即 Windows Hypervisor Platform，**无需改 BIOS**）；不可用时给出明确指引而非静默失败
- 明确**不做传感器**（陀螺仪 / 加速度计 / GPS）
- 画面通过 `adb screencap` 实时回传到设备外壳（约 2~3 fps）

完整实现记录与踩过的坑见：[**原生模式技术方案**](docs/native-mode-plan.md)。

### 模式 B2：手表原生模式（Wear OS，已实现 ✅）

在原生模式面板可切换「手机 / 手表」：手表模式用官方 **Wear OS 5（API 34）** 系统镜像 + 圆表 AVD
（384×384），能真正安装并运行手表 APK（`android.hardware.type.watch`）。

- 手表镜像约 **4.2 GB**，首次需点「下载镜像」（普通手机镜像不含手表系统）
- 点「手表 AVD」自动创建虚拟设备；切回手机模式会停掉手表模拟器
- 手机与手表 AVD 可共存，按当前模式自动识别对应设备，不会串画面
- 手表屏幕默认休眠，启动后若黑屏，用输入唤醒即可显示表盘

### 模式 C：iOS / 鸿蒙包预览（已实现 ✅）

- `.ipa` / `.hap` / `.hsp` 拖进来，解析包内 WebView 页面（IPA 的 `www`/`public`、HAP 的 `resources/rawfile`）并用同一套本地 HTTP 服务预览
- 纯原生 iOS / 鸿蒙包无法在 Windows 执行，界面会明确提示，不会假装"能运行"
- iOS **原生运行**走解耦方案：探测用户外部安装的运行时，**不内置约 13.5 GB 固件**
- iOS 面板提供**一键自动安装运行时**按钮（手动点击才执行，启动应用不会自动下载）；安装说明与固件制作说明均在应用内展示，不跳转外部网页

三种模式长期共存：**模式 A 永远可用，B/C 视本机环境而定**。

## 开发

```
phone-box/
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
npm run test:e2e   # 端到端（需先启动应用并开启调试端口：set PHONEBOX_DEBUG_PORT=9333）
```

### 技术选型说明

- **Electron 45**：与安卓 WebView 同源的 Chromium 内核，渲染一致性与开发效率兼得
- **yauzl**：流式读取 zip，不把整个 APK 解压到磁盘
- **零构建步骤**：`npm install` 后即可运行，不需要打包器

## 路线图

**原生模式**（详见 [原生模式技术方案](docs/native-mode-plan.md)）

- [x] P1 虚拟化检测 + 原生模式入口 + 明确的可不可用提示
- [x] P2 镜像下载与 AVD 生命周期管理
- [x] P3 屏幕回传 + APK 安装启动（实测原生 App 在 Android 14 内正常运行）
- [x] P4 通知转发、设备预设与原生模式对齐
- [x] P5 镜像瘦身（去传感器）、性能调优、镜像一键装删

**其他**

- [x] 多 APK 标签页并行运行
- [x] 应用数据导入 / 导出（localStorage 快照）
- [x] 录屏与截图导出
- [x] 更多设备预设（可自定义分辨率与密度）
- [x] 局域网投屏（手机浏览器访问电脑上的模拟器）
- [x] 沉浸模式（屏幕铺满窗口，原生画面随窗口比例动态适配）
- [x] 游戏输入转发（点击 / 滑动 / 按键 → adb input）
- [x] 坐标映射全可编辑（缩放 / 偏移 / 旋转 / 翻转校准）
- [x] IPA / HAP 包内 WebView 预览
- [x] iOS 运行时解耦探测（外部安装，不内置固件）
- [x] 手表设备形态（方表 / 圆表，表带与表盘外壳）
- [x] 手表原生模式（Wear OS 5 镜像 + 圆表 AVD，可装真手表 APK）

## 常见问题

**Q：打开 APK 后是白屏？**
A：该 APK 可能是纯原生应用（无 `assets/public` 或 `assets/www`）。切到左侧「原生模式」即可运行；WebView 模式下会提示「Web 资源：无（原生 APK）」。

**Q：能跑微信/淘宝这类 App 吗？**
A：原生模式下可以安装并启动这类原生 APK（界面可显示、基本可交互），但**不做传感器**（陀螺仪 / 加速度计 / GPS），依赖这些功能或特定系统服务的场景会受限；同时需要本机 CPU 虚拟化可用。

**Q：Windows 提示"应用程序控制策略已阻止此文件"？**
A：部分企业/安全策略会拦截未签名的可执行文件。本项目源码版直接使用官方 Electron 运行时，一般不受影响。

## 许可证

[MIT](LICENSE) © 2026 PhoneBox Contributors
