# Salience Chat: installs the AI bridge for this Windows user (no admin rights, no .exe download).
#
#   irm https://github.com/__REPO__/releases/latest/download/install.ps1 | iex
#
# What it does: downloads the bridge package of this release from GitHub, checks it against the SHA-256 value
# below, unpacks it into a temporary folder and runs the same setup as LocalAIData-SalienceChat-Setup.exe
# (node.exe + installer/setup.js: copies the bridge to %LOCALAPPDATA%\Programs and registers it for Chrome and
# Edge under HKCU). Remove it later in Windows Settings -> Apps -> Salience Chat.
# installer/build.js fills in the three values below; this template is not meant to be run as is.

& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $Version = '__VERSION__'
  $Sha256 = '__SHA256__'
  $Url = '__PAYLOAD_URL__'

  if ($Sha256 -notmatch '^[0-9a-f]{64}$') { Write-Host 'This install script is a template. Use the one from the GitHub release.' -ForegroundColor Red; return }
  if (-not [Environment]::Is64BitOperatingSystem) { Write-Host 'Salience Chat needs 64-bit Windows 10 (1803 or later) or Windows 11.' -ForegroundColor Red; return }
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $tmp = Join-Path $env:TEMP ('SalienceChat-install-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    $zip = Join-Path $tmp 'bridge.zip'
    Write-Host "Salience Chat AI bridge $Version"
    Write-Host 'Downloading (about 55 MB) ...'
    Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $zip

    $got = (Get-FileHash -Algorithm SHA256 -LiteralPath $zip).Hash.ToLowerInvariant()
    if ($got -ne $Sha256) { throw "The download does not match this release (SHA-256 $got, expected $Sha256). Nothing was installed." }
    Write-Host 'Download checked (SHA-256). Unpacking ...'

    & (Join-Path $env:SystemRoot 'System32\tar.exe') -xf $zip -C $tmp
    if ($LASTEXITCODE -ne 0) { throw 'Could not unpack the bridge. Windows 10 version 1803 or later is required.' }

    Write-Host 'Installing for this Windows user ...'
    & (Join-Path $tmp 'pkg\node.exe') (Join-Path $tmp 'pkg\installer\setup.js') --quiet
    if ($LASTEXITCODE -ne 0) { throw 'Setup did not finish (see the message above).' }

    Write-Host ''
    Write-Host 'Done. Go back to the Salience Chat panel in Chrome or Edge: it finds the bridge by itself.' -ForegroundColor Green
  } catch {
    Write-Host ''
    Write-Host "Salience Chat setup failed: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host 'You can also use the setup download instead: see "Get started" on the Salience website.'
  } finally {
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
}
