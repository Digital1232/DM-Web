param([switch]$Register, [switch]$Stop)

$ErrorActionPreference = 'Stop'
$AppId = 'VilPower.OneDesk.Tray'
$AttendanceUrl = 'https://digital1232.github.io/DM-Web/#dashboard'
$ReminderDelay = [TimeSpan]::FromMinutes(5)
$DisabledFile = Join-Path $PSScriptRoot 'lock-reminders-disabled'
$PidFile = Join-Path $PSScriptRoot 'tray.pid'

if ($Stop) {
    if (Test-Path -LiteralPath $PidFile) {
        $trayPid = Get-Content -LiteralPath $PidFile
        if ($trayPid -match '^\d+$') {
            $trayProcess = Get-CimInstance Win32_Process -Filter "ProcessId = $trayPid"
            if ($trayProcess.CommandLine -like ('*"' + $PSCommandPath + '"*')) {
                Stop-Process -Id $trayPid -ErrorAction SilentlyContinue
                Wait-Process -Id $trayPid -ErrorAction SilentlyContinue
            }
        }
    }
    return
}

Add-Type -Path (Join-Path $PSScriptRoot 'TrayWindows.cs') -ReferencedAssemblies 'System.dll'

if ($Register) {
    $programs = [Environment]::GetFolderPath('Programs')
    $path = Join-Path $programs 'One Desk.lnk'
    $shell = New-Object -ComObject WScript.Shell
    $link = $shell.CreateShortcut($path)
    $link.TargetPath = Join-Path $PSHOME 'powershell.exe'
    $link.Arguments = '-NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $PSCommandPath + '"'
    $link.WorkingDirectory = $PSScriptRoot
    $link.Description = 'One Desk attendance and reminders'
    $link.Save()
    [OneDeskTrayWindows]::SetToastIdentity($path, $AppId)
    return
}

function Show-OneDeskReminder {
    try {
        $null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime]
        $null = [Windows.UI.Notifications.ToastNotification, Windows.UI.Notifications, ContentType=WindowsRuntime]
        $null = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType=WindowsRuntime]
        $xml = [Windows.Data.Xml.Dom.XmlDocument]::new()
        $url = [Security.SecurityElement]::Escape($AttendanceUrl)
        $xml.LoadXml(@"
<toast activationType="protocol" launch="$url">
  <visual><binding template="ToastGeneric">
    <text>One Desk</text>
    <text>Open One Desk to review your attendance.</text>
  </binding></visual>
  <actions><action content="Open One Desk" activationType="protocol" arguments="$url"/></actions>
</toast>
"@)
        $toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
        $toast.Tag = 'attendance'
        $toast.ExpirationTime = [DateTimeOffset]::Now.AddHours(1)
        $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($AppId)
        if ($notifier.Setting.ToString() -ne 'Enabled') {
            throw "Windows notification status: $($notifier.Setting)."
        }
        $notifier.Show($toast)
    } catch {
        Add-Content -LiteralPath (Join-Path $PSScriptRoot 'tray.log') -Value "$(Get-Date -Format s) $($_.Exception.Message)"
        throw
    }
}

$showRequest = New-Object Threading.EventWaitHandle($false, [Threading.EventResetMode]::AutoReset, 'Local\OneDeskShowWidget')
$mutex = New-Object Threading.Mutex($false, 'Local\OneDeskTray')
try { $ownsMutex = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $ownsMutex = $true }
if (-not $ownsMutex) {
    [void]$showRequest.Set()
    $showRequest.Dispose()
    $mutex.Dispose()
    return
}

function Show-DesktopWidget {
    if ($widget) {
        $widget.Show()
        [void]$widget.Activate()
    }
}

try {
    Set-Content -LiteralPath $PidFile -Value $PID
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    [OneDeskTrayWindows]::WatchSession()
    try {
        . (Join-Path $PSScriptRoot 'widget.ps1')
        $widget = New-OneDeskWidget
        Show-DesktopWidget
    } catch {
        Add-Content -LiteralPath (Join-Path $PSScriptRoot 'tray.log') -Value "$(Get-Date -Format s) Widget startup failed: $($_.Exception.Message)"
    }
    $menu = New-Object Windows.Forms.ContextMenuStrip
    $show = $menu.Items.Add('Show desktop widget')
    $show.Enabled = $null -ne $widget
    $show.Add_Click({ Show-DesktopWidget })
    $open = $menu.Items.Add('Open One Desk attendance')
    $open.Add_Click({ Start-Process $AttendanceUrl })
    $reminders = $menu.Items.Add('Remind me when Windows is locked')
    $reminders.Checked = -not (Test-Path -LiteralPath $DisabledFile)
    $reminders.Add_Click({
        if ($reminders.Checked) {
            New-Item -ItemType File -Path $DisabledFile -Force | Out-Null
        } else {
            Remove-Item -LiteralPath $DisabledFile -ErrorAction Stop
        }
        $reminders.Checked = -not $reminders.Checked
    })
    $test = $menu.Items.Add('Test reminder')
    $test.Add_Click({
        try { Show-OneDeskReminder }
        catch { [void][Windows.Forms.MessageBox]::Show($_.Exception.Message, 'One Desk reminder') }
    })
    $exit = $menu.Items.Add('Exit tray')
    $exit.Add_Click({
        if ($widget) { $widget.Dispatcher.InvokeShutdown() }
        else { [Windows.Forms.Application]::ExitThread() }
    })

    $icon = New-Object Windows.Forms.NotifyIcon
    $icon.Text = 'One Desk'
    $icon.Icon = [Drawing.SystemIcons]::Application
    $icon.ContextMenuStrip = $menu
    $icon.Add_DoubleClick({ if ($widget) { Show-DesktopWidget } else { Start-Process $AttendanceUrl } })
    $icon.Visible = $true

    $script:remindedForLock = 0
    $timer = New-Object Windows.Forms.Timer
    $timer.Interval = 2000
    $timer.Add_Tick({
        if ($showRequest.WaitOne(0)) { Show-DesktopWidget }
        $lockedAt = [OneDeskTrayWindows]::LockedAt
        if ($reminders.Checked -and $lockedAt -ne 0 -and $lockedAt -ne $script:remindedForLock -and
            ([DateTime]::UtcNow.Ticks - $lockedAt) -ge $ReminderDelay.Ticks) {
            $script:remindedForLock = $lockedAt
            try { Show-OneDeskReminder } catch { }
        }
    })
    $timer.Start()
    if ($widget) { [Windows.Threading.Dispatcher]::Run() }
    else { [Windows.Forms.Application]::Run() }
} finally {
    if ($timer) { $timer.Dispose() }
    if ($icon) { $icon.Dispose() }
    if ($menu) { $menu.Dispose() }
    [OneDeskTrayWindows]::StopWatching()
    Remove-Item -LiteralPath $PidFile -ErrorAction SilentlyContinue
    $showRequest.Dispose()
    $mutex.ReleaseMutex()
    $mutex.Dispose()
}
