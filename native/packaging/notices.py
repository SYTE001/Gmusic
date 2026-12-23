"""Assemble notices from the locked host-target dependency graph and cached crates."""
import os
import sys
import re
import subprocess
from pathlib import Path

root = Path(os.environ.get("CARGO_HOME", Path.home()/".cargo"))/"registry"/"src"
tree = subprocess.check_output(["cargo","tree","--locked","--offline","-e","normal",
                                "--prefix","none","--format","{p}|{l}"],encoding="utf-8").replace(" (*)","")
licenses = {}
lines = ["GMusic 2.0.0",Path("ui/fonts/OFL.txt").read_text(encoding="utf-8"),
         Path("vendor/BOUNDARY.md").read_text(encoding="utf-8"),Path("../LICENSE").read_text(encoding="utf-8"),
         "Built with Slint 1.19.1 under LicenseRef-Slint-Royalty-free-2.0.",
         "See About in GMusic. Third-party packages retain their own licenses.",
         "Source for unchanged crates including MPL-2.0 components is available at the links below."]
for name,version,license_id in sorted(set(re.findall(r"^([\w-]+) v(\S+)[^|\n]*\|([^\n]*)",tree,re.M))):
    if name == "gmusic-probe":
        continue
    if name == "i-slint-renderer-femtovg":
        folder = Path("vendor") / name
        lines.append(f"{name} {version} (modified by GMusic) | {license_id} | native/vendor/{name}")
        lines.append((folder / "LICENSES/LicenseRef-Slint-Royalty-free-2.0.md").read_text(encoding="utf-8"))
        continue
    folder = next(root.glob("*/"+name+"-"+version))
    lines.append(f"{name} {version} | {license_id} | https://crates.io/api/v1/crates/{name}/{version}/download")
    for file in sorted(folder.iterdir()):
        if not file.is_file() or not file.name.upper().startswith(("LICENSE","LICENCE","COPYING","NOTICE","COPYRIGHT")):
            continue
        contents = file.read_text(encoding="utf-8",errors="replace").strip()
        if contents:
            licenses.setdefault(contents,[]).append(name+" "+version)

lines.append(Path("packaging/MPL-2.0.txt").read_text(encoding="utf-8"))
for content,names in licenses.items():
    lines.extend(["\n"+", ".join(names),content])
Path(sys.argv[1]).write_text("\n".join(lines),encoding="utf-8")
print(len(licenses),"distinct local notices and license texts")
