# Import from your computer on a Windows PC (server/computerimport.ts): the shared part of the scan and the read.
# Windows PowerShell 5.1 and PowerShell 7 alike. Reads files only; never runs Claude's servers.
$TAB = [char]9
function P($k, $v) { Write-Output ($k + $TAB + ((($v | Out-String) -replace '[\r\n\t]+', ' ').Trim())) }
# A JSON file as dictionaries, or $null. 5.1's ConvertFrom-Json stops at 2 MB (~/.claude.json grows larger), so there
# the .NET serializer reads it without that limit.
function J($f) {
  if (-not $f -or -not (Test-Path -LiteralPath $f -PathType Leaf)) { return $null }
  try {
    $t = [IO.File]::ReadAllText($f)
    if ($PSVersionTable.PSVersion.Major -ge 6) { return (ConvertFrom-Json -InputObject $t -AsHashtable) }
    Add-Type -AssemblyName System.Web.Extensions
    $s = New-Object System.Web.Script.Serialization.JavaScriptSerializer
    $s.MaxJsonLength = [int]::MaxValue
    return $s.DeserializeObject($t)
  } catch { return $null }
}
# The home folder as Claude Code and git see it (USERPROFILE). Windows PowerShell's $HOME can be another folder on a
# managed PC (HOMEDRIVE/HOMEPATH on a network drive).
$UH = if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }
# Claude Code's folder: CLAUDE_CONFIG_DIR when set (the desktop app leaves it out of the commands it runs, so also the
# person's own setting in Windows), else ~/.claude.
$ccd = $env:CLAUDE_CONFIG_DIR
if (-not $ccd) { try { $ccd = [Environment]::GetEnvironmentVariable('CLAUDE_CONFIG_DIR', 'User') } catch { $ccd = $null } }
$CD = if ($ccd) { $ccd } else { Join-Path $UH '.claude' }
# Claude's MCP servers: Claude's desktop app first, then Claude Code (its name wins). Values only with $withValues
# (the import); the scan keeps names, and placeholders like ${NAME}.
function Servers($withValues) {
  $all = @{}
  $srcs = @()
  if ($env:APPDATA) { $srcs += ,(J (Join-Path $env:APPDATA 'Claude\claude_desktop_config.json')) }
  $cj = J (Join-Path $CD '.claude.json')
  if (-not $cj) { $cj = J (Join-Path $UH '.claude.json') }
  $srcs += ,$cj
  foreach ($src in $srcs) {
    if (-not ($src -is [System.Collections.IDictionary])) { continue }
    $m = $src['mcpServers']
    if (-not ($m -is [System.Collections.IDictionary])) { continue }
    foreach ($k in @($m.Keys)) { $all[[string]$k] = $m[$k] }
  }
  $out = @{}
  foreach ($k in @($all.Keys)) {
    $s = $all[$k]
    if (-not ($s -is [System.Collections.IDictionary])) { continue }
    $o = @{}
    foreach ($f in 'type', 'url', 'command', 'headersHelper') { if ($s[$f] -is [string]) { $o[$f] = $s[$f] } }
    if ($null -ne $s['args']) { $o['args'] = @(@($s['args']) | ForEach-Object { [string]$_ }) }
    foreach ($f in 'env', 'headers') {
      if (-not ($s[$f] -is [System.Collections.IDictionary])) { continue }
      $e = @{}
      foreach ($n in @($s[$f].Keys)) {
        $v = [string]$s[$f][$n]
        $e[[string]$n] = if ($withValues -or $v -match '^\$\{[A-Za-z0-9_]+\}$') { $v } else { '' }
      }
      $o[$f] = $e
    }
    $out[$k] = $o
  }
  return $out
}
# Claude Code's memory files: its old folder and each project's.
function MemFiles {
  $d = Join-Path $CD 'memory'
  if (Test-Path -LiteralPath $d -PathType Container) { Get-ChildItem -LiteralPath $d -Filter *.md -File -ErrorAction SilentlyContinue | ForEach-Object { @{ dir = 'memory'; f = $_ } } }
  $p = Join-Path $CD 'projects'
  if (Test-Path -LiteralPath $p -PathType Container) {
    foreach ($q in @(Get-ChildItem -LiteralPath $p -Directory -ErrorAction SilentlyContinue)) {
      $m = Join-Path $q.FullName 'memory'
      if (Test-Path -LiteralPath $m -PathType Container) { Get-ChildItem -LiteralPath $m -Filter *.md -File -ErrorAction SilentlyContinue | ForEach-Object { @{ dir = 'projects/' + $q.Name; f = $_ } } }
    }
  }
}
