# Windows CI only (ci.yml): runs scripts/windows-standard-user-check.mts as a standard local
# user, made for this run: not in Administrators, not elevated, without the backup and
# restore privileges, as the clinician's own Windows account is. GitHub's runner otherwise
# runs everything as the elevated administrator runneradmin, which is how 0.4.0's
# credentials save passed CI and failed on the BCBA's laptop.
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
  # New-LocalUser takes the password as a secure string (never on a command line, and no
  # question about long passwords, as net user asks); then Users, and nothing else.
  New-LocalUser -Name $name -Password $secure -AccountNeverExpires -PasswordNeverExpires | Out-Null
  try { Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $name } catch { if ($_.FullyQualifiedErrorId -notmatch 'MemberExists') { throw } }
  # The check itself refuses to run as a member of Administrators (whoami /groups).

  # Read access to the checkout (its node_modules and src) and to Node.js; write access to
  # the output folder only. Inheritable entries reach the files below.
  & icacls.exe $workspace /grant "${name}:(OI)(CI)RX" /Q | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Read access to the checkout could not be given (exit $LASTEXITCODE)." }
  & icacls.exe (Split-Path $node) /grant "${name}:(OI)(CI)RX" /Q | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Read access to Node.js could not be given (exit $LASTEXITCODE)." }
  New-Item -ItemType Directory -Force -Path $out | Out-Null
  & icacls.exe $out /grant "${name}:(OI)(CI)M" /Q | Out-Null

  # A credentials file as an elevated run of 0.4.0 left it (the BCBA's workaround, 2026-12-04):
  # owned by the Administrators group, one entry, full control for this user, nothing
  # inherited. Made here, elevated; invented content only. One valid, one damaged.
  $elevated = Join-Path $out 'elevated'
  foreach ($kind in 'valid', 'damaged') {
    $folder = Join-Path $elevated $kind
    New-Item -ItemType Directory -Force -Path $folder | Out-Null
    $credentials = Join-Path $folder 'credentials.json'
    $text = if ($kind -eq 'valid') { '{"version":1,"hostId":"urn:uuid:5b6f0f8e-2d7a-4c1e-9b3a-7e2f4d6c8a10","claude":null,"chatgpt":null}' + "`n" } else { 'not json' }
    [System.IO.File]::WriteAllText($credentials, $text)
    & icacls.exe $credentials /setowner '*S-1-5-32-544' /Q | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "The elevated file's owner could not be set (exit $LASTEXITCODE)." }
    & icacls.exe $credentials /inheritance:r /grant:r "${name}:(F)" /Q | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "The elevated file's access list could not be set (exit $LASTEXITCODE)." }
    & icacls.exe $credentials /remove:g '*S-1-5-18' '*S-1-5-32-544' "$env:USERNAME" /Q | Out-Null
    "Elevated file ($kind): owner $((Get-Acl $credentials).Owner)"
    & icacls.exe $credentials
  }

  # Secondary logon is what Start-Process -Credential uses; it starts on demand, but may be stopped.
  Start-Service seclogon -ErrorAction SilentlyContinue

  $credential = New-Object System.Management.Automation.PSCredential("$env:COMPUTERNAME\$name", $secure)
  $process = Start-Process -FilePath $node -ArgumentList @('scripts/windows-standard-user-check.mts', "`"$elevated`"") -WorkingDirectory $workspace `
    -Credential $credential -LoadUserProfile -PassThru `
    -RedirectStandardOutput (Join-Path $out 'stdout.txt') -RedirectStandardError (Join-Path $out 'stderr.txt')
  $null = $process.Handle  # keeps the exit code readable after the process ends
  # Ten minutes at most: a logon that hangs must not hold the job until its own timeout.
  if (-not $process.WaitForExit(600000)) {
    Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
    throw 'The check as a standard user did not finish within 10 minutes.'
  }
  $code = $process.ExitCode
  Get-Content -Encoding UTF8 (Join-Path $out 'stdout.txt')
  Get-Content -Encoding UTF8 (Join-Path $out 'stderr.txt')
  if ($code -ne 0) { throw "The check failed as a standard user (exit $code)." }
} finally {
  Remove-LocalUser -Name $name -ErrorAction SilentlyContinue
}
