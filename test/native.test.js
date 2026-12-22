"use strict";
// 原生模式集成测试
// 覆盖：环境检测 → AVD 状态 → 截图能力 → 模拟器连接 → APK 安装启动
// 运行: node test/native.test.js   （需要已安装 Android SDK 与系统镜像）
const path = require("path");
const native = require(path.join(__dirname, "..", "src", "native.js"));

let pass = 0, fail = 0;
function check(n, c, x) { if (c) { pass++; console.log("PASS " + n); } else { fail++; console.log("FAIL " + n + (x ? " [" + x + "]" : "")); } }

(async () => {
  console.log("原生模式集成测试");
  console.log("SDK:", native.SDK || "未找到");
  console.log("");

  // 1) 环境检测
  const probe = native.probe();
  check("能探测到 SDK 路径", !!probe.sdkRoot, String(probe.sdkRoot));
  check("emulator 组件已安装", probe.components.emulator === true);
  check("系统镜像已安装", probe.components.systemImage === true);
  check("adb 已安装", probe.components.adb === true);
  check("虚拟化检测有明确结论", typeof probe.virtualization.available === "boolean");
  check("虚拟化可用时 accel 有值", probe.virtualization.available ? !!probe.virtualization.accel : true,
    JSON.stringify(probe.virtualization));
  check("缺件清单可读", Array.isArray(probe.missing));

  // 2) AVD
  check("AVD 状态可探测", typeof probe.avd.exists === "boolean", JSON.stringify(probe.avd));

  // 3) 模拟器连接状态
  const running = native.isEmulatorRunning();
  check("能判断模拟器是否在运行", typeof running === "boolean");
  console.log("  模拟器运行中:", running, native.emulatorSerial() || "-");

  if (running && process.env.PHONEBOX_DEVICE_TEST === "1") {
    const serial = await native.emulatorSerialAsync();
    check("能取到设备序列号", /^emulator-\d+$/.test(serial || ""), String(serial));

    // 4) 截图能力
    const buf = await native.captureScreen();
    check("能抓到屏幕帧", !!buf && buf.length > 1000, buf ? buf.length + " bytes" : "null");
    check("抓到的是合法 PNG", !!buf && buf[0] === 0x89 && buf[1] === 0x50);

    // 5) 包列表
    const pkgs = await native.listPackages();
    check("能列出已安装包", Array.isArray(pkgs), String(pkgs.length));

    // P4：通知解析与设备预设
    const notifs = await native.readNotifications();
    check("能解析通知栏", Array.isArray(notifs), String(notifs.length));
    check("通知带唯一 key", new Set(notifs.map(n => n.key)).size === notifs.length);
    if (notifs.length) check("通知字段完整", notifs.every(n => n.key && n.pkg && n.title));
    const prof = await native.applyDeviceProfile(540, 1200, 320);
    check("设备预设可应用", prof.ok === true, JSON.stringify(prof));

    // P5：镜像瘦身状态
    const slim = native.slimStatus();
    check("瘦身状态可读", slim.exists === true && typeof slim.off === "number", JSON.stringify(slim));
    check("传感器已全部关闭", slim.on === 0, JSON.stringify(slim));

    // 6) APK 安装 + 启动（被测 APK 由命令行参数或 RB_TEST_APK 提供，不绑定具体应用）
    const apk = process.argv[2] || process.env.RB_TEST_APK || "";
    if (apk && require("fs").existsSync(apk)) {
      const r = await native.installAndLaunch(apk);
      check("APK 安装成功", r.ok && r.installed === true, JSON.stringify(r));
      check("识别出包名", typeof r.pkg === "string" && r.pkg.length > 0, String(r.pkg));
      check("已启动应用", /已安装并启动/.test(r.msg || ""), r.msg);
    } else {
      console.log("  （跳过安装测试：未指定被测 APK，可用 node test/native.test.js <apk路径>）");
    }
  } else {
    console.log("  （跳过运行时测试：模拟器未启动或未显式启用 PHONEBOX_DEVICE_TEST）");
  }

  console.log(`\n==== ${pass}/${pass + fail} PASS, ${fail} FAIL ====`);
  process.exit(fail ? 1 : 0);

})();
