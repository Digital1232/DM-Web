# One Desk Storage Scanner - helper dot-sourced by agent.ps1
#
# Scans all fixed drives on this PC and writes drive/folder summaries directly
# to Firebase at worksync/file_systems/<systemId> in the exact schema used by
# One Desk > File Manager.
#
# Rules:
#   - C: drive: records total and used storage size ONLY (no folder scanning).
#   - All other fixed drives (D:, E:, F:, ...): scans top-level folders and
#     one level of subfolders, computes size, file count, dominant file type,
#     date range, and auto-matches folder names to One Desk clients.
#   - Metadata only: never reads file contents or personal C: folders.
#   - Keep this file ASCII-only: Windows PowerShell 5.1 reads BOM-less files as ANSI.

$StorageScanIntervalHours = 6
$StorageStartupDelaySeconds = 60
$StorageStatePath = Join-Path $Dir 'storage-scan.json'
$StorageTriggerPath = Join-Path $Dir 'storage-scan-trigger.json'
$StorageScanInProgress = $false
$StorageLastScanAt = [DateTime]::MinValue
$StorageLastHandledRequest = [int64]0
$StorageAgentStartedAt = Get-Date

$StorageMaxSubfolderDepth = 3  # 1 = subfolder, 2 = sub-subfolder, 3 = sub-sub-subfolder
$StorageSkipFolderRegex = '^(\$RECYCLE\.BIN|System Volume Information|Recovery|MSOCache|Config\.Msi|node_modules|\.git|\.vscode|__pycache__|Media Cache|Media Cache Files|Peak Files|Adobe Premiere Pro Auto-Save|Adobe After Effects Auto-Save|Common Files|WindowsApps|WpSystem|Program Files|Program Files \(x86\)|Windows)$'

$StorageExtMap = @{
    '.mp4' = 'Video'; '.mov' = 'Video'; '.avi' = 'Video'; '.mkv' = 'Video'; '.wmv' = 'Video'
    '.mxf' = 'Video'; '.mts' = 'Video'; '.webm' = 'Video'; '.prproj' = 'Video'; '.aep' = 'Video'
    '.braw' = 'Video'; '.r3d' = 'Video'; '.flv' = 'Video'; '.m4v' = 'Video'; '.mpg' = 'Video'
    '.psd' = 'Design'; '.ai' = 'Design'; '.eps' = 'Design'; '.indd' = 'Design'; '.xd' = 'Design'
    '.fig' = 'Design'; '.sketch' = 'Design'; '.cdr' = 'Design'; '.svg' = 'Design'; '.psb' = 'Design'
    '.jpg' = 'Images'; '.jpeg' = 'Images'; '.png' = 'Images'; '.webp' = 'Images'; '.gif' = 'Images'
    '.tif' = 'Images'; '.tiff' = 'Images'; '.bmp' = 'Images'; '.heic' = 'Images'; '.raw' = 'Images'
    '.cr2' = 'Images'; '.cr3' = 'Images'; '.nef' = 'Images'; '.arw' = 'Images'; '.dng' = 'Images'
    '.mp3' = 'Audio'; '.wav' = 'Audio'; '.aac' = 'Audio'; '.flac' = 'Audio'; '.m4a' = 'Audio'
    '.ogg' = 'Audio'; '.wma' = 'Audio'; '.aiff' = 'Audio'
    '.pdf' = 'Documents'; '.doc' = 'Documents'; '.docx' = 'Documents'; '.xls' = 'Documents'
    '.xlsx' = 'Documents'; '.ppt' = 'Documents'; '.pptx' = 'Documents'; '.txt' = 'Documents'
    '.csv' = 'Documents'; '.rtf' = 'Documents'
}

$StorageFallbackClients = @(
    '3Jo Toys', 'Aladi Ezhilvanan', 'Ashmithashree', 'DreamDaa', 'Einstein',
    'Genesys', 'GVR', 'Hanith Citroen', 'Iniya', 'IVN', 'Juliet',
    'Modren Precast', 'Mopower', 'Mr.Millet', 'Muva Herbals', 'Nivetha',
    'Nivetha Interior', 'Nivya', 'NTT', 'PG Constructions', 'Quade',
    'Ramachandran', 'SalesNaany', 'SES', 'SKM', 'University', 'UTM',
    'Vilpower', 'Vilpower DM', 'VTM', 'Vyan'
)

