[CmdletBinding()]
param(
  [ValidateSet('auto','codex','opencode')][string]$Client = 'auto',
  [ValidateSet('circuits','3d')][string]$ProfileName = 'circuits',
  [string]$Root,
  [switch]$Check
)
$ErrorActionPreference = 'Stop'
$name = "tinkercad-$ProfileName"
$entryFile = if ($ProfileName -eq '3d') { 'design.cjs' } else { 'index.cjs' }
$listTool = if ($ProfileName -eq '3d') { 'design_list_projects' } else { 'circuits_list_projects' }
$registry = Join-Path $HOME '.matas-tinkercad/install.json'
$defaultRoot = Join-Path $HOME 'MATAS/tinkercad-upgrade-for-matas-kids'
$codex = (Get-Command codex -ErrorAction SilentlyContinue | Select-Object -First 1).Source
$cli = (Get-Command opencode -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (!$cli -and $env:LOCALAPPDATA) {
  $desktop = Join-Path $env:LOCALAPPDATA 'Programs/ai.opencode.desktop/opencode-cli.exe'
  if (Test-Path -LiteralPath $desktop) { $cli = $desktop }
}
if ($Client -eq 'auto') {
  $inCodex = !!($env:CODEX_THREAD_ID -or $env:CODEX_SESSION_ID)
  $inOpenCode = !!($env:OPENCODE -or $env:OPENCODE_CLIENT)
  if ($inCodex -eq $inOpenCode) { throw 'Agent: pass your own host via -Client codex or -Client opencode.' }
  $Client = if ($inCodex) { 'codex' } else { 'opencode' }
}
function Test-MatasRoot([string]$Folder) {
  if (!$Folder) { return $false }
  try {
    $pkg = Get-Content -LiteralPath (Join-Path $Folder 'package.json') -Raw | ConvertFrom-Json
    return ($pkg.name -eq 'tinkercad-upgrade-for-matas-kids' -and
      (Test-Path -LiteralPath (Join-Path $Folder 'mcp-server/index.cjs') -PathType Leaf) -and
      (Test-Path -LiteralPath (Join-Path $Folder 'extension/manifest.json') -PathType Leaf))
  } catch { return $false }
}

$alternate = if ($ProfileName -eq '3d') { 'tinkercad-circuits' } else { 'tinkercad-3d' }
foreach ($lookup in @($name,$alternate)) {
  $entries = @{}
  if ($codex) {
    $raw = & $codex mcp get $lookup --json 2>$null
    if ($LASTEXITCODE -eq 0 -and $raw) {
      $transport = ($raw | ConvertFrom-Json).transport
      $entries.codex = @($transport.command) + @($transport.args)
    }
  }
  $configDir = if ($env:XDG_CONFIG_HOME) { Join-Path $env:XDG_CONFIG_HOME 'opencode' } else { Join-Path $HOME '.config/opencode' }
  $files = @($env:OPENCODE_CONFIG)
  foreach ($dir in @($configDir, $env:OPENCODE_CONFIG_DIR)) {
    if ($dir) { $files += @((Join-Path $dir 'opencode.json'), (Join-Path $dir 'opencode.jsonc')) }
  }
  foreach ($file in ($files | Where-Object { $_ } | Select-Object -Unique)) {
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) { continue }
    $json = Get-Content -LiteralPath $file -Raw -Encoding utf8
    if (!$json.Contains($lookup)) { continue }
    try { $mcp = ($json | ConvertFrom-Json).mcp }
    catch { throw "Inspect the existing MCP entry in $file before registering. PowerShell 7 supports JSONC." }
    $entry = $mcp.servers.$lookup
    if (!$entry) { $entry = $mcp.$lookup }
    if ($entry) { $entries.opencode = @($entry.command) }
  }
  $other = if ($Client -eq 'codex') { 'opencode' } else { 'codex' }
  $mode = 'new'
  $nodePath = (Get-Command node -ErrorAction SilentlyContinue | Select-Object -First 1).Source
  foreach ($hostName in @($Client, $other)) {
    if (!$entries.ContainsKey($hostName)) { continue }
    $cmd = $entries[$hostName]
    if ($lookup -ne $name) {
      if ($cmd.Count -ne 2 -or $cmd[1] -notmatch '[/\\]mcp-server[/\\](index|design)\.cjs$') { continue }
      $folder = Split-Path (Split-Path $cmd[1])
      if (!(Test-MatasRoot $folder)) { continue }
      $Root = $folder
      $mode = 'reuse'
      break
    }
    if ($cmd.Count -ne 2 -or $cmd[1] -notmatch '[/\\]mcp-server[/\\][^/\\]+$' -or (Split-Path -Leaf $cmd[1]) -ne $entryFile) {
      throw "Unexpected existing $hostName entry. Inspect it without overwriting."
    }
    $folder = Split-Path (Split-Path $cmd[1])
    if (!(Test-MatasRoot $folder)) { throw "Repair the existing $hostName installation at $folder before proceeding." }
    if ($Root -and (Resolve-Path -LiteralPath $Root).Path -ne (Resolve-Path -LiteralPath $folder).Path) {
      throw 'Conflicting installations. No settings changed.'
    }
    $Root = $folder
    if (!$nodePath -and (Test-Path -LiteralPath $cmd[0] -PathType Leaf)) { $nodePath = $cmd[0] }
    $mode = if ($hostName -eq $Client) { 'verify' } else { 'reuse' }
    break
  }
  if ($Root) { break }
}
if (!$Root -and (Test-Path -LiteralPath $registry)) {
  $previous = Get-Content -LiteralPath $registry -Raw -Encoding utf8 | ConvertFrom-Json
  if (Test-MatasRoot $previous.root) {
    $Root = $previous.root
    if (!$nodePath) { $nodePath = $previous.node }
  }
}
if (!$Root -and (Test-MatasRoot $defaultRoot)) { $Root = $defaultRoot }
if ($Root -and $mode -eq 'new') { $mode = 'reuse' }
if (!$Root) {
  $checkout = Split-Path $PSScriptRoot
  $Root = if (Test-MatasRoot $checkout) { $checkout } else { $defaultRoot }
}
Write-Output "Client=$Client Mode=$mode Root=$Root"
if (!$nodePath -or [int](& $nodePath -p 'parseInt(process.versions.node)') -lt 22) { throw 'Install Node.js 22+ first.' }
if ($Check) { return }
if ($mode -eq 'verify') {
  Write-Output "Existing entry preserved. Verify $listTool in this client."
  return
}
if ($Client -eq 'opencode') {
  if (!$cli -or (& $cli mcp add --help | Out-String) -notmatch '--global') { throw 'OpenCode v2 CLI required. See INSTALL.md for v1.' }
} elseif (!$codex) { throw 'Codex CLI not found.' }
if ($mode -eq 'new' -and !(Test-Path -LiteralPath $Root)) {
  git clone https://github.com/matasuniversity/tinkercad-upgrade-for-matas-kids.git $Root
  if ($LASTEXITCODE -ne 0) { throw 'Clone failed.' }
}
if (!(Test-MatasRoot $Root)) { throw 'Invalid installation root. Existing files preserved.' }
$Root = (Resolve-Path -LiteralPath $Root).Path
if (!(Test-Path -LiteralPath (Join-Path $Root 'mcp-server/shared.cjs'))) {
  throw 'Update the existing server from main before sharing it between agents.'
}
$server = Join-Path $Root "mcp-server/$entryFile"
if (!(Test-Path -LiteralPath $server -PathType Leaf)) { throw 'Update the existing installation before adding this profile.' }
if ($Client -eq 'opencode') {
  & $cli mcp add $name --global -- $nodePath $server
} else {
  & $codex mcp add $name -- $nodePath $server
}
if ($LASTEXITCODE -ne 0) { throw 'MCP registration failed' }
New-Item -ItemType Directory -Path (Split-Path $registry) -Force | Out-Null
@{root=$Root;node=$nodePath} | ConvertTo-Json | Set-Content -LiteralPath $registry -Encoding utf8
if ($mode -eq 'new') { Write-Output "Chrome unpacked extension folder: $(Join-Path $Root 'extension')" }
Write-Output "Verify $listTool in the target client."
