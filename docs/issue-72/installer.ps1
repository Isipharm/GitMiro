# Issue #72: the installer, on a machine of the CI only. It takes the place of the last Kotlin GitMiro as the updater of that app
# starts it, then of itself; it brings WebView2 when it is missing, or replaces nothing; the Kotlin one can come back; it leaves
# alone what was there; and it goes away.
# Usage: pwsh docs/issue-72/installer.ps1 Output/GitMiro_Windows_Installer_<version>.exe
param([Parameter(Mandatory)] [string] $Installer)

$ErrorActionPreference = 'Stop'
if (-not $env:CI) { throw 'It would replace the GitMiro of this computer' }

$kotlin = '2.0.5'
$Installer = Resolve-Path $Installer
$version = (Get-Item $Installer).BaseName.Split('_')[-1]
$folder = "$env:LOCALAPPDATA\Programs\GitMiro"
$work = (New-Item -ItemType Directory "$env:RUNNER_TEMP\installer-$(New-Guid)").FullName
$log = "$work\setup.log"
$script:failed = 0

function Check([string] $what, $right, [string] $found = '') {
  Write-Host "$($right ? 'PASS' : 'FAIL') $what$($found ? " -> $found" : '')"
  if (-not $right) { $script:failed++; Get-Content $log -Tail 80 | Write-Host }
}
function Wait-For([scriptblock] $found, [int] $seconds = 60) {
  for ($end = (Get-Date).AddSeconds($seconds); (Get-Date) -lt $end; Start-Sleep -Milliseconds 300) { if ($result = & $found) { return $result } }
}
function Start-Setup([string] $file, [string[]] $options) {
  $setup = Start-Process $file ($options + "/LOG=$log") -PassThru
  $null = $setup.Handle # else it has no exit code
  $setup
}
function Complete-Setup($setup) {
  if (-not $setup.WaitForExit(120000)) { $setup.Kill($true); return 'did not end' }
  $setup.ExitCode
}
function Get-Installed { Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction Ignore | Where-Object DisplayName -like 'GitMiro*' }
function Get-Running { Get-Process GitMiro -ErrorAction Ignore | Where-Object Path -eq "$folder\GitMiro.exe" }
function Get-Files { (Get-ChildItem $folder -Name -ErrorAction Ignore | Sort-Object) -join ' ' }

