import gzip
import hashlib
import json
import locale
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
import urllib.parse
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import install

EDITOR = "1.150.0"
EXTENSION = "26.825.51511"
CLI = "0.177.1"
NODE = "24.12.0"
DATA = ROOT / "portable"
HOME = DATA / "codex-home"
VSCODE = DATA / ("vscode-" + EDITOR)
CODE = VSCODE / "Code.exe"
RUNTIME = DATA / ("codex-" + CLI)
EXE = RUNTIME / "bin/codex.exe"
NODE_DIR = DATA / f"node-v{NODE}-win-x64"
USER = VSCODE / "data/user-data/User"
PACKAGES = {
    "node.zip": (f"https://nodejs.org/dist/v{NODE}/{NODE_DIR.name}.zip",
                 "9c125f61ae947b52e779095830f9cac267846a043ef7192183c84016aaad2812"),
    "editor.zip": (f"https://update.code.visualstudio.com/{EDITOR}/win32-x64-archive/stable",
                   "8c9d11299e55e46248c344542a9aa0b4943297ff06665fed4c3033b1c6e30f01"),
    "codex.vsix": (f"https://marketplace.visualstudio.com/_apis/public/gallery/publishers/openai/vsextensions/chatgpt/{EXTENSION}/vspackage?targetPlatform=win32-x64",
                   "8bddc92da7f8f6aa4c59cb3b69565bb07c0ce4f2dc99efccb3f30097452d2164"),
    "cli.tgz": (f"https://registry.npmjs.org/@openai/codex/-/codex-{CLI}-win32-x64.tgz",
                "a458271cc1e2e94968b46fdbe0ee50748656c9d05ea0bed5b4493c94c2f2dd7f"),
}


def digest(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def package(name):
    url, expected = PACKAGES[name]
    target = DATA / "downloads" / name
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.is_file() and digest(target) == expected:
        return target
    print(f"Downloading {name}...", flush=True)
    tmp = target.with_suffix(".part")
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "CodexLocalAgentSetup/4.0.0"})
            with urllib.request.urlopen(req, timeout=150) as response, tmp.open("wb") as stream:
                if not response.url.startswith("https://"):
                    raise ValueError("Insecure download redirect")
                shutil.copyfileobj(response, stream, 1024 * 1024)
            if name.endswith(".vsix"):
                with tmp.open("rb") as stream:
                    packed = stream.read(2) == b"\x1f\x8b"
                if packed:
                    raw = tmp.with_suffix(".gz")
                    tmp.replace(raw)
                    with gzip.open(raw) as stream, tmp.open("wb") as out:
                        shutil.copyfileobj(stream, out, 1024 * 1024)
                    raw.unlink()
            if digest(tmp) != expected:
                raise ValueError(f"{name} SHA-256 mismatch. Installation stopped.")
            tmp.replace(target)
            return target
        except OSError:
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)


def unpack(name, destination):
    if destination.exists():
        return
    src = package(name)
    print(f"Installing {destination.name}...", flush=True)
    with tempfile.TemporaryDirectory(dir=DATA) as stage:
        temp = Path(stage) / "files"
        if name == "cli.tgz":
            with tarfile.open(src) as archive:
                archive.extractall(temp, filter="data")
            temp = temp / "package/vendor/x86_64-pc-windows-msvc"
        else:
            with zipfile.ZipFile(src) as archive:
                archive.extractall(temp)
            if name == "node.zip":
                temp = temp / destination.name
        temp.rename(destination)


def editor_cli(*args):
    cli = next(VSCODE.glob("*/resources/app/out/cli.js"))
    return subprocess.check_output([CODE, cli, *args], env=dict(os.environ, ELECTRON_RUN_AS_NODE="1"),
                                   cwd=VSCODE, timeout=240, text=True, encoding="utf-8", errors="replace")


