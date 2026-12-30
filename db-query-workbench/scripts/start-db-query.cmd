@echo off
setlocal
set "DBQ_EXE="
for /f "delims=" %%I in ('where db-query.exe 2^>nul') do (
  if not defined DBQ_EXE set "DBQ_EXE=%%I"
)
if not defined DBQ_EXE if exist "%~dp0..\runtime\db-query.exe" set "DBQ_EXE=%~dp0..\runtime\db-query.exe"
if not defined DBQ_EXE (
  echo DB Query standalone not found. >&2
  echo Install DB Query standalone and add its directory to PATH, or put runtime next to the plugin folder. >&2
  exit /b 1
)
"%DBQ_EXE%" --mcp-stdio %*
exit /b %ERRORLEVEL%