function Load-StorageScanState {
    if (-not (Test-Path $StorageStatePath)) { return }
    try {
        $st = Get-Content -LiteralPath $StorageStatePath -Raw | ConvertFrom-Json
        if ($st.lastScanUtcMs) {
            $script:StorageLastScanAt = [DateTimeOffset]::FromUnixTimeMilliseconds([int64]$st.lastScanUtcMs).LocalDateTime
        }
        if ($st.lastHandledRequest) {
            $script:StorageLastHandledRequest = [int64]$st.lastHandledRequest
        }
    } catch {
        Write-Log "Ignoring unreadable storage-scan state: $($_.Exception.Message)"
    }
}

function Save-StorageScanState([int64]$scanUtcMs, [int64]$reqUtcMs, [string]$systemId, [string]$status, [string]$ip, $driveSummary, [int]$folderCount, [string]$errMsg) {
    try {
        @{
            lastScanUtcMs = $scanUtcMs
            lastHandledRequest = $reqUtcMs
            systemId = $systemId
            status = $status
            machine = $Machine
            ip = $ip
            folderCount = $folderCount
            drives = @($driveSummary)
            error = $errMsg
        } | ConvertTo-Json -Depth 5 -Compress | Set-Content -LiteralPath $StorageStatePath -Encoding UTF8
    } catch { }
}

function Get-LocalIPv4Address {
    try {
        $ip = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop |
            Where-Object {
                $_.IPAddress -notlike '127.*' -and
                $_.IPAddress -notlike '169.254.*' -and
                $_.PrefixOrigin -ne 'WellKnown' -and
                $_.InterfaceAlias -notmatch 'vEthernet|Loopback|Virtual|VMware|VirtualBox'
            } |
            Sort-Object -Property InterfaceMetric |
            Select-Object -First 1 -ExpandProperty IPAddress
        if ($ip) { return [string]$ip }
    } catch { }
    try {
        $ips = [System.Net.Dns]::GetHostAddresses([System.Net.Dns]::GetHostName()) |
            Where-Object { $_.AddressFamily -eq 'InterNetwork' -and $_.IPAddressToString -notlike '127.*' -and $_.IPAddressToString -notlike '169.254.*' }
        if ($ips) { return [string]$ips[0].IPAddressToString }
    } catch { }
    return ''
}

function Normalize-ClientText([string]$text) {
    if (-not $text) { return '' }
    $t = $text.ToLowerInvariant()
    # Strip trailing/embedded years like 2024, 2025, 2026 so Vilpower_2026 matches Vilpower
    $t = $t -replace '\b20\d{2}\b', ''
    $t = $t -replace '[^a-z0-9]+', ''
    return $t
}

function Get-StorageClientCatalog {
    $clients = New-Object System.Collections.Generic.List[string]
    try {
        $remote = Invoke-Db 'GET' 'worksync/settings/custom_clients' $null
        if ($remote) {
            if ($remote -is [System.Array]) {
                foreach ($c in $remote) {
                    $s = [string]$c
                    if ($s -and $s.Trim()) { [void]$clients.Add($s.Trim()) }
                }
            } elseif ($remote.PSObject -and $remote.PSObject.Properties) {
                foreach ($prop in $remote.PSObject.Properties) {
                    $s = [string]$prop.Value
                    if ($s -and $s.Trim()) { [void]$clients.Add($s.Trim()) }
                }
            }
        }
    } catch {
        Write-Log "Storage scan: could not read custom_clients, using fallback list."
    }
    if ($clients.Count -eq 0) {
        foreach ($c in $StorageFallbackClients) { [void]$clients.Add($c) }
    }
    return $clients
}

function Get-StorageFolderOverrides {
    $map = @{}
    try {
        $remote = Invoke-Db 'GET' 'worksync/settings/file_system_folder_map' $null
        if ($remote -and $remote.PSObject) {
            foreach ($prop in $remote.PSObject.Properties) {
                $k = ([string]$prop.Name).ToLowerInvariant().Trim()
                $v = [string]$prop.Value
                if ($k -and $v) { $map[$k] = $v.Trim() }
            }
        }
    } catch { }
    return $map
}