def setup_editor():
    USER.mkdir(parents=True, exist_ok=True)
    file = USER / "settings.json"
    if not file.exists():
        file.write_text(json.dumps({
            "update.mode": "none", "extensions.autoUpdate": "off", "extensions.autoCheckUpdates": False,
            "chatgpt.cliExecutable": str(EXE), "chatgpt.openOnStartup": True,
            "chatgpt.runCodexInWindowsSubsystemForLinux": False,
            "workbench.startupEditor": "none", "telemetry.telemetryLevel": "off"
        }, ensure_ascii=False, indent=2), encoding="utf-8")
    expected = "openai.chatgpt@" + EXTENSION
    manifest = VSCODE / "data/extensions" / ("openai.chatgpt-" + EXTENSION) / "package.json"
    if not manifest.is_file() or os.getenv("CLA_SETUP_ONLY") == "1":
        ensure_extension(expected)
    ensure_preview_extension()
    version = subprocess.check_output([EXE, "--version"], text=True).strip()
    if version != "codex-cli " + CLI:
        raise RuntimeError("Unexpected Codex CLI version")
    print("Verified", expected, version)


def ensure_preview_extension():
    import preview_package
    expected = f"{preview_package.ID}@{preview_package.VERSION}"
    manifest = VSCODE / "data/extensions" / f"{preview_package.ID}-{preview_package.VERSION}" / "package.json"
    if manifest.is_file() and os.getenv("CLA_SETUP_ONLY") != "1":
        return
    if expected in editor_cli("--list-extensions", "--show-versions").lower().splitlines():
        return
    with tempfile.TemporaryDirectory(dir=DATA) as stage:
        vsix = preview_package.build_preview(stage, ROOT)
        print("Installing " + expected, flush=True)
        print(editor_cli("--install-extension", str(vsix), "--force"))


def ensure_extension(expected):
    if expected not in editor_cli("--list-extensions", "--show-versions").lower().splitlines():
        print("Installing " + expected, flush=True)
        print(editor_cli("--install-extension", str(package("codex.vsix")), "--force"))
        if expected not in editor_cli("--list-extensions", "--show-versions").lower().splitlines():
            raise RuntimeError("The pinned Codex extension is missing")


def environment():
    for name in list(os.environ):
        if name.startswith(("VSCODE_", "CODEX_")) or name in {"ELECTRON_RUN_AS_NODE", "NODE_OPTIONS", "NODE_PATH", "OPENAI_API_KEY", "OPENAI_BASE_URL"}:
            os.environ.pop(name)
    os.environ["CODEX_HOME"] = str(HOME)
    os.environ["VSCODE_PORTABLE"] = str(VSCODE / "data")
    os.environ["PATH"] = os.pathsep.join(map(str, (NODE_DIR, EXE.parent, RUNTIME / "codex-path", os.environ["PATH"])))


def safe(value):
    if not value or any(c in '&|"%<>^!\r\n' or ord(c) < 32 for c in value):
        raise ValueError("Invalid server URL or model ID")
    return value


def origin(value):
    url = install.normalize_upstream(safe(value))
    parsed = urllib.parse.urlsplit(url)
    if parsed.username is not None or parsed.query or parsed.fragment or "\\" in url or " " in url or parsed.port == 0:
        raise ValueError("Enter a server origin without credentials or query parameters")
    return url


