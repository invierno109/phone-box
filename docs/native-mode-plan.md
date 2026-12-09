# 原生模式（Native Mode）技术方案

> 状态：**P1~P5 全部实现并验证**（2026-12-09）。本文档既是方案，也是实现记录。
> 实测结论见文末「实施路线」与「实现过程中发现的坑」。

## 1. 背景与目标

AndroidBox 当前版本是 **WebView 预览模式**：解析 APK 中的 `assets/public`，用本地 HTTP 服务托管，
再交给与安卓 WebView 同源的 Chromium 内核渲染。

这带来两个先天限制：

| 限制 | 具体表现 |
|---|---|
| 不执行原生代码 | 纯原生 App、原生渲染的游戏打开后是空白页 |
| 不是完整 Android 系统 | 没有 Dalvik/ART、没有系统服务、没有通知机制 |

**目标**：让 AndroidBox 在保留「轻量、零系统镜像、秒开」特性的同时，**增加一种可运行任意原生 APK 的模式**。

### 非目标

- ❌ 不做传感器支持（陀螺仪、加速度计、GPS 等）——明确排除
- ❌ 不做 Google Play 商店与账号体系
- ❌ 不追求替代商业安卓模拟器的完整度

## 2. 两条模式的设计取舍

AndroidBox 将长期保持 **双模式** 架构，而不是把简单场景复杂化：

### 模式 A：WebView 预览（当前已有，默认）

- 启动：秒开，无需下载任何东西
- 体积：仅 Electron 运行时
- 能力：完整交互网页型应用
- 适用：Capacitor / Cordova / Hybrid 应用（绝大多数轻量应用）

### 模式 B：原生模式（规划中）

- 启动：首次需下载系统镜像（约 2GB），之后约 30 秒冷启动
- 能力：**任意原生 APK**，含 Dalvik/ART、系统服务、通知
- 适用：原生 App、原生游戏

用户可在界面上按 APK 类型自动选择，也可手动切换。**模式 B 不可用时，模式 A 永远可用**——
这是本项目「开箱即用」定位的底线。

## 3. 架构

```
┌────────────────────────────────────────────────────────┐
│  AndroidBox (Electron)                                  │
│                                                        │
│  设备外壳 UI ── 模式切换 ──┬── WebView 预览模式（现有）  │
│                            │      assets/public → HTTP  │
│                            │      → Chromium iframe     │
│                            │                            │
│                            └── 原生模式（规划）           │
│                                   启动 Android Emulator  │
│                                   (AVD) → 窗口内嵌显示   │
└────────────────────────────────────────────────────────┘
```

### 关键设计：复用官方 Emulator，不自研 Android 运行时

自研一个能执行 DEX、跑 ART、提供系统服务的运行时，等于重写 Android —— 不可行。
因此原生模式直接复用 **Google 官方 Android Emulator**（Apache-2.0 开源），
AndroidBox 负责：镜像管理与版本选择、AVD 生命周期编排、窗口内嵌显示、APK 安装与启动。

官方 Emulator 提供 qemu 虚拟化 + 完整 Android 系统镜像，天然具备：
- ✅ Dalvik/ART 运行时（任意 dex 可执行）
- ✅ 完整系统服务（包管理、窗口管理、输入法、账户…）
- ✅ 通知系统（Toast / NotificationManager / 通知栏）
- ✅ 可选组件：摄像头模拟、GPS 模拟（传感器本体不做，位置可用）

## 4. 依赖与技术选型

| 组件 | 版本 | 说明 |
|---|---|---|
| Android Emulator | 最新 stable | Google 官方，Apache-2.0 |
| System Image | `system-images;android-34;google_apis;x86_64` | 约 2GB，提供 Google API |
| AVD 工具 | `avdmanager` / `emulator` CLI | 随 Android SDK cmdline-tools 提供 |
| 窗口内嵌 | Electron `BrowserView`（或 WebContentsView） | 把 Emulator 窗口嵌进设备外壳 |

### 为什么选 x86_64 而不是 arm64

- x86_64 镜像可被 QEMU 的硬件虚拟化（HV）加速，性能接近真机
- arm64 镜像只能软件模拟（TCG），性能约为硬件加速的 1/20~1/50，不可接受
- 前提：**CPU 虚拟化（VT-x / AMD-V）必须在 BIOS 中开启**

### 系统镜像瘦身（呼应「不做传感器」）

选择 `google_apis`（而非 `google_apis_playstore`）镜像可省去 Play 商店组件；
AndroidBox 亦可在创建 AVD 时通过 `hw.sensors.*` 配置项关闭陀螺仪 / 加速度计相关硬件定义，
进一步减小镜像与内存占用。

