@echo off
rem Starts Tor Browser with WebDriver BiDi remote control on 127.0.0.1 for the brauser-mcp "tor" server.
rem Usage: tor-mcp.cmd [Tor Browser folder] [port]   (defaults: %TOR_BROWSER% or D:\temp\tor, 9227)
rem Close a normally started Tor Browser first: a second start only opens a window in it, without remote control.
setlocal
set "TB=%~1"
if "%TB%"=="" set "TB=%TOR_BROWSER%"
if "%TB%"=="" set "TB=D:\temp\tor"
set "PORT=%~2"
if "%PORT%"=="" set "PORT=9227"
if not exist "%TB%\Browser\firefox.exe" (
  echo Tor Browser not found: %TB%\Browser\firefox.exe
  exit /b 1
)
start "" /D "%TB%" "%TB%\Browser\firefox.exe" --remote-debugging-port=%PORT%
