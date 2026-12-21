@echo off
setlocal EnableExtensions DisableDelayedExpansion
node.exe -e "if (parseInt(process.versions.node, 10) < 22) process.exit(1)" >nul 2>&1 || (
    echo Install Node.js 22 or later and reopen the terminal. >&2
    exit /b 1
)

echo Paste the full URL below into the DSH sidebar browser.
echo Press Ctrl+C to stop. The server closes after 15 minutes.
node.exe "%~dp0fixture.mjs"
exit /b %errorlevel%
