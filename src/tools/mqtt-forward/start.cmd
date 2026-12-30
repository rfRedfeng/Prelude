@echo off
setlocal
set "HOME_PY=%LocalAppData%\Programs\Python\Python313\python.exe"
if exist "%HOME_PY%" (
    "%HOME_PY%" -B "%~dp0gui.py"
) else (
    py -3.13 -B "%~dp0gui.py"
)
if errorlevel 1 pause
