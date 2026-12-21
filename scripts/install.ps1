# Windows PowerShell 5.1 / PowerShell 7+. Run from a trusted copy of this script.
[CmdletBinding()]
param(
    [ValidateNotNullOrEmpty()][string]$Version,
    [ValidateNotNullOrEmpty()][string]$InstallDir,
    [ValidateNotNullOrEmpty()][string]$ZipPath,
    [switch]$SkipDoctor
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$plugin = 'codex-pair'
$legacy = 'antigravity-codex-pair', 'antigravity-codex-bridge', 'codex-app-bridge'
$profileDir = if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }
if (!$InstallDir) { $InstallDir = Join-Path $profileDir ".gemini/config/plugins/$plugin" }

function Get-LocalPath([string]$Path) {
    $absolute = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path)
    $full = [IO.Path]::GetFullPath($absolute)
    if ($full -eq [IO.Path]::GetPathRoot($full)) { return $full }
    return $full.TrimEnd([IO.Path]::DirectorySeparatorChar)
}

function Assert-NoLinks([string]$Path) {
    for ($item = [IO.DirectoryInfo]::new($Path); $item; $item = $item.Parent) {
        # Attributes is -1 for a path that has not been created yet.
        $attributes = $item.Attributes
        if ([int]$attributes -ne -1 -and ($attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Choose an installation path without links or junctions: $item"
        }
    }
}

function Assert-InstallTarget([string]$Path) {
    $dir = [IO.DirectoryInfo]::new($Path)
    if (!$dir.Parent -or $legacy -contains $dir.Name -or [IO.File]::Exists($Path)) {
        throw "Unsafe installation directory: $Path"
    }
    Assert-NoLinks $Path
    $defaultData = Join-Path $profileDir ".gemini/antigravity/plugin_data"
    foreach ($data in $defaultData, $env:PLUGIN_DATA) {
        if (!$data) { continue }
        $protected = (Get-LocalPath $data) + [IO.Path]::DirectorySeparatorChar
        $dest = $Path + [IO.Path]::DirectorySeparatorChar
        if ($dest.StartsWith($protected, 'OrdinalIgnoreCase') -or $protected.StartsWith($dest, 'OrdinalIgnoreCase')) {
            throw "Installation directory overlaps PLUGIN_DATA: $Path"
        }
    }
    if ($dir.Exists -and $dir.GetFileSystemInfos().Length) {
        Assert-PluginManifest $Path
    }
}

function Assert-PluginManifest([string]$Path) {
    $file = Join-Path $Path 'plugin.json'
    Assert-NoLinks $file
    if (![IO.File]::Exists($file)) { throw "Missing plugin.json in $Path" }
    $json = [IO.File]::ReadAllText($file, [Text.UTF8Encoding]::new($false, $true))
    $manifest = ConvertFrom-Json -InputObject $json
    if (!$json.TrimStart().StartsWith('{') -or $manifest.PSObject.Properties.Name -cnotcontains 'name' -or
        $manifest.name -isnot [string] -or $manifest.name -cne $plugin) {
        throw "Expected plugin.json with name '$plugin' in $Path"
    }
}

# Inspect one directory at a time so a junction is rejected before descending.
# Parents precede children. Each relative path maps to whether it is a directory.
function Get-InstallTree([string]$Root) {
    $tree = [Collections.Specialized.OrderedDictionary]::new([StringComparer]::Ordinal)
    $pending = [Collections.Generic.Stack[IO.DirectoryInfo]]::new()
    $pending.Push([IO.DirectoryInfo]::new($Root))
    while ($pending.Count) {
        $dir = $pending.Pop()
        Assert-NoLinks $dir.FullName
        foreach ($item in $dir.GetFileSystemInfos()) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw "Refusing to replace a link or junction: $($item.FullName)"
            }
            $isDirectory = $item -is [IO.DirectoryInfo]
            $tree.Add($item.FullName.Substring($Root.Length + 1), $isDirectory)
            if ($isDirectory) { $pending.Push($item) }
        }
    }
    return $tree
}

function Add-InstallEntry($Source, $Destination, $Name, $IsDirectory, [switch]$Move) {
    $from = [IO.Path]::Combine($Source, $Name)
    $to = [IO.Path]::Combine($Destination, $Name)
    Assert-NoLinks $from
    Assert-NoLinks $to
    if ($IsDirectory) { [void][IO.Directory]::CreateDirectory($to) }
    elseif ($Move) { [IO.File]::Move($from, $to) }
    else { [IO.File]::Copy($from, $to) }
}

function Remove-InstallEntry($Root, $Name, $IsDirectory) {
    $path = [IO.Path]::Combine($Root, $Name)
    Assert-NoLinks $path
    if ($IsDirectory) { [IO.Directory]::Delete($path) }
    else { [IO.File]::Delete($path) }
}

