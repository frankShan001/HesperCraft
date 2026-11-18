@echo off
rem HDC Courier build script - command line HAP build without DevEco Studio GUI
setlocal
cd /d "%~dp0.."
if not defined DEVECO_HOME set "DEVECO_HOME=C:\Program Files\Huawei\DevEco Studio"
set "DEVECO_SDK_HOME=%DEVECO_HOME%\sdk"
set "PATH=%DEVECO_HOME%\jbr\bin;%PATH%"
node scripts\package-gate.cjs "%CD%"
if errorlevel 1 exit /b 1
call "%DEVECO_HOME%\tools\hvigor\bin\hvigorw.bat" assembleHap --mode module -p product=default --no-daemon
set "BUILD_EXIT_CODE=%ERRORLEVEL%"
if not "%BUILD_EXIT_CODE%"=="0" exit /b %BUILD_EXIT_CODE%
node scripts\package-gate.cjs "%CD%" --outputs "%CD%\entry\build\default\outputs\default"
set "BUILD_EXIT_CODE=%ERRORLEVEL%"
endlocal & exit /b %BUILD_EXIT_CODE%