def discover(previous=None):
    url = os.getenv("LLAMA_UPSTREAM") or (previous.upstream if previous else "http://127.0.0.1:8080")
    if previous and not os.getenv("LLAMA_UPSTREAM"):
        url = install.prompt("llama.cpp URL", url)
    while True:
        url = origin(url)
        try:
            models = install.probe_models(url)
            break
        except (OSError, RuntimeError, ValueError) as error:
            if not sys.stdin.isatty() or os.getenv("LLAMA_UPSTREAM"):
                raise
            print("Cannot reach llama.cpp.", error)
            url = install.prompt("Start your server and press Enter or type its URL", url)
    model = install.choose_model(models, os.getenv("CLA_MODEL"), sys.stdin.isatty())
    model_id = safe(str(model.get("id") or model.get("name") or "llm"))
    props = install.model_props(url) if len(models) == 1 else {}
    live = int(os.getenv("CLA_CONTEXT") or props.get("default_generation_settings", {}).get("n_ctx")
               or install.model_context(model) or input("Context per server slot in tokens: "))
    if live < 2048:
        raise ValueError("Check the server context per slot")
    profile = install.detect_profile(model_id + " " + str(props.get("model_path", "")), os.getenv("CLA_PROFILE", "auto"))
    language = "Russian" if (locale.getlocale()[0] or "").lower().startswith("ru") else ""
    args = ["--non-interactive", "--skip-probe", "--codex-home", str(HOME), "--upstream", url,
            "--model=" + model_id, "--context-window", str(live), "--profile", profile,
            "--language", os.getenv("CLA_LANGUAGE", language), "--task-plan", "--agent-limit", os.getenv("CLA_AGENT_LIMIT", "1"), "--user-input", "--windows-mxc"]
    if live >= 32000:
        args += ["--usable-context", str(live // 1000 * 1000)]
    if (props.get("modalities") or {}).get("vision") or {"vision", "multimodal"}.intersection(model.get("capabilities") or []) or os.getenv("CLA_VISION") == "1":
        args.append("--vision")
    settings = install.build_settings(install.parser().parse_args(args))
    override = os.getenv("CLA_DISPLAY_NAME", "").strip()
    settings.auto_display_name = len(models) == 1 and not override
    settings.display_name = override or install.model_label(props, model_id)
    return settings


def refresh_label(settings, saved, state):
    catalog = HOME / "model_catalog.json"
    data = json.loads(catalog.read_text(encoding="utf-8"))
    model = next((m for m in data["models"] if m.get("slug") == settings.model), None)
    if not model or model.get("display_name") != settings.display_name:
        return
    override = os.getenv("CLA_DISPLAY_NAME", "").strip()
    legacy = settings.display_name == f"{settings.model} via llama.cpp"
    if not (override or settings.auto_display_name or legacy):
        return
    props = {}
    if not override:
        try:
            models = install.probe_models(settings.upstream, timeout=2.5)
        except (OSError, RuntimeError, ValueError):
            models = []
        if models and (len(models) != 1 or (models[0].get("id") or models[0].get("name")) != settings.model):
            return
        if models:
            props = install.model_props(settings.upstream)
    label = override or install.model_label(props, settings.model)
    if label == settings.display_name and settings.auto_display_name == (not override):
        return
    model["display_name"] = settings.display_name = saved["display_name"] = label
    settings.auto_display_name = saved["auto_display_name"] = not override
    for target, payload in ((catalog, data), (state, {install.MARKER: install.VERSION, **saved})):
        temp = target.with_suffix(".json.tmp")
        temp.write_text(json.dumps(payload, default=str, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        temp.replace(target)


def configure():
    state = HOME / "install-state.json"
    settings = None
    if state.exists():
        saved = json.loads(state.read_text(encoding="utf-8"))
        if not saved.pop(install.MARKER, None):
            raise ValueError("Unrecognized profile. Use a fresh folder.")
        saved["codex_home"] = Path(saved["codex_home"])
        settings = install.Settings(**saved)
        if settings.codex_home != HOME:
            old = settings.codex_home.parent
            for path, before, after in ((HOME / "config.toml", settings.codex_home, HOME),
                                        (HOME / "env.cmd", settings.codex_home, HOME),
                                        (HOME / "env.sh", settings.codex_home, HOME),
                                        (USER / "settings.json", old / EXE.relative_to(DATA), EXE)):
                if not path.is_file():
                    continue
                text = path.read_text(encoding="utf-8")
                changed = text.replace(install.toml_string(str(before))[:-1], install.toml_string(str(after))[:-1]).replace(str(before), str(after))
                if changed != text:
                    install.backup(path)
                    path.write_text(changed, encoding="utf-8")
            saved["codex_home"] = settings.codex_home = HOME
            state.write_text(json.dumps({install.MARKER: install.VERSION, **saved}, default=str, indent=2), encoding="utf-8")
    if not settings or os.getenv("CLA_CONFIGURE") == "1":
        settings = discover(settings)
        install.write_install(settings, force=state.exists(), dry_run=False)
    else:
        refresh_label(settings, saved, state)
    instructions = HOME / "AGENTS.md"
    if not instructions.exists():
        shutil.copyfile(ROOT / "windows/agent-instructions.md", instructions)
    return settings


def proxy_env(settings):
    return {**os.environ, **install.proxy_environment(settings), "QW_CODE_PATH": str(CODE),
            "PROXY_SCRIPT": str(HOME / "proxy.js"), "PROXY_PID_FILE": str(HOME / "proxy.pid"),
            "PROXY_STDOUT": str(HOME / "proxy.stdout.log"), "PROXY_STDERR": str(HOME / "proxy.err.log"),
            "PROXY_WATCHDOG_LOG": str(HOME / "proxy-watchdog.log")}


def healthy(port):
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(f"http://127.0.0.1:{port}/health", timeout=2) as res:
            return bool(json.load(res).get("ok"))
    except (OSError, ValueError):
        return False


def owned(env):
    check = """
$ErrorActionPreference='Stop'
$id = [int](Get-Content -LiteralPath $env:PROXY_PID_FILE -First 1)
$p = Get-CimInstance Win32_Process -Filter "ProcessId=$id"
if ($p.ExecutablePath -ine $env:CLA_NODE -or !$p.CommandLine.TrimEnd('"').EndsWith($env:PROXY_SCRIPT,[StringComparison]::OrdinalIgnoreCase)) { exit 1 }
if (!(Get-NetTCPConnection -State Listen -LocalPort $env:CODEX_PROXY_PORT -LocalAddress 127.0.0.1 -OwningProcess $id)) { exit 1 }
"""
    return subprocess.run(["powershell.exe", "-NoProfile", "-Command", check], timeout=30,
                          env=dict(env, CLA_NODE=str(NODE_DIR / "node.exe")), capture_output=True).returncode == 0


def launch(settings, check=False):
    env = proxy_env(settings)
    port = settings.proxy_port
    node = [NODE_DIR / "node.exe", HOME / "proxy.js"]
    watchdog = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", HOME / "proxy_watchdog.ps1"]
    child = dict(env=env, cwd=HOME, creationflags=subprocess.CREATE_NO_WINDOW, stdin=subprocess.DEVNULL)
    if check:
        for cmd in (node + ["--selftest"], watchdog + ["-SelfTest"], [EXE, "features", "list"]):
            subprocess.run(cmd, check=True, timeout=60, stdout=subprocess.DEVNULL, **child)
    with socket.socket() as sock:
        try:
            sock.bind(("127.0.0.1", port))
            free = True
        except OSError:
            free = False
    process = None
    try:
        if free:
            with open(env["PROXY_STDOUT"], "ab") as out, open(env["PROXY_STDERR"], "ab") as err:
                process = subprocess.Popen(node, stdout=out, stderr=err, **child)
            for _ in range(60):
                if process.poll() is not None:
                    raise RuntimeError("Proxy exited. See portable/codex-home/proxy.err.log")
                if healthy(port):
                    break
                time.sleep(.25)
            else:
                raise RuntimeError("Proxy health check timed out")
            if not check:
                (HOME / "proxy.pid").write_text(str(process.pid), encoding="ascii")
        elif not owned(env) or not healthy(port):
            raise RuntimeError(f"Port {port} is busy. Close this portable editor and run Start-Windows.cmd --configure")
        print(f"Proxy ready on localhost port {port}. Context {settings.usable_context}, compact at {settings.auto_compact}.")
        if check:
            print("Portable checks passed.")
            return
        editor = {k: v for k, v in os.environ.items() if not k.startswith(("LLAMA_", "CLA_"))}
        subprocess.Popen([CODE, "--new-window", "--disable-gpu"], cwd=VSCODE, env=editor,
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.Popen(watchdog, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **child)
        process = None
    finally:
        if process and process.poll() is None:
            process.terminate()
            process.wait(timeout=10)


def main():
    environment()
    HOME.mkdir(parents=True, exist_ok=True)
    for name, folder in (("node.zip", NODE_DIR), ("editor.zip", VSCODE), ("cli.tgz", RUNTIME)):
        unpack(name, folder)
    setup_editor()
    launch(configure(), os.getenv("CLA_SETUP_ONLY") == "1")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as exc:
        sys.exit(str(exc))
