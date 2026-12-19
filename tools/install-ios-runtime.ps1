# 手机盒子 PhoneBox —— iOS 运行时一键自动安装
# 作用：下载 vphone-windows 最新官方安装器并静默安装（仅运行时本体，不含 iOS 固件）
# 固件（约 13.5 GB）需自行制作，脚本不下载、不分发任何 Apple 文件。
# 用法：powershell -ExecutionPolicy Bypass -File tools/install-ios-runtime.ps1
# 可覆盖：PHONEBOX_IOS_INSTALLER 指定本地 setup.exe；PHONEBOX_IOS_VERSION 指定版本标签

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$repo = "atomsprout/vphone-windows"
$installerEnv = $env:PHONEBOX_IOS_INSTALLER
$tmpDir = Join-Path $env:TEMP "phonebox-ios-runtime"
New-Item -Path $tmpDir -Force | Out-Null

function Write-Step($msg) { Write-Output "[PhoneBox] $msg" }

function Get-LatestSetup {
    Write-Step "查询 $repo 最新发行版…"
    $api = "https://api.github.com/repos/$repo/releases/latest"
    $rel = Invoke-RestMethod -Uri $api -Headers @{ "User-Agent" = "PhoneBox-Installer" } -TimeoutSec 60
    $ver = if ($env:PHONEBOX_IOS_VERSION) { $env:PHONEBOX_IOS_VERSION } else { $rel.tag_name }
    Write-Step "最新版本: $ver"
    $asset = $rel.assets | Where-Object { $_.name -like "*-setup.exe" } | Select-Object -First 1
    if (-not $asset) { throw "该发行版没有找到 setup.exe 安装器资产" }
    return @{ Url = $asset.browser_download_url; Name = $asset.name; Version = $ver }
}

$setupPath = $installerEnv
if (-not $setupPath) {
    $info = Get-LatestSetup
    $setupPath = Join-Path $tmpDir $info.Name
    if (-not (Test-Path $setupPath)) {
        Write-Step "下载 $($info.Name)（约 80 MB）…"
        Invoke-WebRequest -Uri $info.Url -OutFile $setupPath -TimeoutSec 900 -UseBasicParsing
    } else {
        Write-Step "已存在本地安装器: $setupPath"
    }
} else {
    Write-Step "使用指定安装器: $setupPath"
}

if (-not (Test-Path $setupPath)) { throw "安装器不存在: $setupPath" }

Write-Step "静默安装运行时（可能需要几分钟）…"
$proc = Start-Process -FilePath $setupPath -ArgumentList @("/S", "/D=$env:LOCALAPPDATA\Programs\vphone-windows") -Wait -PassThru
Write-Step "安装器退出码: $($proc.ExitCode)"

# 验证：探测常见安装位置
$roots = @(
    (Join-Path $env:LOCALAPPDATA "Programs\vphone-windows"),
    (Join-Path $env:LOCALAPPDATA "Programs\phone-runtime"),
    (Join-Path $env:ProgramFiles "vphone-windows")
)
$ok = $false
foreach ($r in $roots) {
    if (Test-Path (Join-Path $r "vphone.cmd")) { Write-Step "运行时已就绪: $r"; $ok = $true; break }
}
if (-not $ok) {
    Write-Output "[PhoneBox] 安装完成但未在标准位置找到 vphone.cmd；请重启手机盒子，若仍显示未安装请手动选择运行时目录。"
} else {
    Write-Output "[PhoneBox] 完成。固件（约 13.5 GB）仍需自行制作；在手机盒子 iOS 面板选择固件目录即可。"
}
