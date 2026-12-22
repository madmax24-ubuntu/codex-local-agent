import bpy
import json
import sys
import time
import uuid
from pathlib import Path

root, inbox = (Path(p).resolve() for p in sys.argv[-2:])
current = Path(bpy.data.filepath)

def poll():
    global current
    if not inbox.is_file():
        return 0.6
    reply = None
    try:
        job = json.loads(inbox.read_text("utf8"))
        inbox.unlink()
        reply = Path(str(inbox)+"."+str(uuid.UUID(job["id"])))
        file = Path(job["file"]).resolve(strict=True)
        if time.time()*1000 > job["expires"]:
            return 0.6
        if bpy.data.is_dirty or Path(bpy.data.filepath) != current:
            status = "Viewer edited or switched files. Keeping the current scene."
        elif not file.is_relative_to(root) or file.suffix.lower() != ".blend":
            status = "Invalid scene path"
        else:
            result = bpy.ops.wm.open_mainfile(filepath=str(file), load_ui=False, use_scripts=False)
            if "FINISHED" not in result:
                raise ValueError()
            current = file
            status = "Updated Blender viewer"
    except Exception:
        status = "Could not reload Blender scene"
    if reply:
        tmp = reply.with_suffix(".tmp")
        tmp.write_text(status, "utf8")
        tmp.replace(reply)
    return 0.6

bpy.app.timers.register(poll, persistent=True)
