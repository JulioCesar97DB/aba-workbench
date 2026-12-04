# Windows CI only (ci.yml): runs scripts/windows-standard-user-check.mts as a standard local
# user, made for this run: not in Administrators, not elevated, without the backup and
# restore privileges, as the clinician's own Windows account is. GitHub's runner otherwise
# runs everything as the elevated administrator runneradmin, which is how 0.4.0's
# credentials save passed CI and failed on her laptop.
#
# The user is started with Start-Process -Credential (Windows' secondary logon) and removed
# at the end. Its password is random, made here, never printed.
$ErrorActionPreference = 'Stop'

$workspace = (Resolve-Path "$PSScriptRoot\..").Path
# The real node.exe, not a shim that may stand in front of it on PATH.
$node = (& node -p 'process.execPath').Trim()
$name = 'abastandard'
$password = 'Aa1!' + [guid]::NewGuid().ToString('N')
$secure = ConvertTo-SecureString $password -AsPlainText -Force
$out = Join-Path $env:RUNNER_TEMP 'standard-user-check'

try {
  # net user puts a new account in Users only.
  & net.exe user $name $password /add /expires:never | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "The standard user could not be made (net user, exit $LASTEXITCODE)." }
  # The check itself refuses to run as a member of Administrators (whoami /groups).

  # Read access to the checkout (its node_modules and src) and to Node.js; write access to
  # the output folder only. Inheritable entries reach the files below.
  & icacls.exe $workspace /grant "${name}:(OI)(CI)RX" /Q | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Read access to the checkout could not be given (exit $LASTEXITCODE)." }
  & icacls.exe (Split-Path $node) /grant "${name}:(OI)(CI)RX" /Q | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Read access to Node.js could not be given (exit $LASTEXITCODE)." }
  New-Item -ItemType Directory -Force -Path $out | Out-Null
  & icacls.exe $out /grant "${name}:(OI)(CI)M" /Q | Out-Null

  # Secondary logon is what Start-Process -Credential uses; it starts on demand, but may be stopped.
  Start-Service seclogon -ErrorAction SilentlyContinue

  $credential = New-Object System.Management.Automation.PSCredential("$env:COMPUTERNAME\$name", $secure)
  $process = Start-Process -FilePath $node -ArgumentList 'scripts/windows-standard-user-check.mts' -WorkingDirectory $workspace `
    -Credential $credential -LoadUserProfile -PassThru `
    -RedirectStandardOutput (Join-Path $out 'stdout.txt') -RedirectStandardError (Join-Path $out 'stderr.txt')
  $null = $process.Handle  # keeps the exit code readable after the process ends
  $process.WaitForExit()
  $code = $process.ExitCode
  Get-Content -Encoding UTF8 (Join-Path $out 'stdout.txt')
  Get-Content -Encoding UTF8 (Join-Path $out 'stderr.txt')
  if ($code -ne 0) { throw "The check failed as a standard user (exit $code)." }
} finally {
  & net.exe user $name /delete | Out-Null
}
