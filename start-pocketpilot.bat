@echo off
setlocal
cd /d "%~dp0"

set "PP_PYTHON="
py -c "import http.server" >nul 2>&1 && set "PP_PYTHON=py"
if not defined PP_PYTHON (
  python -c "import http.server" >nul 2>&1 && set "PP_PYTHON=python"
)
if defined PP_PYTHON goto start
echo Python 3 was not found.
echo Install Python 3 from python.org and try again.
pause
exit /b 1

:start
node scripts/build.mjs
if errorlevel 1 exit /b 1
echo Starting PocketPilot on this computer...
echo Keep this window open while you use the app.
echo To stop the local server, press Ctrl+C in this window.
start "" cmd /c "timeout /t 2 /nobreak >nul & start http://127.0.0.1:8765"
%PP_PYTHON% -m http.server 8765 --bind 127.0.0.1 --directory dist
pause
