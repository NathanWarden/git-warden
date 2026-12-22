# Read counters only for the Electron process IDs supplied by the benchmark.
$ErrorActionPreference = 'Stop'
$category = [System.Diagnostics.PerformanceCounterCategory]::new('GPU Process Memory')
$marker = Join-Path $env:WARDEN_MEMORY_ROOT 'stage'
while ($true) {
    Start-Sleep -Milliseconds 150
    try { $stage, $ids = [IO.File]::ReadAllText($marker).Split(':') } catch { continue }
    if ($stage -eq 'end') { break }
    if (!$ids) { continue }
    $processes = $ids.Split(',')
    $data = $category.ReadCategory()
    $dedicated = 0L
    $shared = 0L
    $privateBytes = 0L
    $found = $false
    foreach ($id in $processes) {
        try {
            $proc = [Diagnostics.Process]::GetProcessById([int]$id)
            $privateBytes += $proc.PrivateMemorySize64
            $proc.Dispose()
        } catch { continue }
    }
    foreach ($key in $data['Dedicated Usage'].Keys) {
        if ($key -match '^pid_(\d+)_' -and $processes -contains $Matches[1]) {
            $dedicated += $data['Dedicated Usage'][$key].RawValue
            $shared += $data['Shared Usage'][$key].RawValue
            $found = $true
        }
    }
    if ($found) {
        $time = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        [Console]::WriteLine("$time,$stage,$privateBytes,$dedicated,$shared")
    }
}
