param([Parameter(Mandatory)][string] $Assets)
$ErrorActionPreference = 'Stop'

# Setup writes to the real current-user registry and Start menu. Run only on
# a disposable hosted runner, never against a developer's existing installation.
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or !$IsWindows) {
    throw 'Windows installer qualification requires an isolated GitHub-hosted Windows runner.'
}
$setups = @(Get-ChildItem -LiteralPath $Assets -File -Filter 'OMP-Desktop-Setup-*.exe')
if ($setups.Count -ne 1) { throw 'Expected exactly one Windows installer.' }
$work = Join-Path $env:RUNNER_TEMP ([guid]::NewGuid().ToString())
$dir = Join-Path $work 'OMP Desktop'
$app = Join-Path $dir 'OMP Desktop.exe'
$uninstaller = Join-Path $dir 'Uninstall OMP Desktop.exe'
$update = Join-Path $dir $setups[0].Name
$notes = Join-Path $dir 'resources\app\个人文件.txt'

function Invoke-Setup([string] $File, [string] $Arguments, [int] $Expected = 0) {
    $p = Start-Process -FilePath $File -ArgumentList $Arguments -Wait -PassThru
    if ($p.ExitCode -ne $Expected) { throw "$File exited with $($p.ExitCode), expected $Expected" }
}

Invoke-Setup $setups[0].FullName "/S /currentuser /D=$dir"
$installedHash = (Get-FileHash -LiteralPath $app).Hash
Copy-Item -LiteralPath $setups[0].FullName -Destination $update
Set-Content -LiteralPath $notes -Value 'keep' -NoNewline
# A different program with the same image name and a matching directory prefix
# must not prevent the update, nor be terminated by setup or removal.
$other = Join-Path $dir 'other\OMP Desktop.exe'
New-Item -ItemType Directory -Path (Split-Path $other) | Out-Null
Copy-Item -LiteralPath (Get-Command node.exe).Source -Destination $other
$child = Start-Process -FilePath $other -ArgumentList '-e "setInterval(()=>{},10000)"' -PassThru
try {
    $lock = [IO.File]::Open((Join-Path $dir 'resources\app\package.json'), 'Open', 'Read', 'None')
    try {
        Invoke-Setup $update '/S /currentuser --updated' 2
    } finally {
        $lock.Dispose()
    }
    if ((Get-FileHash -LiteralPath $app).Hash -ne $installedHash) { throw 'Locked update damaged the original application.' }
    Invoke-Setup $update '/S /currentuser --updated'
    if ((Get-FileHash -LiteralPath $app).Hash -ne $installedHash) { throw 'Updated app is incomplete.' }
    Invoke-Setup $uninstaller '/S /currentuser'
    if ((Test-Path -LiteralPath $app) -or (Test-Path -LiteralPath $uninstaller)) { throw 'Application files survived uninstall.' }
    if ((Get-Content -LiteralPath $notes -Raw) -ne 'keep' -or !(Test-Path -LiteralPath $update)) { throw 'User files were removed.' }
    if ($child.HasExited) { throw 'An unrelated process was terminated.' }
} finally {
    if (!$child.HasExited) { $child.Kill(); $child.WaitForExit() }
}
