@echo off
setlocal EnableExtensions DisableDelayedExpansion
"%SystemRoot%\System32\chcp.com" 65001 >nul
rem Keep a blank line between UTF-8 messages. Some cmd.exe builds skip bytes on the next line.
title boss投递助手一键安装

set "REPO=https://gitee.com/cccrobin/boss-agent.git"
set "GIT_DIR="
set "GIT_WORK_TREE="
set "GIT_COMMON_DIR="
set "GIT_INDEX_FILE="
set "GIT_OBJECT_DIRECTORY="
set "GIT_ALTERNATE_OBJECT_DIRECTORIES="
set "GIT_EXE="
set "BA_OLD_GIT="
set "NODE_EXE="
set "WINGET_EXE="
set "ROOT_PUSHED="
set "BA_TOOLS_ONLY="
if /i "%~1"=="--tools-only" set "BA_TOOLS_ONLY=1"
if not defined LOCALAPPDATA goto folder_error
pushd "%LOCALAPPDATA%" || goto folder_error
set "ROOT_PUSHED=1"
set "DEST=%LOCALAPPDATA%\BossAgent"
if exist "%~dp0.git\" if exist "%~dp0src\cli.mjs" set "DEST=%~dp0."
if defined BA_TOOLS_ONLY set "DEST=%~dp0."

echo [1/3] 正在检查这台电脑。请保持窗口打开，完成后会自动打开浏览器。

set "BA_TOOLS=%LOCALAPPDATA%\BossAgentTools"
set "BA_PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
set "BA_CURL=%SystemRoot%\System32\curl.exe"
set "BA_ARCH=%PROCESSOR_ARCHITECTURE%"
if defined PROCESSOR_ARCHITEW6432 set "BA_ARCH=%PROCESSOR_ARCHITEW6432%"
for %%W in (winget.exe) do set "WINGET_EXE=%%~$PATH:W"
if not defined WINGET_EXE if exist "%LOCALAPPDATA%\Microsoft\WindowsApps\winget.exe" set "WINGET_EXE=%LOCALAPPDATA%\Microsoft\WindowsApps\winget.exe"
call :find_git
call :find_node
if defined BA_NEEDS_SQLITE if not defined NODE_EXE echo 检测到本机已有 SQLite 数据，需要支持 SQLite 的 Node.js 24。将保留已有记录。

if defined GIT_EXE if defined NODE_EXE goto tools_ready
if defined BA_OLD_GIT if not defined GIT_EXE echo 电脑上的 Git 版本较旧，旧版管理台需要 Git 2.29 或更高版本才能更新。

if /i not "%BA_ARCH%"=="AMD64" if /i not "%BA_ARCH%"=="ARM64" goto system_tools
if not exist "%BA_PS%" goto system_tools
if not exist "%BA_CURL%" goto system_tools

echo 需要从国内下载以下工具，只供 Boss Agent 使用，保留电脑原有的软件。

if not defined GIT_EXE echo   - Git     约 50 MB，用来下载和更新软件

if not defined NODE_EXE echo   - Node.js 约 36 MB，用来打开管理台

echo 按一下键盘上的 Y 继续，不用按回车。按 N 取消。

"%SystemRoot%\System32\choice.exe" /C YN
if not "%ERRORLEVEL%"=="1" goto cancelled
if not defined GIT_EXE call :portable_git
if not defined NODE_EXE call :portable_node
if not defined GIT_EXE call :find_git
if not defined NODE_EXE call :find_node
if defined GIT_EXE if defined NODE_EXE goto tools_ready
echo 自动准备没有完成。可以先检查网络，再双击本文件重试，已下载的部分会尽量保留。

