# Install the db-query MCP stdio server into Cursor and Codex global config.
# Usage: powershell -ExecutionPolicy Bypass -File .\scripts\install-clients.ps1 [-Clients all|cursor|codex]
param(
    [ValidateSet('all', 'cursor', 'codex')]
    [string]$Clients = 'all'
)

$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path $PSScriptRoot 'start-db-query.cmd'
if (-not (Test-Path -LiteralPath $scriptPath)) {
    throw "Cannot find launcher: $scriptPath"
}

function Ensure-Runtime {
    $zip = Join-Path (Split-Path -Parent $PSScriptRoot) 'runtime\db-query-windows-AMD64.zip'
    $target = Join-Path $env:LOCALAPPDATA 'db-query-workbench\runtime'
    $exe = Join-Path $target 'db-query.exe'
    if (Get-Command db-query.exe -ErrorAction SilentlyContinue) { return }
    if (Test-Path -LiteralPath $exe) { return }
    if (-not (Test-Path -LiteralPath $zip)) {
        Write-Warning "Bundled runtime zip not found: $zip"
        return
    }
    New-Item -ItemType Directory -Path $target -Force | Out-Null
    Write-Host "Extracting bundled DB Query runtime to $target ..."
    Expand-Archive -LiteralPath $zip -DestinationPath $target -Force
    Write-Host "Runtime ready: $exe"
}

function Install-Cursor {
    $cfgPath = Join-Path $env:USERPROFILE '.cursor\mcp.json'
    $dir = Split-Path -Parent $cfgPath
    if (-not (Test-Path -LiteralPath $dir)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }
    if (Test-Path -LiteralPath $cfgPath) {
        $raw = Get-Content -LiteralPath $cfgPath -Raw -Encoding UTF8
        if (-not $raw.Trim()) { $raw = '{"mcpServers":{}}' }
        $cfg = $raw | ConvertFrom-Json
    } else {
        $cfg = [pscustomobject]@{ mcpServers = [pscustomobject]@{} }
    }
    if (-not $cfg.PSObject.Properties['mcpServers']) {
        $cfg | Add-Member -NotePropertyName 'mcpServers' -NotePropertyValue ([pscustomobject]@{})
    }
    if ($cfg.mcpServers.PSObject.Properties['db-query']) {
        Write-Host "[cursor] 'db-query' already configured, skipped: $cfgPath"
        return
    }
    $entry = [ordered]@{
        type    = 'stdio'
        command = 'cmd.exe'
        args    = @('/c', $scriptPath)
    }
    $cfg.mcpServers | Add-Member -NotePropertyName 'db-query' -NotePropertyValue $entry
    $json = $cfg | ConvertTo-Json -Depth 20
    [System.IO.File]::WriteAllText($cfgPath, $json + "`n", (New-Object System.Text.UTF8Encoding($false)))
    Write-Host "[cursor] added 'db-query' to $cfgPath"
}

function Install-Codex {
    $cfgPath = Join-Path $env:USERPROFILE '.codex\config.toml'
    $dir = Split-Path -Parent $cfgPath
    if (-not (Test-Path -LiteralPath $dir)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }
    if (Test-Path -LiteralPath $cfgPath) {
        $existing = Get-Content -LiteralPath $cfgPath -Raw -Encoding UTF8
        if ($existing -match '(?m)^\s*\[mcp_servers\.db-query\]') {
            Write-Host "[codex] 'db-query' already configured, skipped: $cfgPath"
            return
        }
    } else {
        $existing = ''
    }
    $literal = $scriptPath.Replace("'", "''")
    $block = "`n# Added by db-query-workbench`n[mcp_servers.db-query]`ncommand = `"cmd.exe`"`nargs = ['/c', '$literal']`n"
    [System.IO.File]::AppendAllText($cfgPath, $block, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host "[codex] added 'db-query' to $cfgPath"
}

Ensure-Runtime
if ($Clients -eq 'all' -or $Clients -eq 'cursor') { Install-Cursor }
if ($Clients -eq 'all' -or $Clients -eq 'codex') { Install-Codex }
Write-Host "Launcher: $scriptPath"
Write-Host "Restart Cursor / Codex to load the new MCP server."
