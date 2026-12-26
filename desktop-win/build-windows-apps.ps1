$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$iconPath = Join-Path $repoRoot 'src\app\favicon.ico'
$manifestPath = Join-Path $PSScriptRoot 'app.manifest'
$launcherSrc = Join-Path $PSScriptRoot 'NoteBaseLauncher.cs'
$setupSrc = Join-Path $PSScriptRoot 'NoteBaseSetup.cs'
$outDir = Join-Path $repoRoot 'desktop-installers'
$tmpDir = Join-Path $PSScriptRoot '.build-tmp'

if (!(Test-Path $iconPath)) {
  throw "Missing icon file at $iconPath"
}

$csc = Get-ChildItem -Path 'C:\Windows\Microsoft.NET\Framework64' -Filter 'csc.exe' -Recurse -ErrorAction SilentlyContinue |
  Sort-Object FullName -Descending |
  Select-Object -First 1 -ExpandProperty FullName

if (-not $csc) {
  throw 'C# compiler (csc.exe) in .NET Framework 64-bit was not found.'
}

New-Item -ItemType Directory -Force -Path $outDir | Out-Null
New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null

$portals = @(
  @{ Define = 'PORTAL_STUDENT'; AppName = 'NoteBase-Student.exe'; SetupName = 'NoteBase-Student-Setup.exe' },
  @{ Define = 'PORTAL_COORDINATOR'; AppName = 'NoteBase-Coordinator.exe'; SetupName = 'NoteBase-Coordinator-Setup.exe' },
  @{ Define = 'PORTAL_ADMIN'; AppName = 'NoteBase-Admin.exe'; SetupName = 'NoteBase-Admin-Setup.exe' }
)

foreach ($p in $portals) {
  $launcherOut = Join-Path $tmpDir $p.AppName
  $setupOut = Join-Path $outDir $p.SetupName

  & $csc /nologo /optimize+ /target:winexe /platform:anycpu /define:$($p.Define) `
    "/win32icon:$iconPath" `
    "/win32manifest:$manifestPath" `
    "/r:System.Management.dll" `
    "/r:System.Web.Extensions.dll" `
    "/r:System.Windows.Forms.dll" `
    "/out:$launcherOut" `
    "$launcherSrc"
  if ($LASTEXITCODE -ne 0) {
    throw "Failed to compile launcher $($p.AppName)"
  }

  & $csc /nologo /optimize+ /target:winexe /platform:anycpu /define:$($p.Define) `
    "/win32icon:$iconPath" `
    "/win32manifest:$manifestPath" `
    "/r:System.Core.dll" `
    "/r:Microsoft.CSharp.dll" `
    "/r:System.Drawing.dll" `
    "/r:System.Management.dll" `
    "/r:System.Windows.Forms.dll" `
    "/resource:$launcherOut,NoteBase.Launcher.exe" `
    "/resource:$iconPath,NoteBase.app.ico" `
    "/out:$setupOut" `
    "$setupSrc"
  if ($LASTEXITCODE -ne 0) {
    throw "Failed to compile installer $($p.SetupName)"
  }

  $verifyProc = Start-Process -FilePath $setupOut -ArgumentList "--verify" -Wait -PassThru -NoNewWindow
  if ($verifyProc.ExitCode -ne 0) {
    throw "Resource verification failed for $($p.SetupName) (exit $($verifyProc.ExitCode))"
  }

  Write-Output ("Built & verified: {0} ({1} bytes)" -f $setupOut, (Get-Item $setupOut).Length)
}

Remove-Item -Recurse -Force $tmpDir -ErrorAction SilentlyContinue
