# Windows 文件关联：让「安卓盒子」出现在 .apk 的「打开方式」里

## 效果

在资源管理器里右键任意 `.apk` 文件 → **打开方式** → 列表中出现 **安卓盒子 AndroidBox**（带品牌图标）。
选中后直接用安卓盒子打开该 APK。

## 一键安装

```bash
# 1) 构建产品目录（E:\rmf\AndroidBox，含 Electron 运行时与品牌图标）
node tools/build_androidbox_dir.js

# 2) 注册文件关联（写入 HKCU，不需要管理员权限）
node tools/register_apk_assoc.js install
```

> Windows 侧若弹出「是否允许此应用更改设备」，选「是」。

### 卸载

```bash
node tools/register_apk_assoc.js uninstall
```

或直接双击安装目录里的 `卸载文件关联.bat`。

## 关联的注册表位置

| 键 | 作用 |
|---|---|
| `HKCU\Software\Classes\.apk` | 扩展名 → ProgID 映射 |
| `HKCU\Software\Classes\.apk\OpenWithProgids` | **让它出现在「打开方式」二级菜单** |
| `HKCU\Software\Classes\AndroidBox.Apk` | ProgID 定义（显示名、AppUserModelId） |
| `HKCU\Software\Classes\AndroidBox.Apk\DefaultIcon` | 菜单里显示的图标 |
| `HKCU\Software\Classes\AndroidBox.Apk\shell\open\command` | 实际执行命令 |

打开命令形如：

```
"E:\rmf\AndroidBox\安卓盒子.exe" "E:\rmf\AndroidBox\resources\app" "%1"
```

**为什么是三个参数**：Electron 会把命令行里的**第一个位置参数当作应用目录**。
产品版采用官方推荐的 `resources/app` 布局，因此必须显式把应用目录作为第一个参数，
APK 路径作为第二个参数 —— 否则 APK 会被当成 JS 入口去执行（报 SyntaxError）。

## 注意事项

- 关联写在 **HKCU**（当前用户），不影响其它用户，也不需要管理员权限
- 若系统环境变量里存在 `ELECTRON_RUN_AS_NODE`，Electron 会退化成纯 Node 模式导致启动失败；
  正常用户环境不存在该变量
- 换安装目录后需重新执行 `install`（命令里的绝对路径会变）

## 相关命令

```bash
# 查看当前注册的命令
reg query "HKCU\Software\Classes\AndroidBox.Apk\shell\open\command"

# 直接用关联命令打开（验证用）
"E:\rmf\AndroidBox\安卓盒子.exe" "E:\rmf\AndroidBox\resources\app" "D:\path\to\app.apk"
```
