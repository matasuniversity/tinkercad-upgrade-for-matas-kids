[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateSet('codex','opencode')][string]$Client,
  [string]$Root,
  [switch]$Check
)
$ErrorActionPreference = 'Stop'
$name = 'tinkercad-circuits'
$codex = Get-Command codex -ErrorAction SilentlyContinue | Select-Object -First 1
$node = Get-Command node -ErrorAction SilentlyContinue | Select-Object -First 1
$nodePath = $node.Source
$registry = Join-Path $HOME '.matas-tinkercad/install.json'
$existing = $null
if ($codex) {
  $raw = & $codex.Source mcp get $name --json 2>$null
  if ($LASTEXITCODE -eq 0) { $existing = ($raw | ConvertFrom-Json).transport }
}
if (!$Root -and $existing -and $existing.args.Count -eq 1 -and
    $existing.args[0] -match '[/\\]mcp-server[/\\]index\.cjs$' -and (Test-Path -LiteralPath $existing.args[0])) {
  $Root = Split-Path (Split-Path $existing.args[0])
  if (!$nodePath -and (Test-Path -LiteralPath $existing.command)) { $nodePath = $existing.command }
}
if (!$Root -and (Test-Path -LiteralPath $registry)) {
  $previous = Get-Content -LiteralPath $registry -Raw | ConvertFrom-Json
  if (Test-Path -LiteralPath $previous.root) { $Root = $previous.root }
  if (!$nodePath) { $nodePath = $previous.node }
}
if (!$Root) { $Root = Split-Path $PSScriptRoot }
$Root = (Resolve-Path -LiteralPath $Root).Path
$server = Join-Path $Root 'mcp-server/index.cjs'
$package = Get-Content -LiteralPath (Join-Path $Root 'package.json') -Raw | ConvertFrom-Json
if ($package.name -ne 'tinkercad-upgrade-for-matas-kids' -or !(Test-Path -LiteralPath $server)) { throw 'Invalid installation root' }
if (!$nodePath -or [int](& $nodePath -p 'parseInt(process.versions.node)') -lt 22) { throw 'Install Node.js 22+ first.' }
Write-Output "Version $($package.version) | Node $nodePath | Server $server"
Write-Output "Chrome unpacked extension folder: $(Join-Path $Root 'extension')"
if (!(Test-Path -LiteralPath (Join-Path $Root 'mcp-server/shared.cjs'))) {
  throw 'Update this existing installation from main before sharing it between agents.'
}
if ($Client -eq 'opencode') {
  $cli = (Get-Command opencode -ErrorAction SilentlyContinue | Select-Object -First 1).Source
  if (!$cli) { $cli = Join-Path $env:LOCALAPPDATA 'Programs/ai.opencode.desktop/opencode-cli.exe' }
  if (!(Test-Path -LiteralPath $cli)) { throw 'OpenCode CLI not found.' }
  if ((& $cli mcp add --help | Out-String) -notmatch '--global') { throw 'OpenCode v2 CLI required. See INSTALL.md for v1.' }
  if (!$Check) { & $cli mcp add $name --global -- $nodePath $server }
} else {
  if (!$codex) { throw 'Codex CLI not found.' }
  if (!$Check) { & $codex.Source mcp add $name -- $nodePath $server }
}
if ($Check) { return }
if ($LASTEXITCODE -ne 0) { throw 'MCP registration failed' }
New-Item -ItemType Directory -Path (Split-Path $registry) -Force | Out-Null
@{root=$Root;node=$nodePath} | ConvertTo-Json | Set-Content -LiteralPath $registry -Encoding utf8
if ($Client -eq 'opencode') {
  & $cli mcp list
} else {
  & $codex.Source mcp get $name
}
Write-Output 'Verify with circuits_list_projects in the target client.'
