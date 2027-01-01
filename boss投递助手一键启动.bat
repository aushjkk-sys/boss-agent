@echo off
setlocal EnableExtensions DisableDelayedExpansion
"%SystemRoot%\System32\chcp.com" 65001 >nul
title boss投递助手一键启动
pushd "%~dp0" || goto folder_error
if not exist "src\cli.mjs" goto incomplete
if not exist "package.json" goto incomplete

set "DEST=%~dp0."
set "BA_TOOLS=%LOCALAPPDATA%\BossAgentTools"
if not defined LOCALAPPDATA set "BA_TOOLS=%~dp0.BossAgentTools"
call :find_node
if defined NODE_EXE goto ready
if not exist ".\boss投递助手一键安装.bat" goto need_node
if defined BA_LAUNCHING goto need_node
echo 正在为当前项目检查运行工具。个人数据和项目文件会保留。

call ".\boss投递助手一键安装.bat" --tools-only
if errorlevel 1 goto failed
call :find_node
if not defined NODE_EXE goto need_node

:ready
call :find_git
if defined GIT_EXE for %%G in ("%GIT_EXE%") do set "PATH=%%~dpG;%PATH%"
if not defined GIT_EXE echo 未找到新版 Git，仍可使用管理台。如需更新，请双击「boss投递助手一键安装」。

for %%N in ("%NODE_EXE%") do set "PATH=%%~dpN;%PATH%"

echo 正在启动 Boss Agent，管理台就绪后会自动打开浏览器。

"%NODE_EXE%" src\cli.mjs web --open
if errorlevel 1 goto failed
popd
exit /b 0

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

:need_node
if defined BA_NEEDS_SQLITE echo 检测到原有的 SQLite 数据，需使用支持 SQLite 的 Node.js 24。已保留原有记录。

echo 请先双击「boss投递助手一键安装」自动准备运行工具。手动安装需要 Node.js 20.10 或更高版本，推荐使用 Node.js 24。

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