:system_tools
if defined BA_TOOLS_ONLY if not defined NODE_EXE goto need_node
if defined BA_TOOLS_ONLY if not defined GIT_EXE goto need_git
if not defined GIT_EXE (
    call :install "Git" Git.Git
    if errorlevel 2 goto cancelled
    if errorlevel 1 goto need_git
    call :find_git
    if not defined GIT_EXE goto need_git
)
if not defined NODE_EXE (
    call :install "Node.js LTS" OpenJS.NodeJS.LTS
    if errorlevel 2 goto cancelled
    if errorlevel 1 goto need_node
    call :find_node
    if not defined NODE_EXE goto need_node
)
:tools_ready
if defined BA_TOOLS_ONLY (
    popd
    exit /b 0
)
for %%N in ("%NODE_EXE%") do set "PATH=%%~dpN;%PATH%"
for %%G in ("%GIT_EXE%") do set "PATH=%%~dpG;%PATH%"

if exist "%DEST%" goto existing
echo [2/3] 正在下载 Boss Agent。完成后会自动打开，请不要关闭窗口。

echo 安装位置 "%DEST%"
set "RANDOM="
set /a STAGING_TRIES=0
:choose_staging
set /a STAGING_TRIES+=1
if %STAGING_TRIES% gtr 8 goto folder_error
set "STAGING=BossAgent.install-%RANDOM%-%RANDOM%"
if exist "%STAGING%" goto choose_staging
set "GIT_TERMINAL_PROMPT=0"
set "GCM_INTERACTIVE=never"
"%GIT_EXE%" clone --branch master -- "%REPO%" "%STAGING%"
if errorlevel 1 goto clone_error
set "CHECKOUT=%LOCALAPPDATA%\%STAGING%"
call :verify
if errorlevel 1 goto invalid
ren "%STAGING%" "BossAgent"
if errorlevel 1 goto folder_error
goto launch

:existing
echo [2/3] 检查已安装的项目，保留当前版本和本地改动。

if defined BA_OLD_GIT echo 已选用兼容的 Git。如果管理台仍提示无法核对工作区，请关闭旧管理台的黑色窗口，再双击本文件。

set "CHECKOUT=%DEST%"
call :verify
if errorlevel 1 goto invalid

:launch
echo [3/3] 正在打开管理台。下次使用时，双击同一个文件即可。

pushd "%DEST%" || goto folder_error
set "BA_LAUNCHING=1"
call ".\%BA_LAUNCHER%"
set "RESULT=%ERRORLEVEL%"
popd
popd
exit /b %RESULT%

:verify
if not exist "%CHECKOUT%\.git\" exit /b 1
if not exist "%CHECKOUT%\src\cli.mjs" exit /b 1
if not exist "%CHECKOUT%\package.json" exit /b 1
"%GIT_EXE%" -C "%CHECKOUT%" config --local --get remote.origin.url "^(https://gitee[.]com/|git@gitee[.]com:|ssh://git@gitee[.]com/)cccrobin/boss-agent([.]git)?/?$" >nul
if errorlevel 1 exit /b 1
set "BA_LAUNCHER=boss投递助手一键启动.bat"
if exist "%CHECKOUT%\%BA_LAUNCHER%" goto verify_launcher
rem Only older checkouts may lack the new launcher. Never hide its deletion.
"%GIT_EXE%" -C "%CHECKOUT%" cat-file -e "HEAD:%BA_LAUNCHER%" 2>nul
if not errorlevel 1 exit /b 1
set "BA_LAUNCHER=一键启动.bat"

:verify_launcher
if not exist "%CHECKOUT%\%BA_LAUNCHER%" exit /b 1
"%GIT_EXE%" -C "%CHECKOUT%" ls-files --error-unmatch -- "%BA_LAUNCHER%" "src/cli.mjs" "package.json" >nul
if errorlevel 1 exit /b 1
"%GIT_EXE%" -C "%CHECKOUT%" diff --quiet HEAD -- "%BA_LAUNCHER%"
exit /b %ERRORLEVEL%

