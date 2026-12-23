# Loaded by tray.ps1 on its STA UI thread.
# Shows the One Desk File Scanner status widget (replaces the old timer/break widget).
function New-OneDeskWidget {
    Add-Type -AssemblyName PresentationFramework
    $settingsPath = Join-Path $PSScriptRoot 'widget-settings.json'
    $scanStatePath = Join-Path $PSScriptRoot 'storage-scan.json'
    $triggerPath = Join-Path $PSScriptRoot 'storage-scan-trigger.json'
    $reader = New-Object System.Xml.XmlNodeReader ([xml](Get-Content -LiteralPath (Join-Path $PSScriptRoot 'widget.xaml') -Raw -Encoding UTF8))
    try { $window = [Windows.Markup.XamlReader]::Load($reader) } finally { $reader.Close() }

    $controls = @{}
    foreach ($name in 'HideWidget','Options','DragArea','MachineInfo','StatusDot','ScanStatus','Details','DrivesPanel','FolderCount','LastScan','RescanNow','ActionStatus') {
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

    $converter = [Windows.Media.BrushConverter]::new()
    $stateCache = @{ lastRaw = '' }

    $controls.RescanNow.Add_Click({
        try {
            @{ requestedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() } |
                ConvertTo-Json -Compress | Set-Content -LiteralPath $triggerPath -Encoding UTF8
            $controls.RescanNow.IsEnabled = $false
            $controls.ScanStatus.Text = 'Scan requested...'
            $controls.StatusDot.Fill = $converter.ConvertFromString('#F59E0B')
            $controls.ActionStatus.Text = 'Starting scan of all non-C: drives...'
            $controls.ActionStatus.Visibility = 'Visible'
        } catch {
            $controls.ActionStatus.Text = 'Could not trigger rescan.'
            $controls.ActionStatus.Visibility = 'Visible'
        }
    }.GetNewClosure())

    $refresh = {
        if (-not (Test-Path -LiteralPath $scanStatePath)) {
            $controls.MachineInfo.Text = $env:COMPUTERNAME
            $controls.ScanStatus.Text = 'Waiting for first scan...'
            $controls.StatusDot.Fill = $converter.ConvertFromString('#94A3B8')
            return
        }
        try {
            $raw = Get-Content -LiteralPath $scanStatePath -Raw -ErrorAction Stop
        } catch { return }
        if ($raw -eq $stateCache.lastRaw) { return }
        $stateCache.lastRaw = $raw
        try { $st = $raw | ConvertFrom-Json } catch { return }

        $pc = if ($st.machine) { [string]$st.machine } else { $env:COMPUTERNAME }
        $ip = if ($st.ip) { "  -  $($st.ip)" } else { '' }
        $controls.MachineInfo.Text = "$pc$ip"

        $status = [string]$st.status
        $driveCount = if ($st.drives) { @($st.drives).Count } else { 0 }
        if ($status -eq 'scanning') {
            $controls.ScanStatus.Text = 'Scanning drives...'
            $controls.StatusDot.Fill = $converter.ConvertFromString('#F59E0B')
            $controls.RescanNow.IsEnabled = $false
            $controls.ActionStatus.Text = 'Syncing folders to One Desk File Manager'
            $controls.ActionStatus.Visibility = 'Visible'
        } elseif ($status -eq 'error') {
            $controls.ScanStatus.Text = 'Scan error'
            $controls.StatusDot.Fill = $converter.ConvertFromString('#F43F5E')
            $controls.RescanNow.IsEnabled = $true
            $controls.ActionStatus.Text = [string]$st.error
            $controls.ActionStatus.Visibility = 'Visible'
        } else {
            $controls.ScanStatus.Text = if ($driveCount -gt 0) { "Synced  -  $driveCount drives" } else { 'Synced' }
            $controls.StatusDot.Fill = $converter.ConvertFromString('#CCF87D')
            $controls.RescanNow.IsEnabled = $true
            $controls.ActionStatus.Visibility = 'Collapsed'
        }

        if ($st.lastScanUtcMs -and [int64]$st.lastScanUtcMs -gt 0) {
            $dt = [DateTimeOffset]::FromUnixTimeMilliseconds([int64]$st.lastScanUtcMs).LocalDateTime
            $controls.LastScan.Text = 'Last scan: ' + $dt.ToString('t')
        }
        $fc = if ($null -ne $st.folderCount) { [int]$st.folderCount } else { 0 }
        $controls.FolderCount.Text = if ($fc -eq 1) { '1 folder' } else { "$fc folders" }

        $panel = $controls.DrivesPanel
        $panel.Children.Clear()
        if ($driveCount -gt 0) {
            $idx = 0
            foreach ($d in @($st.drives)) {
                $row = New-Object Windows.Controls.StackPanel
                if ($idx -gt 0) { $row.Margin = [Windows.Thickness]::new(0, 8, 0, 0) }
                $idx++

                $head = New-Object Windows.Controls.DockPanel
                $right = New-Object Windows.Controls.TextBlock
                $right.SetValue([Windows.Controls.DockPanel]::DockProperty, [Windows.Controls.Dock]::Right)
                $right.Text = ("{0:0.0} / {1:0.0} GB  ({2}%)" -f [double]$d.usedGb, [double]$d.totalGb, [int]$d.pct)
                $right.FontSize = 11
                $right.SetResourceReference([Windows.Controls.TextBlock]::ForegroundProperty, 'Muted')
                [void]$head.Children.Add($right)

                $left = New-Object Windows.Controls.TextBlock
                $tag = if ($d.sizeOnly) { ' (size only)' } else { " ($($d.folders) folders)" }
                $left.Text = "$($d.id)$tag"
                $left.FontSize = 12
                $left.FontWeight = 'SemiBold'
                [void]$head.Children.Add($left)
                [void]$row.Children.Add($head)

                $track = New-Object Windows.Controls.Border
                $track.Height = 6
                $track.CornerRadius = [Windows.CornerRadius]::new(3)
                $track.Margin = [Windows.Thickness]::new(0, 4, 0, 0)
                $track.Background = $converter.ConvertFromString('#3A4554')
                $fill = New-Object Windows.Controls.Border
                $fill.Height = 6
                $fill.CornerRadius = [Windows.CornerRadius]::new(3)
                $fill.HorizontalAlignment = 'Left'
                $pctClamped = [Math]::Max(2, [Math]::Min(100, [int]$d.pct))
                $fill.Width = [Math]::Round(288 * ($pctClamped / 100.0))
                $barHex = if ($pctClamped -ge 85) { '#F43F5E' } elseif ($pctClamped -ge 70) { '#F59E0B' } else { '#CCF87D' }
                $fill.Background = $converter.ConvertFromString($barHex)
                $track.Child = $fill
                [void]$row.Children.Add($track)

                [void]$panel.Children.Add($row)
            }
        } else {
            $empty = New-Object Windows.Controls.TextBlock
            $empty.Text = if ($status -eq 'scanning') { 'Reading drives and client folders...' } else { 'Click Rescan Now to update drives' }
            $empty.FontSize = 12
            $empty.SetResourceReference([Windows.Controls.TextBlock]::ForegroundProperty, 'Muted')
            [void]$panel.Children.Add($empty)
        }
    }.GetNewClosure()

    & $refresh
    $timer = New-Object Windows.Threading.DispatcherTimer
    $timer.Interval = [TimeSpan]::FromSeconds(1)
    $timer.Add_Tick($refresh)
    $timer.Start()
    $window.Show()
    return [pscustomobject]@{
        Window = $window
        Stop = { $timer.Stop(); $window.Close() }.GetNewClosure()
    }
}
