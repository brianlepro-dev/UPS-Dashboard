@echo off
REM =====================================================================
REM  Blueair UPS - CHECK A MONTH
REM
REM  Double-click. It asks which month, runs the read-only check, shows
REM  the answer, and leaves a copy in a text file you can send to Claude.
REM
REM  Read-only: this NEVER writes to the database.
REM  PATCHED 11.05.2026: path quoted so a folder name with "&" (Monthly P&L) prints.
REM
REM  Put this file in the same folder as ups_check.py and full.db.
REM =====================================================================
setlocal
set "HERE=%~dp0"
if "%HERE:~-1%"=="\" set "HERE=%HERE:~0,-1%"
cd /d "%HERE%"

set "PERIOD="
set /p "PERIOD=Which month? (YYYY-MM, or press Enter for 2026-09): "
if "%PERIOD%"=="" set "PERIOD=2026-09"

set "OUT=%HERE%\ups_check_%PERIOD%.txt"

echo.
echo  Checking %PERIOD% ...
echo.

python "%HERE%\ups_check.py" --db "%HERE%\full.db" --period %PERIOD% > "%OUT%" 2>&1
set "RC=%ERRORLEVEL%"

type "%OUT%"

echo.
echo  ---------------------------------------------------------------
echo   Saved to: "%OUT%"
echo   It is opening in Notepad now - drag that file into Claude,
echo   or select all (Ctrl+A), copy (Ctrl+C) and paste.
echo  ---------------------------------------------------------------
echo.

start "" notepad "%OUT%"

if not "%RC%"=="0" (
  echo  *** The check did not run cleanly. Send Claude the text above. ***
  echo.
)

pause
