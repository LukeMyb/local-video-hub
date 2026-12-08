@echo off
setlocal enabledelayedexpansion

:: Resolve project root directory
pushd "%~dp0.."
set "BASE_DIR=%CD%"
popd

set "MEDIA_DIR=%BASE_DIR%\media"
set "INBOX_DIR=%BASE_DIR%\downloads\inbox"

echo ==================================================
echo   Corrupted Video Scanner
echo   Please select a target to scan
echo ==================================================
echo.
echo [0] ALL libraries (media + downloads\inbox)
echo [A] ALL libraries (media only)
echo [I] downloads\inbox only

set index=1
for /d %%D in ("%MEDIA_DIR%\*") do (
    set "folderName=%%~nxD"
    if /I not "!folderName!"=="trash" (
        echo [!index!] !folderName!
        set "folder_!index!=%%~nxD"
        set /a index+=1
    )
)

echo.
set /p selection="Enter the number/letter (leave empty to cancel): "

if "%selection%"=="" (
    echo Canceled.
    pause
    exit /b
)

set "EXTRA_ARGS="
if "%selection%"=="0" (
    set "TARGET_PATH=%MEDIA_DIR%"
    set "EXTRA_ARGS=--include-inbox"
) else if /I "%selection%"=="A" (
    set "TARGET_PATH=%MEDIA_DIR%"
) else if /I "%selection%"=="I" (
    set "TARGET_PATH=%INBOX_DIR%"
) else (
    set "targetFolder=!folder_%selection%!"
    if "!targetFolder!"=="" (
        echo Invalid selection.
        pause
        exit /b
    )
    set "TARGET_PATH=%MEDIA_DIR%\!targetFolder!"
)

echo.
echo Select scan mode:
echo [1] Quick (fast: header + first 1s, ~1-2 min for all)
echo [2] Full  (thorough: decode all frames, ~5-15 min for all)
echo.
set /p mode_sel="Enter mode [1/2] (default=1): "

set "SCAN_MODE=quick"
if "%mode_sel%"=="2" (
    set "SCAN_MODE=full"
)

echo.
cd /d "%BASE_DIR%"
call .venv\Scripts\activate
python scripts\check_corrupted.py "!TARGET_PATH!" --mode !SCAN_MODE! !EXTRA_ARGS!

echo.
echo Done.
pause
