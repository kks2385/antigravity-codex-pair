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
$plugin = 'antigravity-codex-pair'
$legacy = 'antigravity-codex-bridge', 'codex-app-bridge'
$profileDir = if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }
if (!$InstallDir) { $InstallDir = Join-Path $profileDir ".gemini/config/plugins/$plugin" }

function Get-LocalPath([string]$Path) {
    $absolute = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path)
    $full = [IO.Path]::GetFullPath($absolute)
    if ($full -eq [IO.Path]::GetPathRoot($full)) { return $full }
    return $full.TrimEnd([IO.Path]::DirectorySeparatorChar)
}

function Assert-InstallTarget([string]$Path) {
    $dir = [IO.DirectoryInfo]::new($Path)
    if (!$dir.Parent -or $legacy -contains $dir.Name -or [IO.File]::Exists($Path)) {
        throw "Unsafe installation directory: $Path"
    }
    for ($item = $dir; $item; $item = $item.Parent) {
        if ($item.Exists -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Choose an installation path without links or junctions: $item"
        }
    }
    $defaultData = Join-Path $profileDir ".gemini/antigravity/plugin_data/$plugin"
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
    if (![IO.File]::Exists($file)) { throw "Missing plugin.json in $Path" }
    $json = [IO.File]::ReadAllText($file, [Text.UTF8Encoding]::new($false, $true))
    $manifest = ConvertFrom-Json -InputObject $json
    if (!$json.TrimStart().StartsWith('{') -or $manifest.PSObject.Properties.Name -cnotcontains 'name' -or
        $manifest.name -isnot [string] -or $manifest.name -cne $plugin) {
        throw "Expected plugin.json with name '$plugin' in $Path"
    }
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
    $assets = @($release.assets | Where-Object { $_.name -cmatch '^antigravity-codex-pair-[^/\\]+\.zip$' })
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
$installed = $false
try {
    if ($ZipPath) { $zip = Get-LocalPath $ZipPath } else {
        $zip = Join-Path $work 'release.zip'
        Get-ReleaseZip $zip
    }
    Expand-PluginZip $zip $stage
    # Recheck just before replacing anything, as the download may take time.
    Assert-InstallTarget $target
    if ([IO.Directory]::Exists($target)) { [IO.Directory]::Move($target, $backup) }
    [IO.Directory]::Move($stage, $target)
    $installed = $true
} finally {
    if (!$installed -and [IO.Directory]::Exists($backup)) {
        try { [IO.Directory]::Move($backup, $target) }
        catch { throw "Could not restore the previous installation. Recover it from $backup. $_" }
    }
    [IO.Directory]::Delete($work, $true)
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