function Resolve-FolderClient([string]$folderName, [string]$fullPath, $clientList, $overrideMap) {
    # 1. Exact manual override by path or folder name
    $pathKey = $fullPath.ToLowerInvariant().Trim()
    $nameKey = $folderName.ToLowerInvariant().Trim()
    if ($overrideMap.ContainsKey($pathKey)) { return $overrideMap[$pathKey] }
    if ($overrideMap.ContainsKey($nameKey)) { return $overrideMap[$nameKey] }

    $normFolder = Normalize-ClientText $folderName
    if (-not $normFolder) { return $folderName }

    # 2. Exact normalized match against One Desk client list
    $skipGeneric = @('client', 'discussion', 'internal', 'learning', 'others', 'other')
    $bestMatch = ''
    $bestLen = 0
    foreach ($c in $clientList) {
        $normC = Normalize-ClientText $c
        if (-not $normC -or $skipGeneric -contains $normC) { continue }
        if ($normFolder -eq $normC) { return $c }
        # 3. Substring match (prefer longest matching client name; min length 3)
        if ($normC.Length -ge 3 -and $normFolder.Contains($normC) -and $normC.Length -gt $bestLen) {
            $bestMatch = $c
            $bestLen = $normC.Length
        }
    }
    if ($bestMatch) { return $bestMatch }

    # 4. Keep original folder name if unrecognized
    return $folderName
}

function Get-DominantFileType($typeCounts) {
    if (-not $typeCounts -or $typeCounts.Count -eq 0) { return 'Mixed' }
    $total = 0
    $bestType = 'Mixed'
    $bestCount = 0
    foreach ($k in $typeCounts.Keys) {
        $c = [int]$typeCounts[$k]
        $total += $c
        if ($c -gt $bestCount) {
            $bestCount = $c
            $bestType = $k
        }
    }
    if ($total -eq 0) { return 'Mixed' }
    if (($bestCount / $total) -ge 0.45) { return $bestType }
    return 'Mixed'
}

function Format-FolderDateRange([datetime]$minDt, [datetime]$maxDt) {
    if ($maxDt -le [datetime]::MinValue) { return '' }
    $a = $minDt.ToString('yyyy-MM')
    $b = $maxDt.ToString('yyyy-MM')
    if ($a -eq $b) { return $a }
    return "$a - $b"
}

