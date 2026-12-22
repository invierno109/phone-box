# 手机盒子 PhoneBox —— iOS 运行时一键自动安装
# 作用：下载 vphone-windows 官方安装器并静默安装（仅运行时本体，不含 iOS 固件）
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

# 审查 P2-29：指定 PHONEBOX_IOS_VERSION 时必须查该 tag 的 release，
# 而不是拿 latest 的资产配上另一个版本号（旧逻辑会混版）。
function Get-Release {
    $headers = @{ "User-Agent" = "PhoneBox-Installer" }
    if ($env:PHONEBOX_IOS_VERSION) {
        $ver = $env:PHONEBOX_IOS_VERSION
        Write-Step "查询 $repo 发行版 $ver …"
        $api = "https://api.github.com/repos/$repo/releases/tags/$ver"
    } else {
        Write-Step "查询 $repo 最新发行版…"
        $api = "https://api.github.com/repos/$repo/releases/latest"
    }
    $rel = Invoke-RestMethod -Uri $api -Headers $headers -TimeoutSec 60
    $asset = $rel.assets | Where-Object { $_.name -like "*-setup.exe" } | Select-Object -First 1
    if (-not $asset) { throw "该发行版没有找到 setup.exe 安装器资产" }
    return @{ Url = $asset.browser_download_url; Name = $asset.name; Version = $rel.tag_name; Size = [long]$asset.size }
}

# 审查 P2-29：下载基本完整性核验——期望大小比对 + PE 头魔数 + 失败重试。
function Invoke-Download($url, $dest, $expectedSize) {
    $lastErr = $null
    for ($try = 1; $try -le 3; $try++) {
        try {
            Write-Step "下载 $([IO.Path]::GetFileName($dest))（约 80 MB，第 $try 次尝试）…"
            Invoke-WebRequest -Uri $url -OutFile $dest -TimeoutSec 900 -UseBasicParsing
            if ($expectedSize -gt 0) {
                $actual = (Get-Item $dest).Length
                if ($actual -ne $expectedSize) {
                    throw "大小不符：期望 $expectedSize 字节，实际 $actual 字节"
                }
            }
            $fs = [IO.File]::OpenRead($dest)
            try { $magic = New-Object byte[] 2; $fs.Read($magic, 0, 2) | Out-Null } finally { $fs.Close() }
            if ($magic[0] -ne 0x4D -or $magic[1] -ne 0x5A) {
                throw "文件头不是有效的 Windows 可执行文件（MZ）"
            }
            return $true
        } catch {
            $lastErr = $_
            Write-Step "下载校验失败：$($_.Exception.Message)"
            Remove-Item $dest -Force -ErrorAction SilentlyContinue
            if ($try -lt 3) { Start-Sleep -Seconds (5 * $try) }
        }
    }
    throw "下载多次失败：$($lastErr.Exception.Message)"
}

$setupPath = $installerEnv
if (-not $setupPath) {
    $info = Get-Release
    $setupPath = Join-Path $tmpDir $info.Name
    Write-Step "目标版本: $($info.Version)"
    if (Test-Path $setupPath) {
        $same = ($info.Size -gt 0 -and (Get-Item $setupPath).Length -eq $info.Size)
        if ($same) {
            Write-Step "已存在且大小匹配的本地安装器: $setupPath"
        } else {
            Invoke-Download $info.Url $setupPath $info.Size
        }
    } else {
        Invoke-Download $info.Url $setupPath $info.Size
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
