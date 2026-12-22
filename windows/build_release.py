import hashlib
from pathlib import Path
import subprocess
import sys
import zipfile


def build(destination):
    root = Path(__file__).resolve().parents[1]
    destination.mkdir(parents=True, exist_ok=True)
    name = "codex-local-agent-v3.2.0"
    archive = destination / (name + ".zip")
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
    subprocess.run(["git", "archive", "--format=zip", "--prefix=" + name + "/", "-o", archive, revision],
                   cwd=root, check=True)
    with zipfile.ZipFile(archive) as payload:
        template = payload.read(name + "/windows/setup.cmd.in").decode("ascii")
        if payload.testzip() or name + "/Start-Windows.cmd" not in payload.namelist():
            raise ValueError("Invalid archive")
    sha = hashlib.sha256(archive.read_bytes()).hexdigest()
    script = template.replace("@HASH@", sha).replace("@BUILD@", revision[:12])
    target = destination / "Install-Windows.cmd"
    target.write_text(script.replace("\r\n", "\n"), encoding="ascii", newline="\r\n")
    print(archive.name, sha)
    print(target.name, hashlib.sha256(target.read_bytes()).hexdigest())


if __name__ == "__main__":
    build(Path(sys.argv[1]).resolve())
