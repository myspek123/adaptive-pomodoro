@echo off
rem Serves the web version on this PC only and opens it in Chrome.
start "Adaptive Pomodoro web" /min py -m http.server 8791 --bind 127.0.0.1 --directory "%~dp0web"
timeout /t 2 >nul
start "" "C:\Program Files\Google\Chrome\Application\chrome.exe" http://127.0.0.1:8791/