function Install-InPlace($Target, $Stage, $Backup, $Original, [ref]$KeepBackup) {
    $retry = 'Disable Codex Pair in Antigravity or close Antigravity, then retry.'
    $incoming = Get-InstallTree $Stage
    # A file named "keys" would shadow the dictionary's Keys property.
    $names = @($Original.psbase.Keys)
    try {
        [void][IO.Directory]::CreateDirectory($Backup)
        foreach ($name in $names) {
            Add-InstallEntry $Target $Backup $name $Original[$name]
        }
    } catch { throw "Could not back up the plugin. Installation unchanged. $retry $_" }

    # Record only completed changes. A locked file that could not be removed
    # is still the original and must not block restoration of other files.
    $removed = [Collections.Generic.Stack[string]]::new()
    $added = [Collections.Generic.Stack[string]]::new()
    $KeepBackup.Value = $true
    try {
        # Remove stale entries and file/directory conflicts, children first.
        [array]::Reverse($names)
        foreach ($name in $names) {
            if ($incoming[$name] -eq $Original[$name]) { continue }
            Remove-InstallEntry $Target $name $Original[$name]
            $removed.Push($name)
        }
        foreach ($name in $incoming.psbase.Keys) {
            if ($Original[$name] -eq $incoming[$name]) {
                if ($incoming[$name]) { continue }
                Remove-InstallEntry $Target $name $false
                $removed.Push($name)
            }
            # Same-volume moves avoid leaving partially copied files on failure.
            Add-InstallEntry $Stage $Target $name $incoming[$name] -Move
            $added.Push($name)
        }
    } catch {
        $failure = "Could not update '$name'. $_"
        try {
            foreach ($name in $added) { Remove-InstallEntry $Target $name $incoming[$name] }
            foreach ($name in $removed) { Add-InstallEntry $Backup $Target $name $Original[$name] }
        } catch {
            throw "In-place update and rollback failed. Recover the previous installation from '$Backup'. $retry $failure Could not restore '$name'. $_"
        }
        $KeepBackup.Value = $false
        throw "In-place update failed. Restored the previous installation. $retry $failure"
    }
    $KeepBackup.Value = $false
}

function Assert-DownloadUrl([uri]$Url) {
    if (!$Url.IsAbsoluteUri -or !($Url.Scheme -eq 'https' -or ($Url.Scheme -eq 'http' -and $Url.IsLoopback))) {
        throw 'Use an HTTPS release URL or a local HTTP test server.'
    }
}

function Get-ReleaseZip([string]$Destination) {
    $api = $env:CODEX_PAIR_RELEASES_API
    if (!$api) { $api = 'https://api.github.com/repos/kks2385/antigravity-codex-pair/releases' }
    $route = if ($Version) { 'tags/' + [uri]::EscapeDataString($Version) } else { 'latest' }
    $url = $api.TrimEnd('/') + '/' + $route
    Assert-DownloadUrl $url
    $release = Invoke-RestMethod -Uri $url -UseBasicParsing -TimeoutSec 30 -UserAgent $plugin
    $assets = @($release.assets | Where-Object { $_.name -cmatch '^codex-pair-[^/\\]+\.zip$' })
    if ($assets.Count -ne 1 -or !$assets[0].browser_download_url) {
        throw "Expected one $plugin-*.zip release asset at $url"
    }
    $download = $assets[0].browser_download_url
    Assert-DownloadUrl $download
    Write-Host "Downloading $download"
    Invoke-WebRequest -Uri $download -UseBasicParsing -TimeoutSec 120 -UserAgent $plugin -OutFile $Destination
}

function Expand-PluginZip([string]$Source, [string]$Stage) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    # Older .NET readers do not check CRCs when extracting a ZIP entry.
    $table = foreach ($i in 0..255) {
        $n = [uint32]$i
        for ($bit = 0; $bit -lt 8; $bit++) {
            if ($n -band 1) { $n = ($n -shr 1) -bxor 3988292384L } else { $n = $n -shr 1 }
        }
        [uint32]$n
    }
    $archive = [IO.Compression.ZipFile]::OpenRead($Source)
    try {
        if (!$archive.GetEntry('plugin.json')) { throw 'Expected plugin.json at the ZIP root.' }
        $size = 0L
        foreach ($entry in $archive.Entries) {
            $name = $entry.FullName
            $size += $entry.Length
            if ($size -gt 64MB -or $archive.Entries.Count -gt 4096) { throw 'Oversized plugin ZIP.' }
            $type = ($entry.ExternalAttributes -shr 16) -band 0xf000
            if ($name -match '(^/|\\|:|//|(^|/)\.{1,2}(/|$)|[. ](/|$)|[\x00-\x1f])' -or
                $type -notin 0, 0x4000, 0x8000 -or ($entry.ExternalAttributes -band 0x400)) {
                throw "Unsafe ZIP entry: $name"
            }
            if ($name.EndsWith('/')) { continue }
            $file = [IO.Path]::Combine($Stage, $name)
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file))
            $inputStream = $entry.Open()
            try {
                $bytes = [byte[]]::new($entry.Length)
                $pos = 0
                while ($pos -lt $bytes.Length) {
                    $read = $inputStream.Read($bytes, $pos, $bytes.Length - $pos)
                    if (!$read) { throw "Truncated ZIP entry: $name" }
                    $pos += $read
                }
                if ($inputStream.ReadByte() -ne -1) { throw "Invalid ZIP size: $name" }
            } finally { $inputStream.Dispose() }
            $crc = [uint32]::MaxValue
            foreach ($byte in $bytes) { $crc = ($crc -shr 8) -bxor $table[($crc -bxor $byte) -band 255] }
            # ZipArchiveEntry.Crc32 was not public on .NET Framework.
            $expected = if ($entry.PSObject.Properties['Crc32']) { $entry.Crc32 } else {
                $entry.GetType().GetField('_crc32', 'Instance,NonPublic').GetValue($entry)
            }
            if (($crc -bxor [uint32]::MaxValue) -ne $expected) { throw "Invalid ZIP CRC: $name" }
            $out = [IO.File]::Open($file, [IO.FileMode]::CreateNew)
            try { $out.Write($bytes, 0, $bytes.Length) } finally { $out.Dispose() }
        }
    } finally { $archive.Dispose() }
    Assert-PluginManifest $Stage
}

