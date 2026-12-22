# agent-hub installer for Windows x64 (PowerShell 5.1 and 7).
#   irm https://github.com/YakovDY/agent-hub/releases/latest/download/install.ps1 | iex
#   & ([scriptblock]::Create((irm https://github.com/YakovDY/agent-hub/releases/latest/download/install.ps1))) -Version 1.2.3 -Yes
# Gets manifest.json and the archive, checks size and SHA-256, unpacks into
# <install root>\versions\<version> and runs that version's `agent-hub setup`, which does the rest.
# Everything is inside Install-AgentHub, called on the last line: a cut download runs nothing.
param(
  [string]$Version = "",
  [string]$From = "",
  [switch]$Yes,
  [switch]$NoOpen,
  [switch]$Help
)

function Install-AgentHub {
  param([string]$Version, [string]$From, [bool]$Yes, [bool]$NoOpen, [bool]$Help)
  $ErrorActionPreference = "Stop"
  $ProgressPreference = "SilentlyContinue"   # the progress bar makes downloads many times slower in 5.1
  $repo = if ($env:AGENT_HUB_REPO) { $env:AGENT_HUB_REPO } else { "YakovDY/agent-hub" }

  if ($Help) {
    Write-Host @"
Usage: install.ps1 [-Version x.y.z] [-From <folder>] [-Yes] [-NoOpen] [-Help]

  -Version x.y.z  install this release instead of the latest
  -From <folder>  use manifest.json and the archive from this folder. One package
                  (the Agent SDK) still comes from npm, unless its .tgz is in the folder
  -Yes            do not ask; apply the plan
  -NoOpen         do not open the browser

Supported: Windows x64 (macOS and Linux have install.sh).
"@
    return
  }

  $work = $null
  $madeRoot = $false
  $root = $null
  try {
    # Platform. AGENT_HUB_TEST_PLATFORM lets the tests run this on another OS.
    $platform = $env:AGENT_HUB_TEST_PLATFORM
    if (-not $platform) {
      $arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
      $onWindows = ($PSVersionTable.PSEdition -ne "Core") -or ($IsWindows -ne $false)
      if (-not $onWindows) { throw "this is not Windows. Use install.sh on macOS, Linux and WSL." }
      if ($arch -ne "AMD64") { throw "Windows on $arch is not supported. Supported: Windows x64 (here), macOS on Apple silicon, Linux x64 and WSL through install.sh." }
      $platform = "win32-x64"
    }
    if ($Version.StartsWith("v")) { $Version = $Version.Substring(1) }
    if ($From -and -not (Test-Path -LiteralPath $From -PathType Container)) { throw "-From: $From is not a folder" }
    if ($PSVersionTable.PSEdition -ne "Core") { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072 }

    $root = $env:AGENT_HUB_INSTALL_ROOT
    if (-not $root) {
      $local = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $HOME "AppData\Local" }
      $root = Join-Path $local "agent-hub"
    }
    $madeRoot = -not (Test-Path -LiteralPath $root)
    $versions = Join-Path $root "versions"
    New-Item -ItemType Directory -Force -Path $versions | Out-Null
    $work = Join-Path $versions (".install." + [guid]::NewGuid().ToString("N").Substring(0, 8))
    New-Item -ItemType Directory -Path $work | Out-Null

    function Get-Part([string]$name, [string]$to) {
      if ($From) {
        $src = Join-Path $From $name
        if (-not (Test-Path -LiteralPath $src)) { throw "$src is missing" }
        Copy-Item -LiteralPath $src -Destination $to
        return
      }
      $base = if ($env:AGENT_HUB_RELEASE_URL) { $env:AGENT_HUB_RELEASE_URL }
        elseif ($Version) { "https://github.com/$repo/releases/download/v$Version" }
        else { "https://github.com/$repo/releases/latest/download" }
      $url = "$base/$name"
      try { Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $to }
      catch {
        $status = $null
        try { $status = [int]$_.Exception.Response.StatusCode } catch { }
        if ($status -eq 404 -or "$($_.Exception.Message)" -match "404") { throw "no public release found at $url. If the repository has no release yet or is private, download the files by hand and run: install.ps1 -From <folder>" }
        throw "download failed ($url): $($_.Exception.Message)"
      }
    }

    Write-Host "Getting the manifest"
    $manifestFile = Join-Path $work "manifest.json"
    Get-Part "manifest.json" $manifestFile
    $manifest = Get-Content -LiteralPath $manifestFile -Raw | ConvertFrom-Json
    $ver = [string]$manifest.version
    if ($ver -notmatch '^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.+-]*)?$') { throw "the manifest has no valid version" }
    if ($Version -and $Version -ne $ver) { throw "asked for $Version but the manifest is for $ver" }
    $entry = @($manifest.files) | Where-Object { $_.platform -eq $platform } | Select-Object -First 1
    if (-not $entry) { throw "this release has no bundle for $platform" }
    $name = [string]$entry.name
    if ($name -notmatch '^[A-Za-z0-9][A-Za-z0-9._+-]*$') { throw "the manifest has an unsafe file name" }
    if ($entry.sha256 -notmatch '^[0-9a-f]{64}$') { throw "the manifest has no SHA-256 for $platform" }
    Write-Host "agent-hub $ver for $platform"
    if ($manifest.unsigned) { Write-Host "Note: this build is unsigned (a test build)." }

    function Test-Node([string]$node) {
      try { $out = & $node --version 2>&1; return ($LASTEXITCODE -eq 0) } catch { return $false }
    }

    $target = Join-Path $versions $ver
    $nodeExe = Join-Path $target "node\node.exe"
    $cli = Join-Path $target "node_modules\@agent-hub\cli\bin\agent-hub.mjs"
    $valid = (Test-Path -LiteralPath (Join-Path $target "bundle.json")) -and (Test-Path -LiteralPath $cli) -and (Test-Path -LiteralPath $nodeExe) -and (Test-Node $nodeExe)
    if ($valid) {
      Write-Host "Version $ver is already unpacked; reusing it."
    } else {
      if (Test-Path -LiteralPath $target) {
        # A half-made version goes only when it is not `current` and nothing runs from it.
        $cur = Get-Item -LiteralPath (Join-Path $root "current") -ErrorAction SilentlyContinue
        if ($cur -and "$($cur.Target)".TrimEnd('\') -like "*\versions\$ver") { throw "$target is damaged but it is the current version; stop the hub and remove the folder, then run this again" }
        $running = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path -like "$target\*" }
        if ($running) { throw "something runs from $target; stop it, then run this again" }
        Write-Host "Replacing the incomplete $target"
        Remove-Item -LiteralPath $target -Recurse -Force
      }
      Write-Host "Getting $name"
      $archive = Join-Path $work $name
      Get-Part $name $archive
      $size = (Get-Item -LiteralPath $archive).Length
      if ($size -ne [int64]$entry.size) { throw "$name has $size bytes, the manifest says $($entry.size) (cut or damaged); nothing was installed" }
      $hash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
      if ($hash -ne $entry.sha256) { throw "$name does not match the manifest's SHA-256; nothing was installed" }

      $unpack = Join-Path $work "unpack"
      New-Item -ItemType Directory -Path $unpack | Out-Null
      # Unpacked with .NET only: one archive open, one ExtractToFile per entry. No tar.exe (it cannot
      # read a non-ASCII name on some code pages) and no other program. An entry whose full path
      # would leave the folder, or that has a backslash, a drive letter or an absolute name, is refused.
      Add-Type -AssemblyName System.IO.Compression
      Add-Type -AssemblyName System.IO.Compression.FileSystem
      $base = [IO.Path]::GetFullPath($unpack).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
      $zip = [IO.Compression.ZipFile]::OpenRead($archive)
      try {
        $made = @{}
        foreach ($item in $zip.Entries) {
          $entryName = $item.FullName
          if (-not $entryName -or $entryName.Contains("\") -or $entryName.Contains([string][char]0) -or $entryName.StartsWith("/") -or $entryName -match '^[A-Za-z]:') { throw "the archive has an unsafe entry name; nothing was installed" }
          $path = [IO.Path]::GetFullPath([IO.Path]::Combine($base, $entryName))
          if (-not $path.StartsWith($base, [StringComparison]::OrdinalIgnoreCase)) { throw "the archive has an entry outside its folder; nothing was installed" }
          if ($entryName.EndsWith("/")) {
            [void][IO.Directory]::CreateDirectory($path)
            continue
          }
          $parent = [IO.Path]::GetDirectoryName($path)
          if (-not $made.ContainsKey($parent)) { [void][IO.Directory]::CreateDirectory($parent); $made[$parent] = $true }
          [IO.Compression.ZipFileExtensions]::ExtractToFile($item, $path, $true)
        }
      }
      catch {
        if ("$($_.Exception.Message)" -like "*nothing was installed*") { throw }
        throw "the archive cannot be unpacked ($($_.Exception.Message)); nothing was installed"
      }
      finally { $zip.Dispose() }
      $inner = Join-Path $unpack $ver
      if (-not (Test-Path -LiteralPath (Join-Path $inner "bundle.json"))) { throw "the archive has no $ver\ folder; nothing was installed" }
      if (-not (Test-Node (Join-Path $inner "node\node.exe"))) { throw "the bundled Node does not start here; nothing was installed" }
      Move-Item -LiteralPath $inner -Destination $target
    }
    $madeRoot = $false
    if (-not (Test-Path -LiteralPath $cli)) { throw "$target is incomplete; remove it and run this again" }
    # The package the release leaves out, when it lies beside the release; setup checks its hash.
    if ($From) {
      $given = @(Get-ChildItem -LiteralPath $From -File -Filter "claude-agent-sdk-*.tgz" | Where-Object { $_.Name -match '^claude-agent-sdk-[0-9]' })
      if ($given.Count -gt 0) {
        $npm = Join-Path $root "npm"
        New-Item -ItemType Directory -Force -Path $npm | Out-Null
        foreach ($file in $given) { Copy-Item -LiteralPath $file.FullName -Destination $npm -Force }
      }
    }

    if ([Console]::IsInputRedirected -and -not $Yes) {
      throw "no terminal to ask questions in. Run this from a PowerShell window, or add -Yes"
    }
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
    $work = $null
    $pass = @()
    if ($Yes) { $pass += "--yes" }
    if ($NoOpen) { $pass += "--no-open" }
    Write-Host "Running setup"
    & $nodeExe $cli setup @pass
    $global:LASTEXITCODE = $LASTEXITCODE
  }
  catch {
    Write-Host "agent-hub install: $($_.Exception.Message)" -ForegroundColor Red
    $global:LASTEXITCODE = 1
  }
  finally {
    if ($work -and (Test-Path -LiteralPath $work)) { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
    if ($madeRoot -and $root) {
      # Directory.Delete without recursion removes an empty folder only.
      foreach ($dir in @((Join-Path $root "versions"), $root)) {
        try { [IO.Directory]::Delete($dir) } catch { }
      }
    }
  }
}

Install-AgentHub -Version $Version -From $From -Yes ([bool]$Yes) -NoOpen ([bool]$NoOpen) -Help ([bool]$Help)
# Run as a file (`powershell -File install.ps1`) a failed install exits with its code. Run through
# `irm | iex` or a script block there is no script path, and `exit` would close the user's window.
if ($PSCommandPath -and $global:LASTEXITCODE) { exit ([int]$global:LASTEXITCODE) }
