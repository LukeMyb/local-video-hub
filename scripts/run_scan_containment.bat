@echo off
setlocal enabledelayedexpansion

:: Resolve project root directory
pushd "%~dp0.."
set "BASE_DIR=%CD%"
popd

set "MEDIA_DIR=%BASE_DIR%\media"

echo ==================================================
echo   Select a library (folder) for containment scan
echo ==================================================
echo.
echo [0] ALL libraries (media)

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
set /p selection="Enter the number (leave empty to cancel): "

if "%selection%"=="" (
    echo Canceled.
    pause
    exit /b
)

if "%selection%"=="0" (
    set "TARGET_PATH=%MEDIA_DIR%"
) else (
    set "targetFolder=!folder_%selection%!"
    if "!targetFolder!"=="" (
        echo Invalid number.
        pause
        exit /b
    )
    set "TARGET_PATH=%MEDIA_DIR%\!targetFolder!"
)

echo.
cd /d "%BASE_DIR%"
call .venv\Scripts\activate
python scripts\scan_containment.py "!TARGET_PATH!"

echo.
echo Done.
pause
