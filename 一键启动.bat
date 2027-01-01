@echo off
setlocal EnableExtensions DisableDelayedExpansion
"%SystemRoot%\System32\chcp.com" 65001 >nul
rem Standalone installers distributed before the rename verify and call this exact path.
pushd "%~dp0" || exit /b 1
set "BA_LAUNCHER=boss投递助手一键启动.bat"
if not exist ".\%BA_LAUNCHER%" goto invalid
if not defined BA_LAUNCHING goto launch
if not defined GIT_EXE goto invalid
"%GIT_EXE%" ls-files --error-unmatch -- "%BA_LAUNCHER%" >nul
if errorlevel 1 goto invalid
"%GIT_EXE%" diff --quiet HEAD -- "%BA_LAUNCHER%"
if errorlevel 1 goto invalid

:launch
call ".\%BA_LAUNCHER%"
set "RESULT=%ERRORLEVEL%"
popd
exit /b %RESULT%

:invalid
popd
echo 启动脚本缺失或已改动，请检查项目中的「boss投递助手一键启动.bat」。

pause >nul
exit /b 1
