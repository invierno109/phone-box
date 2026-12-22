"use strict";
// 注册/卸载 .apk 的 Windows 文件关联（让「手机盒子」出现在「打开方式」菜单）
// 用法:
//   node tools/register_apk_assoc.js install [安装目录]
//   node tools/register_apk_assoc.js uninstall
//
// 写入 HKCU（当前用户），不需要管理员权限，不影响其它用户
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const INSTALL_DIR = path.resolve(process.argv[3] || path.join(ROOT, "PhoneBox"));
const EXE = path.join(INSTALL_DIR, "手机盒子.exe");
const APP_DIR = path.join(INSTALL_DIR, "resources", "app");
const ICON = path.join(INSTALL_DIR, "resources", "app", "assets", "icon.ico");
const PROGID = "PhoneBox.Apk";
const MODE = process.argv[2] || "install";

const KEY = {
  // .apk 扩展名 → 关联到我们的 ProgID
  ext: "HKCU\\Software\\Classes\\.apk",
  extOpenWith: "HKCU\\Software\\Classes\\.apk\\OpenWithProgids",
  // ProgID 定义
  prog: `HKCU\\Software\\Classes\\${PROGID}`,
  progIcon: `HKCU\\Software\\Classes\\${PROGID}\\DefaultIcon`,
  progCmd: `HKCU\\Software\\Classes\\${PROGID}\\shell\\open\\command`,
};

function reg(args) {
  execFileSync("reg", args, { stdio: "pipe" });
}
function regQuery(key, value) {
  try {
    const out = execFileSync("reg", ["query", key, "/v", value], { stdio: "pipe" }).toString();
    return out;
  } catch { return null; }
}

function uninstall() {
  console.log("==> 移除 .apk 的「打开方式」关联");
  // 只删「自己写入的值」：值名恰好是 PhoneBox.Apk 的才删，
  // 绝不动 .apk 键里其它程序写入的默认值/关联（审查 P1-18）
  try { reg(["delete", KEY.extOpenWith, "/v", PROGID, "/f"]); console.log("    已移除 .apk\\OpenWithProgids\\" + PROGID); } catch {}
  try { reg(["delete", KEY.ext, "/v", PROGID, "/f"]); console.log("    已移除 .apk\\" + PROGID); } catch {}
  try { reg(["delete", KEY.prog, "/f"]); console.log("    已移除 ProgID " + PROGID); } catch {}
  // 仅当 .apk 扩展名键确实只剩空壳（本程序留下的空 OpenWithProgids 子键）时才删除，
  // 其它程序在 .apk 上有默认值或任何自有值时保留，避免误删别人的关联
  try {
    const top = execFileSync("reg", ["query", KEY.ext], { stdio: "pipe" }).toString();
    const lines = top.split(/\r?\n/);
    // reg query 输出：子键行以 HKEY_ 开头；值行缩进 4 空格且非 HKEY_
    const subLines = lines.filter(l => l.trim().startsWith("HKEY_"));
    const valueLines = lines.filter(l => /^\s{4}\S/.test(l) && !l.trim().startsWith("HKEY_"));
    const hasDefault = valueLines.some(l => /\(Default\)/.test(l));
    const ourValues = valueLines.some(l => l.trim().startsWith(PROGID));
    const otherValues = valueLines.some(l => !/\(Default\)/.test(l) && !l.trim().startsWith(PROGID));
    const openWithEmpty = (() => {
      try {
        const q = execFileSync("reg", ["query", KEY.extOpenWith], { stdio: "pipe" }).toString();
        return !q.split(/\r?\n/).some(l => /^\s{4}\S/.test(l));
      } catch { return true; }
    })();
    const onlyOurShells = subLines.every(s => s.trim().toLowerCase() === KEY.extOpenWith.toLowerCase());
    if (!ourValues && !hasDefault && !otherValues && onlyOurShells && (subLines.length === 0 || (subLines.length === 1 && openWithEmpty))) {
      reg(["delete", KEY.ext, "/f"]);
      console.log("    已移除空的 .apk 扩展名键");
    } else {
      console.log("    .apk 键上还有其它程序的设置，已保留");
    }
  } catch {}
  console.log("[完成] 关联已移除");
}

function install() {
  if (!fs.existsSync(EXE)) {
    console.error(`找不到 ${EXE}`);
    console.error("请先运行：node tools/build_phonebox_dir.js");
    process.exit(2);
  }
  console.log("==> 注册 .apk 的「打开方式」关联");
  console.log("    安装目录:", INSTALL_DIR);

  // 1) 扩展名 → ProgID
  reg(["add", KEY.ext, "/v", PROGID, "/t", "REG_SZ", "/d", PROGID, "/f"]);
  console.log("    .apk → " + PROGID);

  // 2) OpenWithProgids：让它出现在「打开方式 >」二级菜单里
  reg(["add", KEY.extOpenWith, "/v", PROGID, "/t", "REG_NONE", "/f"]);
  console.log("    已加入 .apk\\OpenWithProgids（出现在「打开方式」菜单）");

  // 3) ProgID 定义（显示名 + 图标）
  reg(["add", KEY.prog, "/ve", "/t", "REG_SZ", "/d", "手机盒子 PhoneBox", "/f"]);
  reg(["add", KEY.prog, "/v", "FriendlyTypeName", "/t", "REG_SZ", "/d", "手机盒子 PhoneBox", "/f"]);
  reg(["add", KEY.prog, "/v", "AppUserModelId", "/t", "REG_SZ", "/d", "PhoneBox.App", "/f"]);
  if (fs.existsSync(ICON)) {
    reg(["add", KEY.progIcon, "/ve", "/t", "REG_SZ", "/d", `${ICON},0`, "/f"]);
    console.log("    图标:", ICON);
  }
  console.log("    显示名: 手机盒子 PhoneBox");

  // 4) 打开命令：第一个位置参数是 app 目录（Electron 约定），第二个是 APK 路径
  const cmd = `"${EXE}" "${APP_DIR}" "%1"`;
  reg(["add", KEY.progCmd, "/ve", "/t", "REG_SZ", "/d", cmd, "/f"]);
  console.log("    打开命令:", cmd);

  // 5) 让资源管理器立刻感知（刷新关联缓存）
  try {
    execFileSync("ie4uinit.exe", ["-show"], { stdio: "ignore" });
  } catch {}

  console.log("\n[完成] 现在右键任意 .apk 文件 →「打开方式」→ 应能看到「手机盒子 PhoneBox」");
  console.log("提示：首次可能需要点「选择其他应用」在列表中查找，或用下面的命令直接验证：");
  console.log(`  reg query "${KEY.extOpenWith}"`);
}

if (MODE === "uninstall") uninstall();
else if (MODE === "install") install();
else { console.error("用法: node tools/register_apk_assoc.js [install|uninstall] [安装目录]"); process.exit(2); }
