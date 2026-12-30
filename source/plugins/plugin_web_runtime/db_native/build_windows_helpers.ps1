param(
    [string]$Msys2 = "D:\msys64",
    [string]$OutDir = ""
)

$ErrorActionPreference = "Stop"

$repo = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..")).Path
if ([string]::IsNullOrWhiteSpace($OutDir)) {
    $OutDir = Join-Path $PSScriptRoot "out"
}
$out = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutDir)
$cjson = Join-Path $repo "cjson"
$gcc = Join-Path $Msys2 "mingw64\bin\gcc.exe"
$gxx = Join-Path $Msys2 "mingw64\bin\g++.exe"
$mingwLib = Join-Path $Msys2 "mingw64\lib"
$include = Join-Path $Msys2 "mingw64\include"

New-Item -ItemType Directory -Path $out -Force | Out-Null

& $gcc -O2 -c (Join-Path $cjson "cJSON.c") -I $cjson -o (Join-Path $out "cJSON.o")
if ($LASTEXITCODE -ne 0) {
    throw "cJSON build failed"
}

$common = @(
    "-std=c++17", "-O2", "-shared",
    "-static-libgcc", "-static-libstdc++",
    "-finput-charset=UTF-8", "-fexec-charset=UTF-8",
    "-I", $cjson
)
$cjsonObject = Join-Path $out "cJSON.o"

& $gxx @common -I (Join-Path $include "mariadb") `
    (Join-Path $PSScriptRoot "db_helper_mysql.cpp") $cjsonObject `
    -L $mingwLib -lmariadb `
    -o (Join-Path $out "xtool_db_mysql.dll")
if ($LASTEXITCODE -ne 0) {
    throw "MySQL helper build failed"
}

& $gxx @common -I $include `
    (Join-Path $PSScriptRoot "db_helper_postgres.cpp") $cjsonObject `
    -L $mingwLib -lpq `
    -o (Join-Path $out "xtool_db_postgres.dll")
if ($LASTEXITCODE -ne 0) {
    throw "PostgreSQL helper build failed"
}

Write-Host "Built helpers in $out"