:find_git
set "GIT_EXE="
for %%G in ("%BA_TOOLS%\git-repair\cmd\git.exe" "%BA_TOOLS%\git\cmd\git.exe") do (
    if exist "%%~G" (
        set "GIT_EXE=%%~G"
        call :check_git
        if defined GIT_EXE exit /b 0
    )
)
for %%G in (git.exe) do set "GIT_EXE=%%~$PATH:G"
if defined GIT_EXE call :check_git
if defined GIT_EXE exit /b 0
for %%G in ("%ProgramFiles%\Git\cmd\git.exe" "%LOCALAPPDATA%\Programs\Git\cmd\git.exe") do (
    if exist "%%~G" (
        set "GIT_EXE=%%~G"
        call :check_git
        if defined GIT_EXE exit /b 0
    )
)
exit /b 0

:check_git
rem Existing management consoles use fetch --no-write-fetch-head (Git 2.29+).
rem Keep paths containing spaces, ampersands or parentheses out of the nested cmd.
set "BA_GIT_OK="
for %%G in ("%GIT_EXE%") do pushd "%%~dpG" || goto unusable_git
for /f "tokens=3,4 delims=. " %%A in ('.\git.exe --version 2^>nul') do (
    if %%A GTR 2 set "BA_GIT_OK=1"
    if %%A EQU 2 if %%B GEQ 29 set "BA_GIT_OK=1"
)
popd
if defined BA_GIT_OK exit /b 0
:unusable_git
set "BA_OLD_GIT=1"
set "GIT_EXE="
exit /b 0

:find_node
set "NODE_EXE="
set "BA_JSON_NODE="
set "BA_NEEDS_SQLITE="
for %%N in ("%BA_TOOLS%\node-repair\node.exe" "%BA_TOOLS%\node\node.exe") do (
    if exist "%%~N" (
        set "NODE_EXE=%%~N"
        call :check_node
        if defined NODE_EXE exit /b 0
    )
)
for %%N in (node.exe) do set "NODE_EXE=%%~$PATH:N"
if defined NODE_EXE call :check_node
if defined NODE_EXE exit /b 0
if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if defined NODE_EXE call :check_node
if not defined NODE_EXE if not defined BA_NEEDS_SQLITE set "NODE_EXE=%BA_JSON_NODE%"
exit /b 0

:check_node
rem Never open a migrated profile through an older JSON-only runtime.
"%NODE_EXE%" --no-warnings -e "const p=require('path'),f=require('fs'),e=process.env; if(Number(process.versions.node.split('.')[0])<20 || !(typeof WebSocket==='function' || process.allowedNodeEnvironmentFlags.has('--experimental-websocket'))) process.exit(1); if(process.getBuiltinModule?.('node:sqlite')?.DatabaseSync) process.exit(0); const db=p.resolve(e.DEST,e.BOSS_JOB_HOME||p.join(require('os').homedir(),'.dsh-boss-job'),'boss-agent.sqlite'); process.exit(f.existsSync(db)||f.existsSync(db+'.ready')?3:2)" 2>nul
set "BA_PROBE=%ERRORLEVEL%"
if "%BA_PROBE%"=="0" exit /b 0
if "%BA_PROBE%"=="2" if not defined BA_JSON_NODE set "BA_JSON_NODE=%NODE_EXE%"
if "%BA_PROBE%"=="3" set "BA_NEEDS_SQLITE=1"
set "NODE_EXE="
exit /b 0

:portable_git
rem Pin the official git-for-windows/git release asset digests, independent of both mirrors.
set "BA_NAME=git"
set "BA_PACKAGE=MinGit-2.56.1.2-64-bit.zip"
set "BA_SIZE=52686313"
set "BA_HASH=e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28"
if /i "%BA_ARCH%"=="ARM64" (
    set "BA_PACKAGE=MinGit-2.56.1.2-arm64.zip"
    set "BA_SIZE=50605000"
    set "BA_HASH=84ae1d8b39131a6ad363004a3681cc9fa7490ce8eb82bc4f956fa047a2701caf"
)
set "BA_FIRST=https://mirrors.huaweicloud.com/git-for-windows/v2.56.1.windows.2/"
set "BA_SECOND=https://mirrors.tuna.tsinghua.edu.cn/github-release/git-for-windows/git/LatestRelease/"
goto portable