function Measure-DirectoryRecursive([string]$rootPath) {
    $bytes = [int64]0
    $count = 0
    $minDt = [datetime]::MaxValue
    $maxDt = [datetime]::MinValue
    $typeCounts = @{}

    $queue = New-Object 'System.Collections.Generic.Queue[string]'
    $queue.Enqueue($rootPath)

    while ($queue.Count -gt 0) {
        $dir = $queue.Dequeue()

        # Enumerate files safely in this directory
        try {
            foreach ($file in [System.IO.Directory]::EnumerateFiles($dir)) {
                try {
                    $fi = [System.IO.FileInfo]::new($file)
                    if (($fi.Attributes -band [System.IO.FileAttributes]::System) -ne 0) { continue }
                    $bytes += $fi.Length
                    $count++
                    $wt = $fi.LastWriteTime
                    if ($wt -lt $minDt) { $minDt = $wt }
                    if ($wt -gt $maxDt) { $maxDt = $wt }

                    $ext = $fi.Extension.ToLowerInvariant()
                    $t = if ($StorageExtMap.ContainsKey($ext)) { $StorageExtMap[$ext] } else { 'Other' }
                    if ($t -ne 'Other') {
                        if ($typeCounts.ContainsKey($t)) { $typeCounts[$t] = $typeCounts[$t] + 1 }
                        else { $typeCounts[$t] = 1 }
                    }
                } catch { }
            }
        } catch { }

        # Enqueue non-skipped subdirectories
        try {
            foreach ($sub in [System.IO.Directory]::EnumerateDirectories($dir)) {
                try {
                    $di = [System.IO.DirectoryInfo]::new($sub)
                    if (($di.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
                    if (($di.Attributes -band [System.IO.FileAttributes]::System) -ne 0) { continue }
                    if ($di.Name -match $StorageSkipFolderRegex) { continue }
                    $queue.Enqueue($sub)
                } catch { }
            }
        } catch { }
    }

    return @{
        bytes = $bytes
        count = $count
        minDt = $minDt
        maxDt = $maxDt
        typeCounts = $typeCounts
    }
}

function Build-SubfolderTree([string]$folderPath, [string]$clientName, [int]$depth, [int]$maxDepth) {
    $bytes = [int64]0
    $count = 0
    $minDt = [datetime]::MaxValue
    $maxDt = [datetime]::MinValue
    $typeCounts = @{}
    $children = New-Object System.Collections.ArrayList

    # Direct files in this folder
    try {
        foreach ($file in [System.IO.Directory]::EnumerateFiles($folderPath)) {
            try {
                $fi = [System.IO.FileInfo]::new($file)
                if (($fi.Attributes -band [System.IO.FileAttributes]::System) -ne 0) { continue }
                $bytes += $fi.Length
                $count++
                $wt = $fi.LastWriteTime
                if ($wt -lt $minDt) { $minDt = $wt }
                if ($wt -gt $maxDt) { $maxDt = $wt }

                $ext = $fi.Extension.ToLowerInvariant()
                $t = if ($StorageExtMap.ContainsKey($ext)) { $StorageExtMap[$ext] } else { 'Other' }
                if ($t -ne 'Other') {
                    if ($typeCounts.ContainsKey($t)) { $typeCounts[$t] = $typeCounts[$t] + 1 }
                    else { $typeCounts[$t] = 1 }
                }
            } catch { }
        }
    } catch { }

    # Subdirectories
    $subDirs = @()
    try {
        $subDirs = [System.IO.Directory]::EnumerateDirectories($folderPath) | Sort-Object
    } catch { }

    foreach ($subPath in $subDirs) {
        try {
            $sdi = [System.IO.DirectoryInfo]::new($subPath)
            if (($sdi.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
            if (($sdi.Attributes -band [System.IO.FileAttributes]::System) -ne 0) { continue }
            if ($sdi.Name -match $StorageSkipFolderRegex) { continue }

            if ($depth -lt $maxDepth) {
                $res = Build-SubfolderTree $subPath $clientName ($depth + 1) $maxDepth
                $bytes += $res.bytes
                $count += $res.count
                if ($res.minDt -lt $minDt) { $minDt = $res.minDt }
                if ($res.maxDt -gt $maxDt) { $maxDt = $res.maxDt }
                foreach ($tk in $res.typeCounts.Keys) {
                    if ($typeCounts.ContainsKey($tk)) { $typeCounts[$tk] = $typeCounts[$tk] + $res.typeCounts[$tk] }
                    else { $typeCounts[$tk] = $res.typeCounts[$tk] }
                }

                if ($res.count -gt 0 -or $res.bytes -gt 0) {
                    $sz = Convert-BytesToFolderSize $res.bytes
                    $node = [ordered]@{
                        name = $sdi.Name
                        client = $clientName
                        size = $sz.size
                        sizeUnit = $sz.sizeUnit
                        rawSize = $sz.rawSize
                        count = $res.count
                        fileType = Get-DominantFileType $res.typeCounts
                        notes = $subPath
                    }
                    if ($res.children.Count -gt 0) {
                        $node['subfolders'] = @($res.children)
                    }
                    [void]$children.Add($node)
                }
            } else {
                # Beyond max displayed depth: aggregate recursively into parent totals
                $st = Measure-DirectoryRecursive $subPath
                $bytes += $st.bytes
                $count += $st.count
                if ($st.minDt -lt $minDt) { $minDt = $st.minDt }
                if ($st.maxDt -gt $maxDt) { $maxDt = $st.maxDt }
                foreach ($tk in $st.typeCounts.Keys) {
                    if ($typeCounts.ContainsKey($tk)) { $typeCounts[$tk] = $typeCounts[$tk] + $st.typeCounts[$tk] }
                    else { $typeCounts[$tk] = $st.typeCounts[$tk] }
                }
            }
        } catch { }
    }

    return @{
        bytes = $bytes
        count = $count
        minDt = $minDt
        maxDt = $maxDt
        typeCounts = $typeCounts
        children = $children
    }
}

function Convert-BytesToFolderSize([int64]$bytes) {
    $gb = [Math]::Round($bytes / 1GB, 3)
    if ($gb -gt 0 -and $gb -lt 1) {
        return @{
            size = $gb
            sizeUnit = 'MB'
            rawSize = [Math]::Round($bytes / 1MB, 2)
        }
    }
    return @{
        size = [Math]::Round($bytes / 1GB, 2)
        sizeUnit = 'GB'
        rawSize = [Math]::Round($bytes / 1GB, 2)
    }
}

function Find-ExistingFileSystemRecord([string]$email, [string]$machine, [string]$ip) {
    $fallbackId = "agent_${UserKey}_${machine}"
    try {
        $all = Invoke-Db 'GET' 'worksync/file_systems' $null
        if (-not $all -or -not $all.PSObject) { return @{ id = $fallbackId; data = $null } }

        $emailLower = $email.ToLowerInvariant().Trim()
        $machineLower = $machine.ToLowerInvariant().Trim()
        $normIp = ($ip.Trim() -replace '^[\\/]+', '')

        # 1. Prefer an existing non-agent record matched by normalized IP (handles \\192.168.x.x)
        if ($normIp) {
            foreach ($prop in $all.PSObject.Properties) {
                $rec = $prop.Value
                if (-not $rec -or $prop.Name -eq $fallbackId) { continue }
                $recIp = (([string]$rec.ip).Trim() -replace '^[\\/]+', '')
                if ($recIp -and $recIp -eq $normIp) {
                    return @{ id = $prop.Name; data = $rec }
                }
            }
        }

        # 2. Match by ownerEmail or machine (prefer non-fallback records first)
        foreach ($prop in $all.PSObject.Properties) {
            $rec = $prop.Value
            if (-not $rec -or $prop.Name -eq $fallbackId) { continue }
            $recEmail = ([string]$rec.ownerEmail).ToLowerInvariant().Trim()
            $recMachine = ([string]$rec.machine).ToLowerInvariant().Trim()
            if ($recEmail -and $recEmail -eq $emailLower) {
                return @{ id = $prop.Name; data = $rec }
            }
            if ($recMachine -and $recMachine -eq $machineLower) {
                return @{ id = $prop.Name; data = $rec }
            }
        }

        # 3. Exact agent fallback key match
        if ($all.PSObject.Properties.Name -contains $fallbackId) {
            return @{ id = $fallbackId; data = $all.$fallbackId }
        }

        # 4. Match by email local-part against owner/name
        $emailName = ($emailLower -split '@')[0]
        foreach ($prop in $all.PSObject.Properties) {
            $rec = $prop.Value
            if (-not $rec) { continue }
            $owner = ([string]$rec.owner).ToLowerInvariant().Trim()
            $name = ([string]$rec.name).ToLowerInvariant().Trim()
            if ($emailName -and ($owner -eq $emailName -or $name -eq $emailName)) {
                return @{ id = $prop.Name; data = $rec }
            }
        }
    } catch {
        Write-Log "Storage scan: could not read existing file_systems: $($_.Exception.Message)"
    }
    return @{ id = $fallbackId; data = $null }
}

function Invoke-StorageScan([int64]$requestTs) {
    if ($script:StorageScanInProgress) { return }
    $script:StorageScanInProgress = $true
    try {
        $started = Get-Date
        Write-Log "Storage scan started for $($cfg.email) on $Machine"
        $prevMs = if ($script:StorageLastScanAt -gt [datetime]::MinValue) { [int64]([DateTimeOffset]$script:StorageLastScanAt).ToUnixTimeMilliseconds() } else { [int64]0 }
        Save-StorageScanState $prevMs $script:StorageLastHandledRequest '' 'scanning' '' @() 0 ''

        $ip = Get-LocalIPv4Address
        $clientList = Get-StorageClientCatalog
        $overrideMap = Get-StorageFolderOverrides
        $existingRef = Find-ExistingFileSystemRecord $cfg.email $Machine $ip
        $systemId = $existingRef.id
        $existingData = $existingRef.data

        $driveSummary = New-Object System.Collections.ArrayList
        $totalFolderCountAll = 0

        # Preserve any manually edited client label on existing folder paths
        $existingClientByPath = @{}
        if ($existingData -and $existingData.drives) {
            foreach ($dProp in $existingData.drives.PSObject.Properties) {
                $dVal = $dProp.Value
                if ($dVal -and $dVal.folders) {
                    foreach ($f in $dVal.folders) {
                        if ($f.notes -and $f.client) {
                            $existingClientByPath[([string]$f.notes).ToLowerInvariant().Trim()] = [string]$f.client
                        }
                    }
                }
            }
        }

        $drives = [ordered]@{}
        $totalAllGb = 0.0

        Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Sort-Object DeviceID | ForEach-Object {
            $deviceId = [string]$_.DeviceID # e.g. "C:" or "D:"
            if (-not $deviceId) { return }
            $totalBytes = [int64]$_.Size
            $freeBytes = [int64]$_.FreeSpace
            $usedBytes = [int64]($totalBytes - $freeBytes)
            $totalGb = [Math]::Round($totalBytes / 1GB, 2)
            $usedGb = [Math]::Round($usedBytes / 1GB, 2)
            $totalAllGb += $totalGb

            # Rule: For C: drive, store ONLY storage size (no folder scanning)
            if ($deviceId.ToUpperInvariant() -eq 'C:') {
                $drives[$deviceId] = [ordered]@{
                    total = $totalGb
                    used = $usedGb
                    free = [Math]::Round($freeBytes / 1GB, 2)
                    label = [string]$_.VolumeName
                    folders = @()
                }
                [void]$driveSummary.Add([ordered]@{
                    id = $deviceId
                    totalGb = $totalGb
                    usedGb = $usedGb
                    pct = if ($totalGb -gt 0) { [int][Math]::Round(($usedGb / $totalGb) * 100) } else { 0 }
                    folders = 0
                    sizeOnly = $true
                })
                return
            }

            # For all other drives (D:, E:, F:, ...), scan top-level folders + 1 level of subfolders
            $folders = New-Object System.Collections.ArrayList
            $rootDir = "$deviceId\"
            if (Test-Path -LiteralPath $rootDir) {
                $topDirs = @()
                try {
                    $topDirs = [System.IO.Directory]::EnumerateDirectories($rootDir) | Sort-Object
                } catch { }

                foreach ($topPath in $topDirs) {
                    try {
                        $di = [System.IO.DirectoryInfo]::new($topPath)
                        if (($di.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
                        if (($di.Attributes -band [System.IO.FileAttributes]::System) -ne 0) { continue }
                        if ($di.Name -match $StorageSkipFolderRegex) { continue }

                        $folderName = $di.Name
                        $pathKey = $topPath.ToLowerInvariant().Trim()
                        $clientName = if ($overrideMap.ContainsKey($pathKey)) {
                            $overrideMap[$pathKey]
                        } elseif ($overrideMap.ContainsKey($folderName.ToLowerInvariant())) {
                            $overrideMap[$folderName.ToLowerInvariant()]
                        } elseif ($existingClientByPath.ContainsKey($pathKey)) {
                            $existingClientByPath[$pathKey]
                        } else {
                            Resolve-FolderClient $folderName $topPath $clientList $overrideMap
                        }

                        # Measure folder recursively and capture subfolder tree up to $StorageMaxSubfolderDepth
                        $tree = Build-SubfolderTree $topPath $clientName 0 $StorageMaxSubfolderDepth
                        $fSize = Convert-BytesToFolderSize $tree.bytes
                        [void]$folders.Add([ordered]@{
                            name = $folderName
                            client = $clientName
                            size = $fSize.size
                            sizeUnit = $fSize.sizeUnit
                            rawSize = $fSize.rawSize
                            count = $tree.count
                            fileType = Get-DominantFileType $tree.typeCounts
                            dateRange = Format-FolderDateRange $tree.minDt $tree.maxDt
                            notes = $topPath
                            subfolders = @($tree.children)
                        })
                    } catch { }
                }
            }

            $drives[$deviceId] = [ordered]@{
                total = $totalGb
                used = $usedGb
                free = [Math]::Round($freeBytes / 1GB, 2)
                label = [string]$_.VolumeName
                folders = @($folders)
            }
            $totalFolderCountAll += $folders.Count
            [void]$driveSummary.Add([ordered]@{
                id = $deviceId
                totalGb = $totalGb
                usedGb = $usedGb
                pct = if ($totalGb -gt 0) { [int][Math]::Round(($usedGb / $totalGb) * 100) } else { 0 }
                folders = $folders.Count
                sizeOnly = $false
            })
        }

        $nowMs = [int64]([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
        $displayName = if ($existingData -and $existingData.name) { [string]$existingData.name } else { $env:USERNAME }
        $ownerName = if ($existingData -and $existingData.owner) { [string]$existingData.owner } else { $displayName }
        $sysType = if ($existingData -and $existingData.type) { [string]$existingData.type } else { 'Local Storage' }
        $location = if ($existingData -and $existingData.location) { [string]$existingData.location } else { $Machine }
        $notes = if ($existingData -and $existingData.notes) { [string]$existingData.notes } else { 'Auto-synced by One Desk Desktop Agent' }

        $payload = [ordered]@{
            name = $displayName
            owner = $ownerName
            ownerEmail = [string]$cfg.email
            machine = $Machine
            ip = $ip
            type = $sysType
            location = $location
            notes = $notes
            totalGb = [Math]::Round($totalAllGb, 2)
            drives = $drives
            autoSynced = $true
            lastScannedAt = $nowMs
            updatedAt = $nowMs
        }

        Invoke-Db 'PUT' "worksync/file_systems/$systemId" $payload | Out-Null

        # If we matched an existing non-agent record, remove any stale duplicate agent fallback entry
        $fallbackId = "agent_${UserKey}_${Machine}"
        if ($systemId -ne $fallbackId) {
            try { Invoke-Db 'DELETE' "worksync/file_systems/$fallbackId" $null | Out-Null } catch { }
        }

        $script:StorageLastScanAt = Get-Date
        if ($requestTs -gt $script:StorageLastHandledRequest) {
            $script:StorageLastHandledRequest = $requestTs
        }
        Save-StorageScanState $nowMs $script:StorageLastHandledRequest $systemId 'synced' $ip $driveSummary $totalFolderCountAll ''

        $elapsed = [Math]::Round(((Get-Date) - $started).TotalSeconds, 1)
        Write-Log "Storage scan finished in ${elapsed}s -> worksync/file_systems/$systemId ($($drives.Count) drives)"
    } catch {
        Write-Log "Storage scan failed: $($_.Exception.Message)"
        $prevMs = if ($script:StorageLastScanAt -gt [datetime]::MinValue) { [int64]([DateTimeOffset]$script:StorageLastScanAt).ToUnixTimeMilliseconds() } else { [int64]0 }
        Save-StorageScanState $prevMs $script:StorageLastHandledRequest '' 'error' '' @() 0 $_.Exception.Message
    } finally {
        $script:StorageScanInProgress = $false
    }
}

function Invoke-LocalStorageTriggerIfPending {
    if ($script:StorageScanInProgress) { return }
    if (-not (Test-Path -LiteralPath $StorageTriggerPath)) { return }
    try {
        Remove-Item -LiteralPath $StorageTriggerPath -Force -ErrorAction SilentlyContinue
        Invoke-StorageScan 0
    } catch {
        Write-Log "Local storage trigger failed: $($_.Exception.Message)"
    }
}

function Invoke-StorageScanIfDue {
    if ($script:StorageScanInProgress) { return }

    # 1. Check manual rescan request triggered from One Desk File Manager
    try {
        $reqTs = [int64]0
        $uReq = Invoke-Db 'GET' "worksync/storage_scan_requests/$UserKey" $null
        if ($uReq -and [int64]$uReq -gt $reqTs) { $reqTs = [int64]$uReq }
        $aReq = Invoke-Db 'GET' 'worksync/storage_scan_requests/all' $null
        if ($aReq -and [int64]$aReq -gt $reqTs) { $reqTs = [int64]$aReq }
        if ($reqTs -gt $script:StorageLastHandledRequest) {
            Invoke-StorageScan $reqTs
            return
        }
    } catch { }

    # 2. Scheduled scan: after startup delay, then every $StorageScanIntervalHours hours
    if (((Get-Date) - $script:StorageAgentStartedAt).TotalSeconds -lt $StorageStartupDelaySeconds) { return }
    if (((Get-Date) - $script:StorageLastScanAt).TotalHours -ge $StorageScanIntervalHours) {
        Invoke-StorageScan 0
    }
}
