@echo off
setlocal
set "DBQ_EXE="
set "DBQ_CACHE=%LOCALAPPDATA%\db-query-workbench\runtime"

rem 1) PATH (user installed DB Query standalone)
for /f "delims=" %%I in ('where db-query.exe 2^>nul') do (
  if not defined DBQ_EXE set "DBQ_EXE=%%I"
)

rem 2) Pre-extracted runtime next to the plugin folder
if not defined DBQ_EXE if exist "%~dp0..\runtime\db-query.exe" set "DBQ_EXE=%~dp0..\runtime\db-query.exe"

rem 3) Bundled zip: extract once into %LOCALAPPDATA%\db-query-workbench\runtime
if not defined DBQ_EXE if exist "%~dp0..\runtime\db-query-windows-AMD64.zip" (
  if not exist "%DBQ_CACHE%\db-query.exe" (
    powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -LiteralPath '%~dp0..\runtime\db-query-windows-AMD64.zip' -DestinationPath '%DBQ_CACHE%' -Force" >nul 2>&1
  )
  if exist "%DBQ_CACHE%\db-query.exe" set "DBQ_EXE=%DBQ_CACHE%\db-query.exe"
)

if not defined DBQ_EXE (
  echo DB Query standalone not found. >&2
  echo Expected bundled runtime\db-query-windows-AMD64.zip or db-query.exe in PATH. >&2
  exit /b 1
)
"%DBQ_EXE%" --mcp-stdio %*
exit /b %ERRORLEVEL%