## 5. 硬件前提：VT-x 必须开启

原生模式依赖 CPU 硬件虚拟化。**若 BIOS 中 VT-x 关闭，x86_64 镜像无法运行**（或慢到不可用）。

### 检测方式

AndroidBox 在启动时检测（Windows 上可通过 `systeminfo` 的 `Virtualization` 字段，
或直接调用 `emulator -accel-check`），并在原生模式不可用时明确提示：

```
原生模式不可用：未检测到 CPU 虚拟化（VT-x）。
请在 BIOS 中开启 Intel VT-x / AMD-V 后重试。
```

不做静默降级，也不假装能用 —— 明确的失败信息比模糊的卡顿更有价值。

### 开启步骤（Windows / Intel 平台通用）

1. 重启进入 BIOS（开机连按 `Del` 或 `F2`）
2. 找到 `Intel Virtualization Technology` / `SVM Mode`（AMD 平台）
3. 设为 `Enabled`
4. 保存退出

或使用 Windows 11 的「虚拟机平台 / Hyper-V」可选功能（`wsl --install` 亦会要求此项）。

## 6. 实现要点

### 6.1 镜像与 AVD 管理

- 首次使用：调用 `sdkmanager` 下载 emulator 与 system image（约 2GB）
- 创建 AVD：`avdmanager create avd -n androidbox -k <package> -d <device>`
- 目录约定：`%USERPROFILE%\.androidbox\avd\`，与用户其他 AVD 隔离
- 支持多镜像版本（Android 13 / 14 / 15），用户可选目标系统版本

### 6.2 窗口内嵌

官方 Emulator 默认独立窗口。原生模式需要把它嵌进 AndroidBox 的设备外壳：

```
emulator -avd androidbox -no-window -gpu swiftshader_indirect -no-audio -no-boot-anim
```
配合 Emulator 的 gRPC / 屏幕流接口取帧，或使用 `-qt-hide-window` + 窗口句柄重父化（Windows 层面）。

实现上优先尝试 **窗口句柄重父化**（把 Emulator 窗口 HWND 作为子窗口挂到 Electron 窗口里），
失败时回退为「独立窗口 + 浮动面板」模式。

### 6.3 APK 安装与启动

```
adb install -r <apk>          # 复用 SDK platform-tools
adb shell am start -n <pkg>/<activity>
```
AndroidBox 已有自研的 APK 解析器（`src/apk.js`），可直接复用它解析出的包名与
启动 Activity 信息，省去额外解析。

### 6.4 通知与系统服务

原生模式下通知由真实 Android 系统提供，Emulator 窗口内可见通知栏与 Toast。
AndroidBox 侧可提供「把模拟器内的通知转发到 Windows 通知中心」的增强功能（可选）。

### 6.5 状态与错误处理

| 情况 | 处理 |
|---|---|
| VT-x 未开启 | 明确提示并给出 BIOS 指引，不启动 Emulator |
| 镜像未下载 | 提供一键下载入口与进度 |
| AVD 首次冷启动 | 展示启动阶段（内核启动 → 系统引导 → 完成） |
| 宿主不支持 GPU | 回退 `-gpu swiftshader_indirect`（软件渲染） |

## 7. 实施路线

| 阶段 | 内容 | 状态 |
|---|---|---|
| P0 | 方案设计、本文档 | ✅ 完成 |
| P1 | 虚拟化检测 + 原生模式入口 UI + 明确的不可用提示 | ✅ 完成 |
| P2 | 镜像下载与 AVD 生命周期管理 | ✅ 完成 |
| P3 | 屏幕回传 + APK 安装启动 | ✅ 完成（**实测：Android 14 桌面与原生 App 均在设备外壳内正常运行**） |
| P4 | 通知转发、设备预设与原生模式对齐 | ✅ 完成 |
| P5 | 镜像瘦身（去传感器）、性能调优、镜像一键装删 | ✅ 完成 |

### 实测结论（2026-12-08）
- **虚拟化**：本机 `emulator -accel-check` 报 `WHPX(10.0.26300) is installed and usable`，
  走 Windows Hypervisor Platform，**不需要改 BIOS**（此前"必须刷 BIOS"的判断是误判，
  原因是 Hyper-V 接管后 WMI 的 `VirtualizationFirmwareEnabled` 会失真）
- **系统镜像**：`system-images;android-34;google_apis;x86_64`（约 4.2GB）+ emulator（约 1.1GB）
- **AVD**：`androidbox`（pixel_6 设备模板）
- **实际运行**：示例 APK 经 `adb install` + `monkey` 启动，
  在真实 Android 14 系统里运行，画面实时显示在设备外壳中
- **测试**：`test/native.test.js` 22/22 PASS；端到端 e2e 25/25 PASS（网页模式未受影响）

### P4/P5 实现（2026-12-09）
- **通知转发**：轮询 `dumpsys notification --noredact`，按完整 key 去重，
  同时推送到 Windows 通知中心与设备外壳内的横幅（3.2 秒自动收起）。
  实测：adb 发通知 → 横幅正确显示标题与内容
- **设备预设对齐**：切换设备时按 `w*min(dpr,2) × h*min(dpr,2)` 调整模拟器分辨率，
  密度按 `160*dpr` 设置
- **镜像瘦身**：创建 AVD 后自动关闭 19 项传感器硬件定义（陀螺仪/加速度计/气压计等），
  呼应「不做传感器」边界；实测从 9 项开启降到 0 项
- **性能调优**：递归调度替代固定间隔，抓帧耗时与轮询等待不再叠加；
  面板实时显示 fps / 抓帧耗时 / 帧包大小；自适应间隔
- **镜像管理**：面板提供「下载镜像」「删除镜像」按钮，删除前要求停止模拟器并二次确认

### 性能实测（如实记录）
| 负载 | 抓帧耗时 | 实测帧率 |
|---|---|---|
| 空闲桌面 | ~350-450ms | 约 2 fps |
| 运行应用（模拟器忙） | ~700-1300ms | 约 1 fps |

**瓶颈在 `adb screencap` 往返开销**，与分辨率无关（实测 540×1200 / 432×960 / 360×800
耗时相近甚至反向）。这是屏幕回传方案的物理上限；若需窗口级流畅度，
须改回 HWND 方案（需要解除 C# 编译限制）。

### 实现过程中发现的坑
1. **contextBridge 回调参数不支持直接传 `Uint8Array`** —— 帧传不过去。
   改为 base64 字符串传递。
2. **`file://` 页面下 `blob:` 会被 CSP 拒绝**（origin 为 null，不匹配 `img-src`）——
   图片始终 `complete:true` 但 `naturalWidth:0`。改用 `data:` URL 即可（`data:` 在 CSP 白名单内）。
