@echo off
setlocal EnableExtensions DisableDelayedExpansion
"%SystemRoot%\System32\chcp.com" 65001 >nul
title Boss Agent - 本地管理台
pushd "%~dp0" || goto folder_error
if not exist "src\cli.mjs" goto incomplete
if not exist "package.json" goto incomplete

for %%N in (node.exe) do set "BOSS_NODE=%%~$PATH:N"
if not defined BOSS_NODE if exist "%ProgramFiles%\nodejs\node.exe" set "BOSS_NODE=%ProgramFiles%\nodejs\node.exe"
if not defined BOSS_NODE goto need_node
"%BOSS_NODE%" -e "process.exit(Number(process.versions.node.split('.')[0]) >= 20 ? 0 : 1)"
if errorlevel 1 goto need_node

echo 正在启动 Boss Agent，管理台就绪后会自动打开浏览器。
"%BOSS_NODE%" src\cli.mjs web --open
if errorlevel 1 goto failed
popd
exit /b 0

:need_node
echo 需要 Node.js 20 或更高版本，推荐 Node.js 24。请下载安装 Windows 版，再双击本脚本。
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