$target = Get-LocalPath $InstallDir
Assert-InstallTarget $target
$parent = [IO.Path]::GetDirectoryName($target)
foreach ($old in $legacy) {
    if ([IO.Directory]::Exists((Join-Path $parent $old))) {
        Write-Warning "Found $old. Save its drafts and disable the old plugin before switching. See README for reverse bridge migration. Its files and data are unchanged."
    }
}

# Stage on the same volume. Never clean up the only remaining copy of an old install.
$work = Join-Path $parent ('.codex-pair-' + [guid]::NewGuid().ToString('N'))
$stage = Join-Path $work 'new'
$backup = Join-Path $work 'old'
[void][IO.Directory]::CreateDirectory($stage)
$moved = $false
$inPlace = $false
$keepBackup = $false
try {
    if ($ZipPath) { $zip = Get-LocalPath $ZipPath } else {
        $zip = Join-Path $work 'release.zip'
        Get-ReleaseZip $zip
    }
    Expand-PluginZip $zip $stage
    # Recheck just before replacing anything, as the download may take time.
    Assert-InstallTarget $target
    if ([IO.Directory]::Exists($target)) {
        $original = Get-InstallTree $target
        try {
            [IO.Directory]::Move($target, $backup)
            $moved = $true
        } catch [IO.IOException], [UnauthorizedAccessException] {
            # Win32 access denied, sharing violation or lock violation only.
            $cause = $_.Exception.GetBaseException()
            if (($cause -isnot [UnauthorizedAccessException] -and ($cause.HResult -band 0xffff) -notin 5, 32, 33) -or
                ![IO.Directory]::Exists($target) -or [IO.Directory]::Exists($backup)) { throw }
            Write-Warning "Plugin directory in use or access denied. Backing up and updating files in place."
            $inPlace = $true
        }
    }
    if ($inPlace) {
        Install-InPlace $target $stage $backup $original ([ref]$keepBackup)
    } else {
        [IO.Directory]::Move($stage, $target)
        $moved = $false
    }
} finally {
    if ($moved) {
        try { [IO.Directory]::Move($backup, $target) }
        catch { throw "Could not restore the previous installation. Recover it from $backup. $_" }
    }
    if (!$keepBackup) {
        try {
            # File.Copy preserves read-only flags. Clear them only on disposable copies.
            if ($inPlace) {
                foreach ($name in $original.psbase.Keys) {
                    $copy = [IO.FileInfo]::new([IO.Path]::Combine($backup, $name))
                    if ($copy.Exists -and $copy.IsReadOnly) {
                        Assert-NoLinks $copy.FullName
                        $copy.IsReadOnly = $false
                    }
                }
            }
            [IO.Directory]::Delete($work, $true)
        } catch { Write-Warning "Could not remove the temporary directory $work. $_" }
    }
}

Write-Host "Installed $plugin in $target"
if (!$SkipDoctor) {
    $node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($node) {
        $PSNativeCommandUseErrorActionPreference = $false
        foreach ($check in '--version', '--doctor') {
            try {
                & $node.Source (Join-Path $target 'scripts/codex-app-mcp.mjs') $check
                if ($LASTEXITCODE -ne 0) { Write-Warning "Installed. Review $check output and check your Codex CLI sign-in." }
            } catch { Write-Warning "Installed. Could not run $check. $_" }
        }
    } else { Write-Warning 'Install Node.js 18+ to use Codex Pair and run --doctor.' }
}
Write-Host 'Enable Codex Pair in Antigravity under Customizations / Plugins, then reload Antigravity.'