3. **PNG 帧太大**（1080×2400 约 760KB/帧）—— 用 Electron 内置
   `nativeImage.createFromBuffer(buf).toJPEG(60)` 转码，降到约 37KB/帧。
4. **模拟器分辨率要调低**（`wm size 540x1200`），否则 screencap 单次要 350ms+。
5. **`avdmanager` 会等待输入而挂起** —— 检测 AVD 改为直接看 `~/.android/avd/<name>.avd` 目录。
6. **`inspectApk` 是异步的**，包名读取要 `await`，否则永远取不到包名。

### 关于窗口内嵌
原计划的「HWND 重父化」因本机 `Add-Type`/C# 编译被安全策略拦截而无法实现，
改用 **adb screencap 屏幕回传**方案：
- 优点：零 Win32 依赖、跨平台、实现简单
- 代价：约 2~3 fps（受 screencap 耗时限制），非原生窗口级流畅
- 若未来解除编译限制，可改回 HWND 方案获得完整帧率

### P1 的最小可用形态

即便镜像尚未下载，AndroidBox 也应能：

1. 检测并展示 VT-x 状态
2. 对纯原生 APK 给出「当前为 WebView 模式，此 APK 含原生代码无法运行；原生模式尚未启用」的**明确说明**，
   而不是让用户对着空白页猜

这本身就是一次体验改进，与 P2 之后的完整能力可以渐进交付。

## 8. 验收标准（原生模式完成时）

- [ ] 任意原生 APK（含原生渲染游戏）能在设备外壳内启动并交互
- [ ] 应用内通知（Toast / NotificationManager）可见
- [ ] 应用可访问真实系统服务（文件、设置、网络、账户框架等）
- [ ] 无 VT-x 时给出明确指引，不静默失败
- [ ] 镜像可由用户在界面内一键下载与删除
- [ ] 关闭原生模式后，WebView 模式行为不受任何影响

## 9. 许可与合规

- Android Emulator 与 Android System Image：Apache-2.0 / Google 官方条款
- 系统镜像包含 AOSP 开源组件与部分 Google 专有服务（仅 `google_apis` 变体）
- AndroidBox 自身保持 MIT 许可；镜像不在仓库内分发，由用户本地下载

## 10. 讨论与贡献

原生模式涉及镜像分发、跨平台差异与性能调优，欢迎讨论：

- 在仓库 Issues 中提出场景与期望
- 认领实施路线中的某个阶段，提交 PR
- 特别欢迎「窗口内嵌」在不同 Windows / GPU 组合下的兼容性经验
