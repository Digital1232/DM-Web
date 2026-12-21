# Uses the installed agent's Firebase authentication.
function Save-WidgetActionJson([string]$path, $value) {
    $temporary = "$path.agent-tmp"
    $value | ConvertTo-Json -Depth 8 -Compress | Set-Content -LiteralPath $temporary -Encoding UTF8
    if ([IO.File]::Exists($path)) {
        [IO.File]::Replace($temporary, $path, [NullString]::Value)
    } else {
        [IO.File]::Move($temporary, $path)
    }
}

function Complete-WidgetAction($request, [string]$message) {
    Save-WidgetActionJson $WidgetResultPath @{ id = $request.id; message = $message }
    Remove-Item -LiteralPath $WidgetRequestPath
}

function Invoke-WidgetAttendanceAction {
    if (-not (Test-Path -LiteralPath $WidgetRequestPath)) { return }
    $request = Get-Content -LiteralPath $WidgetRequestPath -Raw | ConvertFrom-Json
    if ($request.id -notmatch '^[0-9a-f]{32}$' -or $request.command -notin 'break', 'resume') {
        Complete-WidgetAction $request 'Invalid attendance request.'
        return
    }
    if ($request.event -and $request.event.userId -ne $cfg.email) {
        Complete-WidgetAction $request 'The signed-in One Desk account changed.'
        return
    }
    if (-not $request.event -and [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - [long]$request.requestedAt -gt 90000) {
        Complete-WidgetAction $request 'Request expired. Check your status and try again.'
        return
    }

    if ($request.stage -ne 'applied') {
        $uri = "$DbUrl/worksync/active_sessions/$UserKey.json?auth=$(Get-IdToken)"
        $response = Invoke-WebRequest -UseBasicParsing -Method Get -Uri $uri -TimeoutSec 10 -Headers @{ 'X-Firebase-ETag' = 'true' }
        $session = $response.Content | ConvertFrom-Json
        if ($session.widgetActionId -ne $request.id) {
            $now = [DateTimeOffset]::Now
            $timestamp = $now.ToUnixTimeMilliseconds()
            $date = $now.ToString('yyyy-MM-dd')
            if ($timestamp - [long]$request.requestedAt -gt 90000) {
                Complete-WidgetAction $request 'Request expired. Check your status and try again.'
                return
            }
            $expectedState = if ($request.command -eq 'break') { 'running' } else { 'paused' }
            if ($session.state -ne $expectedState -or ($session.date -and $session.date -ne $date) -or
                [long]$session.checkInTime -le 0 -or [long]$session.checkInTime -ne [long]$request.checkInTime -or
                ($expectedState -eq 'paused' -and ([long]$session.breakStartTime -le 0 -or [long]$session.breakStartTime -ne [long]$request.breakStartTime))) {
                Complete-WidgetAction $request 'Attendance changed. Check your status and try again.'
                Update-Session
                return
            }
            $etag = $response.Headers['ETag']
            if (-not $etag) { throw 'Attendance response is missing its version.' }

            $duration = 0L
            if ($request.command -eq 'break') {
                $eventType = 'break_start'
                $session.state = 'paused'
                $session | Add-Member -NotePropertyName breakStartTime -NotePropertyValue $timestamp -Force
            } else {
                $eventType = 'break_end'
                $duration = [Math]::Max(0L, $timestamp - [long]$session.breakStartTime)
                $session.state = 'running'
                $session.PSObject.Properties.Remove('breakStartTime')
                $session | Add-Member -NotePropertyName totalBreakDuration -NotePropertyValue ([long]$session.totalBreakDuration + $duration) -Force
            }
            $session | Add-Member -NotePropertyName updatedAt -NotePropertyValue $timestamp -Force
            $session | Add-Member -NotePropertyName widgetActionId -NotePropertyValue $request.id -Force
            $event = @{
                userId = [string]$cfg.email; userName = [string]$session.userName
                type = $eventType; timestamp = $timestamp; duration = $duration; date = $date
            }
            # Keep the event across a lost response or restart. Rewriting its
            # deterministic key is safe if the event write needs a retry.
            $request | Add-Member -NotePropertyName event -NotePropertyValue $event -Force
            Save-WidgetActionJson $WidgetRequestPath $request
            $options = @{
                UseBasicParsing = $true; Method = 'Put'; Uri = $uri; TimeoutSec = 10
                Headers = @{ 'If-Match' = $etag }; ContentType = 'application/json; charset=utf-8'
                Body = [Text.Encoding]::UTF8.GetBytes(($session | ConvertTo-Json -Depth 8 -Compress))
            }
            try { $null = Invoke-WebRequest @options } catch {
                if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 412) {
                    Complete-WidgetAction $request 'Attendance changed. Check your status and try again.'
                    Update-Session
                    return
                }
                throw
            }
        }
        $request | Add-Member -NotePropertyName stage -NotePropertyValue 'applied' -Force
        Save-WidgetActionJson $WidgetRequestPath $request
        Update-Session
    }

    Invoke-Db 'PUT' "worksync/attendance_events/widget_$($request.id)" $request.event | Out-Null
    $message = if ($request.command -eq 'break') { 'Break started.' } else { 'Work resumed.' }
    Complete-WidgetAction $request $message
}