# The last Kotlin GitMiro, with a repository in a tab: Java writes `/A` for `A`, and `//` for `\`.
git init --quiet "$work\kept"
$tabs = ConvertTo-Json -Compress @("$work\kept")
$encoded = $tabs -creplace '\\|[A-Z]', { $_.Value -eq '\' ? '//' : "/$($_.Value)" }
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Software\JavaSoft\Prefs\gitmiro/Config')
$key.SetValue('latest/Repositories/Tabs/Opened', $encoded)
$old = "GitMiro_Windows_Installer_$kotlin.exe"
foreach ($name in $old, "$old.sha256") { Invoke-WebRequest "https://github.com/Isipharm/GitMiro/releases/download/v$kotlin/$name" -OutFile "$work\$name" }
if ((Get-FileHash "$work\$old").Hash -ne (Get-Content "$work\$old.sha256").Split(' ')[0]) { throw 'The download is not the release' }
# An administrator is asked for whom, the first time.
$exit = Complete-Setup (Start-Setup "$work\$old" '/VERYSILENT', '/SP-', '/CURRENTUSER', '/TASKS=desktopicon')
Check "the Kotlin GitMiro is there, and runs" ($exit -eq 0 -and (Test-Path "$folder\runtime") -and (Wait-For { Get-Running | Where-Object MainWindowTitle })) "exit $exit, $(Get-Files)"

# On a Windows without WebView2, and without a network to get it. Neither the hosts file nor a proxy that does not answer would do:
# Windows does not take the address of Microsoft from the first, and does without the second.
$files = Get-Files
$webview = 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
Remove-ItemProperty $webview pv
Set-NetFirewallProfile -All -Enabled True
New-NetFirewallRule -DisplayName 'no web' -Direction Outbound -Action Block -Protocol TCP -RemotePort 80, 443 | Out-Null
$exit = Complete-Setup (Start-Setup $Installer '/SILENT', '/SP-', '/SUPPRESSMSGBOXES')
Remove-NetFirewallRule -DisplayName 'no web'
$why = (Select-String 'needs WebView2' $log | Select-Object -First 1).Line
Check 'without WebView2, nothing is replaced' ($exit -eq 7 -and $why -and (Get-Files) -eq $files -and (Get-Running)) "exit $exit, $why"

# Its updater starts the installer, then stops the application.
$setup = Start-Setup $Installer '/SILENT', '/SP-'
Get-Running | Stop-Process -Force
$exit = Complete-Setup $setup
Check 'this one takes its place' ($exit -eq 0 -and (Get-Files) -eq 'GitMiro.exe licenses unins000.dat unins000.exe') "exit $exit, $(Get-Files)"
Check 'with WebView2, which was missing' (Get-ItemProperty $webview).pv (Get-ItemProperty $webview).pv
Check 'in its version' ((Get-Item "$folder\GitMiro.exe").VersionInfo.ProductVersion -eq $version) (Get-Item "$folder\GitMiro.exe").VersionInfo.ProductVersion
$installed = @(Get-Installed)
Check 'Windows knows one GitMiro' ($installed.Count -eq 1 -and $installed[0].DisplayVersion -eq $version) ($installed.DisplayName -join ', ')
$shell = New-Object -ComObject WScript.Shell
$links = "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\GitMiro.lnk", "$([Environment]::GetFolderPath('Desktop'))\GitMiro.lnk"
Check 'its shortcuts start this one' (-not ($links | Where-Object { -not (Test-Path $_) -or $shell.CreateShortcut($_).TargetPath -ne "$folder\GitMiro.exe" }))
$title = Wait-For { (Get-Running).MainWindowTitle | Where-Object { $_ -eq 'GitMiro - kept' } }
Check 'it starts by itself, on the repository that the other one had open' $title "$((Get-Running).MainWindowTitle)"

# Over itself, while it runs.
$before = (Get-Running).Id
$exit = Complete-Setup (Start-Setup $Installer '/SILENT', '/SP-')
$after = Wait-For { Get-Running | Where-Object { $_.Id -ne $before -and $_.MainWindowTitle -eq 'GitMiro - kept' } }
Check 'it takes its own place while it runs, and starts once' ($exit -eq 0 -and $after -and @(Get-Running).Count -eq 1) "exit $exit"

# Should a release go wrong. That installer does not force an application that is still starting to close.
$exit = Complete-Setup (Start-Setup "$work\$old" '/SILENT', '/SP-')
Check 'the Kotlin GitMiro can take its place back, and starts' ($exit -eq 0 -and (Test-Path "$folder\runtime") -and (Wait-For { Get-Running | Where-Object MainWindowTitle })) "exit $exit, $(Get-Files)"
$exit = Complete-Setup (Start-Setup $Installer '/SILENT', '/SP-')
Check 'and give it again, while it runs' ($exit -eq 0 -and (Get-Files) -eq 'GitMiro.exe licenses unins000.dat unins000.exe') "exit $exit, $(Get-Files)"

function Uninstall([string] $folder) {
  Get-Process GitMiro -ErrorAction Ignore | Stop-Process -Force
  Start-Process "$folder\unins000.exe" '/VERYSILENT', '/SUPPRESSMSGBOXES'
  Wait-For { -not (Test-Path "$folder\unins000.exe") }
}
Check 'the uninstaller leaves nothing' ((Uninstall $folder) -and -not (Test-Path $folder) -and -not (Get-Installed))

# Where the user keeps other things.
$own = "$work\own"
New-Item -ItemType Directory "$own\app", "$own\runtime" | Out-Null
'kept' | Set-Content "$own\app\kept.txt"
$exit = Complete-Setup (Start-Setup $Installer '/VERYSILENT', '/SP-', '/CURRENTUSER', "/DIR=$own")
Check 'it only replaces what is of GitMiro' ($exit -eq 0 -and (Test-Path "$own\GitMiro.exe") -and (Test-Path "$own\app\kept.txt") -and (Test-Path "$own\runtime")) "exit $exit"
Check 'and only removes that' ((Uninstall $own) -and (Test-Path "$own\app\kept.txt") -and -not (Test-Path "$own\GitMiro.exe"))

if ($script:failed) { throw "$script:failed failed" }
