# Loaded by tray.ps1 on its STA UI thread.
function New-OneDeskWidget {
    Add-Type -AssemblyName PresentationFramework
    $settingsPath = Join-Path $PSScriptRoot 'widget-settings.json'
    $attendancePath = Join-Path $PSScriptRoot 'widget-attendance.json'
    $requestPath = Join-Path $PSScriptRoot 'widget-action.json'
    $resultPath = Join-Path $PSScriptRoot 'widget-action-result.json'
    $reader = New-Object System.Xml.XmlNodeReader ([xml](Get-Content -LiteralPath (Join-Path $PSScriptRoot 'widget.xaml') -Raw))
    try { $window = [Windows.Markup.XamlReader]::Load($reader) } finally { $reader.Close() }
    $controls = @{}
    foreach ($name in 'HideWidget','Options','DragArea','Elapsed','StatusDot','SessionStatus','Details','Clock','LocalDate','StartBreak','Resume','ActionStatus') {
        $controls[$name] = $window.FindName($name)
    }

    $settings = @{ light = $false; compact = $false }
    try {
        $saved = Get-Content -LiteralPath $settingsPath -Raw -ErrorAction Stop | ConvertFrom-Json
        $settings.light = $saved.light -eq $true
        $settings.compact = $saved.compact -eq $true
        $window.Topmost = $saved.topmost -eq $true
    } catch { $saved = $null }
    $work = [Windows.SystemParameters]::WorkArea
    $window.Left = $work.Right - $window.Width - 16
    $window.Top = $work.Top + 24
    if ($saved -and $null -ne $saved.left -and $null -ne $saved.top) {
        # Monitor coordinates are in WPF units. Verify visibility after the window is laid out.
        $window.Left = [double]$saved.left
        $window.Top = [double]$saved.top
    }
    $window.Add_ContentRendered({
        $helper = [Windows.Interop.WindowInteropHelper]::new($window)
        $screen = [Windows.Forms.Screen]::FromHandle($helper.Handle)
        $source = [Windows.Interop.HwndSource]::FromHwnd($helper.Handle)
        $position = $window.PointToScreen([Windows.Point]::new(0, 0))
        $pixelSize = $source.CompositionTarget.TransformToDevice.Transform([Windows.Point]::new($window.ActualWidth, $window.ActualHeight))
        $titleArea = [Drawing.Rectangle]::new([int]$position.X, [int]$position.Y, [int]$pixelSize.X, 55)
        $visibleTitle = [Drawing.Rectangle]::Intersect($screen.WorkingArea, $titleArea)
        if ($visibleTitle.Width -lt 135 -or $visibleTitle.Height -lt 35) {
            $window.Left = $work.Right - $window.Width - 16
            $window.Top = $work.Top + 24
        }
    }.GetNewClosure())

    $save = {
        @{
            left = $window.Left; top = $window.Top; topmost = $window.Topmost
            light = $settings.light; compact = $settings.compact
        } | ConvertTo-Json | Set-Content -LiteralPath $settingsPath -Encoding UTF8
    }.GetNewClosure()

    $applyStyle = {
        $colors = if ($settings.light) {
            @{ Card = '#FFFFFF'; Ink = '#1B2430'; Muted = '#4F5D6B'; Surface = '#ECF0F2' }
        } else {
            @{ Card = '#1C2028'; Ink = '#F5F7FA'; Muted = '#B7C1CE'; Surface = '#2B333F' }
        }
        foreach ($key in $colors.Keys) {
            $window.Resources[$key] = [Windows.Media.BrushConverter]::new().ConvertFromString($colors[$key])
        }
        $controls.Details.Visibility = if ($settings.compact) { 'Collapsed' } else { 'Visible' }
    }.GetNewClosure()
    & $applyStyle

    $controls.DragArea.Add_MouseLeftButtonDown({
        try { $window.DragMove() } catch [InvalidOperationException] { return }
        & $save
    }.GetNewClosure())
    $controls.HideWidget.Add_Click({ $window.Hide() }.GetNewClosure())
    $window.Add_Closing({
        param($sender, $eventArgs)
        if (-not $window.Dispatcher.HasShutdownStarted) {
            $eventArgs.Cancel = $true
            $window.Hide()
        }
    }.GetNewClosure())
    $action = @{ id = $null; session = $null; message = '' }
    $submit = {
        param([string]$command)
        $session = $action.session
        try {
            $request = @{
                id = [guid]::NewGuid().ToString('N'); command = $command
                checkInTime = $session.checkInTime; breakStartTime = $session.breakStartTime
                requestedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            }
            $pending = "$requestPath.tmp"
            $request | ConvertTo-Json -Compress | Set-Content -LiteralPath $pending -Encoding UTF8
            [IO.File]::Move($pending, $requestPath)
            $action.id = $request.id
            $action.message = 'Saving attendance...'
        } catch {
            $action.message = 'Could not send the request. Try again.'
        }
        $controls.StartBreak.IsEnabled = $false
        $controls.Resume.IsEnabled = $false
        $controls.ActionStatus.Text = $action.message
        $controls.ActionStatus.Visibility = 'Visible'
    }.GetNewClosure()
    $controls.StartBreak.Add_Click({ & $submit 'break' }.GetNewClosure())
    $controls.Resume.Add_Click({ & $submit 'resume' }.GetNewClosure())

    $context = New-Object Windows.Controls.ContextMenu
    $pin = New-Object Windows.Controls.MenuItem -Property @{ Header = 'Always on top'; IsCheckable = $true; IsChecked = $window.Topmost }
    $theme = New-Object Windows.Controls.MenuItem -Property @{ Header = 'Light theme'; IsCheckable = $true; IsChecked = $settings.light }
    $compact = New-Object Windows.Controls.MenuItem -Property @{ Header = 'Compact size'; IsCheckable = $true; IsChecked = $settings.compact }
    foreach ($item in $pin, $theme, $compact) { [void]$context.Items.Add($item) }
    $pin.Add_Click({ $window.Topmost = $pin.IsChecked; & $save }.GetNewClosure())
    $theme.Add_Click({ $settings.light = $theme.IsChecked; & $applyStyle; & $save }.GetNewClosure())
    $compact.Add_Click({ $settings.compact = $compact.IsChecked; & $applyStyle; & $save }.GetNewClosure())
    $controls.Options.ContextMenu = $context
    $controls.Options.Add_Click({
        $context.PlacementTarget = $controls.Options
        $context.Placement = 'Bottom'
        $context.IsOpen = $true
    }.GetNewClosure())

    $refresh = {
        $now = [DateTimeOffset]::Now
        $controls.Clock.Text = $now.ToString('t')
        $controls.LocalDate.Text = $now.ToString('ddd, MMM d')
        $status = 'Waiting for attendance data'
        $elapsed = '--:--:--'
        $active = $false
        $state = ''
        try {
            $session = Get-Content -LiteralPath $attendancePath -Raw -ErrorAction Stop | ConvertFrom-Json
            $nowMs = $now.ToUnixTimeMilliseconds()
            $fresh = ($nowMs - [long]$session.observedAt) -lt 90000
            if (-not $fresh) { $status = 'Attendance unavailable' }
            elseif ($session.state -eq 'idle') { $status = 'Checked out' }
            elseif ($session.state -eq 'paused' -and [long]$session.breakStartTime -gt 0) {
                $status = 'On break'
                $elapsed = [TimeSpan]::FromMilliseconds([Math]::Max(0L, $nowMs - [long]$session.breakStartTime))
                $active = $true
            } elseif ($session.state -eq 'running' -and [long]$session.checkInTime -gt 0) {
                $status = 'Checked in'
                $elapsed = [TimeSpan]::FromMilliseconds([Math]::Max(0L, $nowMs - [long]$session.checkInTime - [long]$session.totalBreakDuration))
                $active = $true
            }
        } catch { }
        if ($active) {
            $elapsed = '{0:00}:{1:00}:{2:00}' -f [Math]::Floor($elapsed.TotalHours), $elapsed.Minutes, $elapsed.Seconds
            $state = $session.state
        }
        $action.session = $session
        if ($action.id) {
            try {
                $result = Get-Content -LiteralPath $resultPath -Raw -ErrorAction Stop | ConvertFrom-Json
                if ($result.id -eq $action.id) {
                    $action.id = $null
                    $action.message = $result.message
                }
            } catch { }
        }
        $busy = Test-Path -LiteralPath $requestPath
        $controls.StartBreak.IsEnabled = -not $busy -and $state -eq 'running'
        $controls.Resume.IsEnabled = -not $busy -and $state -eq 'paused'
        $controls.ActionStatus.Text = if ($busy) { 'Saving attendance...' } else { $action.message }
        $controls.ActionStatus.Visibility = if ($controls.ActionStatus.Text) { 'Visible' } else { 'Collapsed' }
        $controls.StatusDot.Opacity = if ($active) { 1.0 } else { 0.4 }
        $controls.SessionStatus.Text = $status
        $controls.Elapsed.Text = $elapsed
    }.GetNewClosure()
    & $refresh
    $timer = New-Object Windows.Threading.DispatcherTimer
    $timer.Interval = [TimeSpan]::FromSeconds(1)
    $timer.Add_Tick($refresh)
    $timer.Start()
    $window.Add_Closed({ $timer.Stop() }.GetNewClosure())
    return $window
}