:portable_node
rem https://nodejs.org/dist/v24.24.0/SHASUMS256.txt
set "BA_NAME=node"
set "BA_PACKAGE=node-v24.24.0-win-x64.zip"
set "BA_SIZE=37858374"
set "BA_HASH=97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc"
if /i "%BA_ARCH%"=="ARM64" (
    set "BA_PACKAGE=node-v24.24.0-win-arm64.zip"
    set "BA_SIZE=33985219"
    set "BA_HASH=e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f"
)
set "BA_FIRST=https://mirrors.tuna.tsinghua.edu.cn/nodejs-release/v24.24.0/"
set "BA_SECOND=https://registry.npmmirror.com/-/binary/node/v24.24.0/"
goto portable

:portable
rem Keep the downloaded BAT self-contained. Paths are data, never PowerShell source.
"%BA_PS%" -NoLogo -NoProfile -NonInteractive -Command ^
    "$ErrorActionPreference='Stop'; $lock=$null; $stage=$null; $stream=$null;" ^
    "try {" ^
    "  $root=[IO.Directory]::CreateDirectory($env:BA_TOOLS).FullName; $dest=Join-Path $root $env:BA_NAME;" ^
    "  $zip=Join-Path $root ($env:BA_PACKAGE+'.part'); $size=[long]$env:BA_SIZE;" ^
    "  try { $lock=[IO.File]::Open((Join-Path $root 'install.lock'),'OpenOrCreate','ReadWrite','None') }" ^
    "  catch { throw '请关闭其他安装窗口，并确认当前账户可以保存文件。' }" ^
    "  if (Test-Path -LiteralPath $dest) { $dest+='-repair'; Write-Host '已有的工具会保留，正在准备独立的修复副本。' }" ^
    "  if (Test-Path -LiteralPath $dest) { throw ('两个工具目录均已存在，已保留原文件。请检查 '+$dest) }" ^
    "  foreach ($mirror in @($env:BA_FIRST,$env:BA_SECOND)) {" ^
    "    $url=$mirror+$env:BA_PACKAGE; $file=[IO.FileInfo]::new($zip);" ^
    "    if ($file.Exists -and $file.Length -gt $size) { $file.Delete(); $file.Refresh() }" ^
    "    if (!$file.Exists -or $file.Length -lt $size) {" ^
    "      if ($mirror -eq $env:BA_SECOND) { Write-Host '第一个下载地址暂时不可用，正在自动换一个地址。' }" ^
    "      Write-Host ('正在下载 '+$env:BA_NAME+'，请稍候。下载地址 '+([uri]$url).Host);" ^
    "      $options=@('-q','--fail','--location','--progress-bar','--proto','=https','--proto-redir','=https','--connect-timeout','5','--max-time','300','--speed-limit','65536','--speed-time','12','--max-filesize',$env:BA_SIZE,'--continue-at','-','--output',$zip);" ^
    "      for ($try=0;$try -lt 2;$try++) {" ^
    "        & $env:BA_CURL @options $url; $file.Refresh();" ^
    "        if ($LASTEXITCODE -notin 33,36 -or !$file.Exists) { break }; $file.Delete()" ^
    "      }" ^
    "      if (!$file.Exists -or $file.Length -lt $size) { continue }" ^
    "    }" ^
    "    $stream=[IO.File]::OpenRead($zip);" ^
    "    if ($stream.Length -eq $size -and (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash -eq $env:BA_HASH) { break }" ^
    "    $stream.Dispose(); $stream=$null;" ^
    "    Write-Host '文件校验失败，已丢弃，不会运行。'; $file.Delete();" ^
    "  }" ^
    "  if (!$stream) { throw '下载未完成，请检查网络。' }" ^
    "  Write-Host ('正在解压 '+$env:BA_NAME+'，请不要关闭窗口。'); Add-Type -AssemblyName System.IO.Compression.FileSystem;" ^
    "  $stage=Join-Path $root ([guid]::NewGuid().ToString('N')); $exe='cmd\git.exe';" ^
    "  if ($env:BA_NAME -eq 'node') {" ^
    "    $exe='node.exe'; $prefix=[IO.Path]::GetFileNameWithoutExtension($env:BA_PACKAGE)+'/';" ^
    "    [void][IO.Directory]::CreateDirectory($stage); $archive=[IO.Compression.ZipFile]::OpenRead($zip);" ^
    "    try { foreach ($item in @('node.exe','LICENSE')) { [IO.Compression.ZipFileExtensions]::ExtractToFile($archive.GetEntry($prefix+$item),(Join-Path $stage $item)) } } finally { $archive.Dispose() }" ^
    "  } else { [IO.Compression.ZipFile]::ExtractToDirectory($zip,$stage) }" ^
    "  $stream.Dispose(); $stream=$null;" ^
    "  if (![IO.File]::Exists((Join-Path $stage $exe))) { throw '解压后找不到所需文件。' }" ^
    "  [IO.Directory]::Move($stage,$dest); [IO.File]::Delete($zip); Write-Host ($env:BA_NAME+' 已准备好。');" ^
    "} catch { Write-Host ($env:BA_NAME+' 准备失败。'+$_.Exception.Message); exit 1 }" ^
    "finally { if ($stream) { $stream.Dispose() }; if ($lock) { $lock.Dispose() }; if ($stage -and [IO.Directory]::Exists($stage) -and [IO.Path]::GetDirectoryName($stage) -eq $root) { Remove-Item -LiteralPath $stage -Recurse -Force } }"
