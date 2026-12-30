@echo off
setlocal
cd /d "%~dp0"
title Nagy Space

where node >nul 2>nul
if errorlevel 1 (
    echo Node.js is not installed. Install Node.js 20.19+ or 22.12+ and try again.
    pause
    exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
    echo npm was not found. Reinstall Node.js with npm included and try again.
    pause
    exit /b 1
)

node -e "const [major, minor] = process.versions.node.split('.').map(Number); process.exit(major === 20 && minor >= 19 || major === 22 && minor >= 12 || major > 22 ? 0 : 1)"
if errorlevel 1 (
    echo This project requires Node.js 20.19+ or 22.12+.
    pause
    exit /b 1
)

if not exist "package.json" (
    echo Error: package.json was not found in "%CD%".
    pause
    exit /b 1
)

if not exist "node_modules\.bin\tsx.cmd" (
    echo Installing project dependencies. This may take a few minutes...
    call npm.cmd install --legacy-peer-deps --no-audit --no-fund
    if errorlevel 1 (
        echo Dependency installation failed.
        pause
        exit /b 1
    )
)

set PORT=3000
:FINDPORT
powershell -NoProfile -Command "$client = New-Object System.Net.Sockets.TcpClient; try { $client.Connect('127.0.0.1', %PORT%); exit 1 } catch { exit 0 } finally { $client.Dispose() }" >nul 2>nul
if not errorlevel 1 goto PORTAVAILABLE
if %PORT% geq 65535 (
    echo No available port was found.
    pause
    exit /b 1
)
set /a PORT+=1
goto FINDPORT

:PORTAVAILABLE
echo Starting Nagy Space on port %PORT%...
start "Nagy Space Server" /min "%ComSpec%" /k "cd /d ""%~dp0"" && npm.cmd run dev -- --port=%PORT%"

set WAIT_COUNT=0
:WAITFORSERVER
powershell -NoProfile -Command "try { $response = Invoke-WebRequest -Uri 'http://127.0.0.1:%PORT%/api/health' -UseBasicParsing -TimeoutSec 2; if ($response.StatusCode -eq 200) { exit 0 } } catch { } ; exit 1" >nul 2>nul
if not errorlevel 1 goto SERVERREADY
set /a WAIT_COUNT+=1
if %WAIT_COUNT% geq 30 (
    echo The server did not start. Check the minimized server window for errors.
    pause
    exit /b 1
)
ping -n 2 127.0.0.1 >nul
goto WAITFORSERVER

:SERVERREADY
echo Opening http://localhost:%PORT%/
start "" "http://localhost:%PORT%/"
endlocal
exit /b 0
