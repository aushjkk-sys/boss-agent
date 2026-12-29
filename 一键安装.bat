@echo off
setlocal EnableExtensions DisableDelayedExpansion
"%SystemRoot%\System32\chcp.com" 65001 >nul
rem Keep a blank line between UTF-8 messages. Some cmd.exe builds skip bytes on the next line.
title Boss Agent - 一键安装

set "REPO=https://gitee.com/cccrobin/boss-agent.git"
set "GIT_DIR="
set "GIT_WORK_TREE="
set "GIT_COMMON_DIR="
set "GIT_INDEX_FILE="
set "GIT_OBJECT_DIRECTORY="
set "GIT_ALTERNATE_OBJECT_DIRECTORIES="
set "GIT_EXE="
set "NODE_EXE="
set "WINGET_EXE="
set "ROOT_PUSHED="
if not defined LOCALAPPDATA goto folder_error
pushd "%LOCALAPPDATA%" || goto folder_error
set "ROOT_PUSHED=1"
set "DEST=%LOCALAPPDATA%\BossAgent"
if exist "%~dp0.git\" if exist "%~dp0src\cli.mjs" set "DEST=%~dp0."

echo [1/3] 检查 Git 和 Node.js。首次下载需要访问 Gitee。

for %%W in (winget.exe) do set "WINGET_EXE=%%~$PATH:W"
if not defined WINGET_EXE if exist "%LOCALAPPDATA%\Microsoft\WindowsApps\winget.exe" set "WINGET_EXE=%LOCALAPPDATA%\Microsoft\WindowsApps\winget.exe"
call :find_git
if not defined GIT_EXE (
    call :install "Git" Git.Git
    if errorlevel 1 goto need_git
    call :find_git
    if not defined GIT_EXE goto need_git
)
call :find_node
if not defined NODE_EXE (
    call :install "Node.js LTS" OpenJS.NodeJS.LTS
    if errorlevel 1 goto need_node
    call :find_node
    if not defined NODE_EXE goto need_node
)
for %%G in ("%GIT_EXE%") do set "PATH=%%~dpG;%PATH%"
for %%N in ("%NODE_EXE%") do set "PATH=%%~dpN;%PATH%"

if exist "%DEST%" goto existing
echo [2/3] 正在下载 Gitee 上的 Boss Agent。

echo 首次登录请使用有仓库权限的 Gitee 账号。

echo 安装位置 "%DEST%"
set "RANDOM="
set /a STAGING_TRIES=0
:choose_staging
set /a STAGING_TRIES+=1
if %STAGING_TRIES% gtr 8 goto folder_error
set "STAGING=BossAgent.install-%RANDOM%-%RANDOM%"
if exist "%STAGING%" goto choose_staging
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

set "CHECKOUT=%DEST%"
call :verify
if errorlevel 1 goto invalid

:launch
echo [3/3] 正在启动 "%DEST%\一键启动.bat"
pushd "%DEST%" || goto folder_error
call ".\一键启动.bat"
set "RESULT=%ERRORLEVEL%"
popd
popd
exit /b %RESULT%

:verify
if not exist "%CHECKOUT%\.git\" exit /b 1
if not exist "%CHECKOUT%\一键启动.bat" exit /b 1
if not exist "%CHECKOUT%\src\cli.mjs" exit /b 1
if not exist "%CHECKOUT%\package.json" exit /b 1
"%GIT_EXE%" -C "%CHECKOUT%" config --local --get remote.origin.url "^(https://gitee[.]com/|git@gitee[.]com:|ssh://git@gitee[.]com/)cccrobin/boss-agent([.]git)?/?$" >nul
if errorlevel 1 exit /b 1
"%GIT_EXE%" -C "%CHECKOUT%" ls-files --error-unmatch -- "一键启动.bat" "src/cli.mjs" "package.json" >nul
if errorlevel 1 exit /b 1
"%GIT_EXE%" -C "%CHECKOUT%" diff --quiet HEAD -- "一键启动.bat"
exit /b %ERRORLEVEL%

:find_git
for %%G in (git.exe) do set "GIT_EXE=%%~$PATH:G"
if not defined GIT_EXE if exist "%ProgramFiles%\Git\cmd\git.exe" set "GIT_EXE=%ProgramFiles%\Git\cmd\git.exe"
if not defined GIT_EXE if exist "%LOCALAPPDATA%\Programs\Git\cmd\git.exe" set "GIT_EXE=%LOCALAPPDATA%\Programs\Git\cmd\git.exe"
exit /b 0

:find_node
for %%N in (node.exe) do set "NODE_EXE=%%~$PATH:N"
if defined NODE_EXE call :check_node
if defined NODE_EXE exit /b 0
if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if defined NODE_EXE call :check_node
exit /b 0

:check_node
"%NODE_EXE%" -e "process.exit(Number(process.versions.node.split('.')[0]) >= 20 ? 0 : 1)"
if errorlevel 1 set "NODE_EXE="
exit /b 0

:install
if not defined WINGET_EXE exit /b 1
echo 缺少 %~1。按 Y 安装，按 N 退出。WinGet 可能需要确认权限。

"%SystemRoot%\System32\choice.exe" /C YN /M "Install %~1?"
if not "%ERRORLEVEL%"=="1" exit /b 1
"%WINGET_EXE%" install --id %~2 --exact --source winget
exit /b %ERRORLEVEL%

:need_git
echo 未找到可用的 Git。请安装 Git for Windows，完成后重新双击本脚本。

echo https://git-scm.com/download/win
goto failed

:need_node
echo 需要 Node.js 20 或更高版本，推荐 Node.js 24。安装后请重新双击本脚本。

echo https://nodejs.org/zh-cn/download
goto failed

:clone_error
echo 下载失败。请检查网络，确认已接受仓库邀请，并使用有权限的 Gitee 账号登录 Git。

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
echo 安装未完成。按任意键关闭此窗口。

pause >nul
exit /b 1
