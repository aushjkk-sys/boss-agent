@echo off
setlocal EnableExtensions DisableDelayedExpansion
"%SystemRoot%\System32\chcp.com" 65001 >nul
title Boss Agent - 本地管理台
pushd "%~dp0" || goto folder_error
if not exist "src\cli.mjs" goto incomplete
if not exist "package.json" goto incomplete

rem Use the same tools as the installer, including when this launcher is opened directly.
for %%G in (git.exe) do set "BOSS_GIT=%%~$PATH:G"
if not defined BOSS_GIT if exist "%ProgramFiles%\Git\cmd\git.exe" set "BOSS_GIT=%ProgramFiles%\Git\cmd\git.exe"
if not defined BOSS_GIT if defined LOCALAPPDATA if exist "%LOCALAPPDATA%\Programs\Git\cmd\git.exe" set "BOSS_GIT=%LOCALAPPDATA%\Programs\Git\cmd\git.exe"
if not defined BOSS_GIT if defined LOCALAPPDATA if exist "%LOCALAPPDATA%\BossAgentTools\git\cmd\git.exe" set "BOSS_GIT=%LOCALAPPDATA%\BossAgentTools\git\cmd\git.exe"
if defined BOSS_GIT for %%G in ("%BOSS_GIT%") do set "PATH=%%~dpG;%PATH%"

for %%N in (node.exe) do set "BOSS_NODE=%%~$PATH:N"
if defined BOSS_NODE call :check_node
if defined BOSS_NODE goto ready
if exist "%ProgramFiles%\nodejs\node.exe" set "BOSS_NODE=%ProgramFiles%\nodejs\node.exe"
if defined BOSS_NODE call :check_node
if defined BOSS_NODE goto ready
if defined LOCALAPPDATA if exist "%LOCALAPPDATA%\BossAgentTools\node\node.exe" set "BOSS_NODE=%LOCALAPPDATA%\BossAgentTools\node\node.exe"
if defined BOSS_NODE call :check_node
if not defined BOSS_NODE goto need_node
:ready
for %%N in ("%BOSS_NODE%") do set "PATH=%%~dpN;%PATH%"

echo 正在启动 Boss Agent，管理台就绪后会自动打开浏览器。

"%BOSS_NODE%" src\cli.mjs web --open
if errorlevel 1 goto failed
popd
exit /b 0

:check_node
"%BOSS_NODE%" -e "process.exit(Number(process.versions.node.split('.')[0]) >= 20 && (typeof WebSocket === 'function' || process.allowedNodeEnvironmentFlags.has('--experimental-websocket')) ? 0 : 1)"
if errorlevel 1 set "BOSS_NODE="
exit /b 0

:need_node
echo 请先双击「一键安装」自动准备运行工具。手动安装需要 Node.js 20.10 或更高版本，推荐使用 Node.js 24。

echo https://nodejs.org/zh-cn/download
goto failed

:incomplete
echo 项目文件不完整。请先解压整个项目，再从含有 src 和 package.json 的文件夹双击本脚本。
goto failed

:folder_error
echo 无法进入项目文件夹。请检查文件夹位置和访问权限。
goto wait_for_key

:failed
popd
:wait_for_key
echo.
echo 启动未完成。请查看上面的提示，按任意键关闭此窗口。
pause >nul
exit /b 1
