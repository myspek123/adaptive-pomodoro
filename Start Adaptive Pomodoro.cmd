@echo off
setlocal
set "POMODORO_PY=%LOCALAPPDATA%\Programs\Python\Python312\pythonw.exe"
if not exist "%POMODORO_PY%" set "POMODORO_PY=pythonw.exe"
start "" "%POMODORO_PY%" "%~dp0app.py"
