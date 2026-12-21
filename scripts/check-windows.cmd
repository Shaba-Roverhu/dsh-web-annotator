@echo off
setlocal EnableExtensions DisableDelayedExpansion
node.exe -e "if (parseInt(process.versions.node, 10) < 22) process.exit(1)" >nul 2>&1 || (
    echo Install Node.js 22 or later with npm and reopen the terminal. >&2
    exit /b 1
)

pushd "%~dp0.." || exit /b 1
call npm.cmd run check
set "result=%errorlevel%"
popd
exit /b %result%
