import json
from pathlib import Path
import zipfile

VERSION = "4.0.0"
ID = "codex-local-agent.live-preview"

def build_preview(directory, source=None):
    root = Path(source or Path(__file__).parent)
    target = Path(directory) / (ID + "-" + VERSION + ".vsix")
    manifest = dict(name="live-preview", publisher="codex-local-agent", displayName="Codex Local Agent Live Preview",
                    version=VERSION, engines={"vscode": "^1.100.0"}, main="./preview_extension.js",
                    activationEvents=["onStartupFinished"], extensionKind=["ui"],
                    capabilities={"untrustedWorkspaces": {"supported": False}})
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("extension/package.json", json.dumps(manifest))
        for name in ("live_preview.js", "preview_extension.js", "preview_scene.py"):
            z.write(root / name, "extension/" + name)
        z.writestr("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="json" ContentType="application/json"/><Default Extension="js" ContentType="application/javascript"/><Default Extension="py" ContentType="text/plain"/><Default Extension="vsixmanifest" ContentType="text/xml"/></Types>')
        z.writestr("extension.vsixmanifest", f'''<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
<Metadata><Identity Language="en-US" Id="live-preview" Version="{VERSION}" Publisher="codex-local-agent"/><DisplayName>Codex Local Agent Live Preview</DisplayName><Description>Open local previews in trusted workspaces</Description><Properties><Property Id="Microsoft.VisualStudio.Code.Engine" Value="^1.100.0"/></Properties></Metadata>
<Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>
<Dependencies/><Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/></Assets></PackageManifest>''')
    return target
