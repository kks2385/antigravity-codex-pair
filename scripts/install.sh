#!/bin/sh
# Use Python's standard library for JSON, HTTPS and ZIPs, even without Node.js.
set -eu

plugin=antigravity-codex-pair
target=$HOME/.gemini/config/plugins/$plugin
version=
zip=
doctor=yes
usage() {
    echo "Usage: sh install.sh [--version TAG] [--dir DIRECTORY] [--zip FILE] [--skip-doctor]"
}
while [ "$#" -gt 0 ]; do
    case $1 in
        --version|--dir|--zip)
            case ${2:-} in ''|--*) usage >&2; exit 2 ;; esac
            case $1 in
                --version) version=$2 ;;
                --dir) target=$2 ;;
                --zip) zip=$2 ;;
            esac
            shift 2 ;;
        --skip-doctor) doctor=no; shift ;;
        --help|-h) usage; exit 0 ;;
        *) usage >&2; exit 2 ;;
    esac
done

python=python3
if ! command -v python3 >/dev/null 2>&1; then
    python=python
    "$python" -I -c 'import sys; sys.exit(sys.version_info.major != 3)' 2>/dev/null ||
        { echo "Install Python 3 or use the manual ZIP instructions in README." >&2; exit 1; }
fi

"$python" -I - "$plugin" "$target" "$version" "$zip" <<'PY'
import json
import os
from pathlib import Path
import re
import shutil
import stat
import sys
import tempfile
from urllib.parse import quote, urlsplit
from urllib.request import Request, urlopen
from zipfile import ZipFile

_, plugin, directory, version, local_zip = sys.argv
target = Path(os.path.abspath(directory))
legacy = ("antigravity-codex-bridge", "codex-app-bridge")


def check_manifest(folder):
    with (folder / "plugin.json").open(encoding="utf-8-sig") as stream:
        manifest = json.load(stream)
    if not isinstance(manifest, dict) or manifest.get("name") != plugin:
        raise ValueError(f"Expected plugin.json with name '{plugin}' in {folder}")


def check_target():
    if target == target.parent or target.name.lower() in legacy or target.is_symlink():
        raise ValueError(f"Unsafe installation directory: {target}")
    default_data = Path.home() / ".gemini" / "antigravity" / "plugin_data" / plugin
    dest = target.resolve()
    for data in (default_data, os.environ.get("PLUGIN_DATA")):
        if not data:
            continue
        protected = Path(data).resolve()
        if dest == protected or dest in protected.parents or protected in dest.parents:
            raise ValueError(f"Installation directory overlaps PLUGIN_DATA: {target}")
    if target.exists() and any(target.iterdir()):
        check_manifest(target)


def fetch(url):
    parts = urlsplit(url)
    if parts.scheme != "https" and not (parts.scheme == "http" and parts.hostname in ("localhost", "127.0.0.1", "::1")):
        raise ValueError("Use an HTTPS release URL or a local HTTP test server.")
    return urlopen(Request(url, headers={"User-Agent": plugin}), timeout=60)


def download(path):
    api = os.environ.get("CODEX_PAIR_RELEASES_API") or "https://api.github.com/repos/kks2385/antigravity-codex-pair/releases"
    route = "tags/" + quote(version, safe="") if version else "latest"
    url = api.rstrip("/") + "/" + route
    with fetch(url) as response:
        assets = [a for a in json.load(response)["assets"]
                  if re.fullmatch(r"antigravity-codex-pair-[^/\\]+\.zip", a["name"])]
    if len(assets) != 1 or not assets[0].get("browser_download_url"):
        raise ValueError(f"Expected one {plugin}-*.zip release asset at {url}")
    asset = assets[0]["browser_download_url"]
    print(f"Downloading {asset}", flush=True)
    with fetch(asset) as response, path.open("xb") as output:
        shutil.copyfileobj(response, output)


def unpack(path, stage):
    with ZipFile(path) as archive:
        entries = archive.infolist()
        if len(entries) > 4096 or sum(e.file_size for e in entries) > 64 * 1024 * 1024:
            raise ValueError("Oversized plugin ZIP.")
        if "plugin.json" not in archive.namelist():
            raise ValueError("Expected plugin.json at the ZIP root.")
        for entry in entries:
            name = entry.orig_filename
            kind = stat.S_IFMT(entry.external_attr >> 16)
            if (kind not in (0, stat.S_IFREG, stat.S_IFDIR) or
                    re.search(r"(^/|\\|:|//|(^|/)\.{1,2}(/|$)|[. ](/|$)|[\x00-\x1f])", name)):
                raise ValueError(f"Unsafe ZIP entry: {name!r}")
            if entry.is_dir():
                continue
            dest = stage / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            # Read through EOF for CRC validation. Never follow or create archive links.
            with archive.open(entry) as source, dest.open("xb") as output:
                shutil.copyfileobj(source, output)
    check_manifest(stage)


def install():
    check_target()
    for old in legacy:
        if (target.parent / old).is_dir():
            print(f"Found {old}. Save its drafts and disable the old plugin before switching. "
                  "See README for reverse bridge migration. Its files and data are unchanged.")
    target.parent.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix=".codex-pair-", dir=str(target.parent)))
    stage, backup = work / "new", work / "old"
    installed = False
    try:
        path = Path(local_zip) if local_zip else work / "release.zip"
        if not local_zip:
            download(path)
        unpack(path, stage)
        check_target()
        if target.exists():
            target.rename(backup)
        stage.rename(target)
        installed = True
    finally:
        if not installed and backup.exists():
            try:
                backup.rename(target)
            except OSError as error:
                raise RuntimeError(f"Could not restore the previous installation. Recover it from {backup}") from error
        shutil.rmtree(work)


try:
    install()
except Exception as error:
    sys.exit(f"Codex Pair: {error}")
PY

echo "Installed $plugin in $target"
if [ "$doctor" = yes ]; then
    if command -v node >/dev/null 2>&1; then
        for check in --version --doctor; do
            node "$target/scripts/codex-app-mcp.mjs" "$check" ||
                echo "Installed. Review $check output and check your Codex CLI sign-in." >&2
        done
    else
        echo "Install Node.js 18+ to use Codex Pair and run --doctor." >&2
    fi
fi
echo "Enable Codex Pair in Antigravity under Customizations / Plugins, then reload Antigravity."