exit /b %ERRORLEVEL%

:install
if not defined WINGET_EXE exit /b 1
echo 备用方式会通过 Windows 把 %~1 安装到电脑上，可能较慢，也可能需要管理员确认。

echo 按 Y 安装，按 N 退出，稍后可重新双击本文件。

"%SystemRoot%\System32\choice.exe" /C YN
if not "%ERRORLEVEL%"=="1" exit /b 2
"%WINGET_EXE%" install --id %~2 --exact --source winget
if not "%ERRORLEVEL%"=="0" exit /b 1
exit /b 0

:cancelled
echo 已取消。以后重新双击本文件即可继续。

if defined ROOT_PUSHED popd
exit /b 1

:need_git
echo 需要 Git 2.29 或更高版本。可以换个网络后再双击本文件，也可以从下面的网址手动安装。

echo https://git-scm.com/download/win
goto failed

:need_node
echo 还缺少运行工具 Node.js。可以重新双击本文件，或从下面的网址安装 Node.js 24。

echo https://nodejs.org/zh-cn/download
goto failed

:clone_error
echo 下载失败。请检查网络连接，并确认下方仓库地址可以访问。

echo 仓库地址 %REPO%

echo 处理后重新双击本脚本即可重试。

goto failed

:invalid
echo 此目录不是指定的 Gitee 仓库、项目文件不完整或启动脚本已改动。

echo 未覆盖或运行其中的文件。请先检查并保留自己的文件，再重试。

echo 目录 "%CHECKOUT%"
goto failed

:folder_error
echo 无法创建或打开安装目录。请检查当前用户的本地应用数据目录权限，或等待另一安装窗口完成后重试。

:failed
if defined ROOT_PUSHED popd
echo.
echo 不知道怎么处理时，请把这个窗口截图发给提供安装文件的人。

echo 安装未完成。按任意键关闭此窗口。

pause >nul
exit /b 1
