"""Assemble notices from the locked host-target dependency graph and cached crates."""
import os
import re
import subprocess
from pathlib import Path

root = Path(os.environ.get("CARGO_HOME", Path.home()/".cargo"))/"registry"/"src"
tree = subprocess.check_output(["cargo","tree","--locked","--offline","-e","normal",
                                "--prefix","none","--format","{p}|{l}"],encoding="utf-8").replace(" (*)","")
licenses = {}
lines = ["GMusic Native Preview 2.0.0",Path("../LICENSE").read_text(encoding="utf-8"),
         "Built with Slint 1.19.1 under LicenseRef-Slint-Royalty-free-2.0.",
         "See About in GMusic. Third-party packages retain their own licenses.",
         "Source for unchanged crates including MPL-2.0 components is available at the links below."]
for name,version,license_id in sorted(set(re.findall(r"^([\w-]+) v(\S+)[^|\n]*\|([^\n]*)",tree,re.M))):
    if name == "gmusic-probe":
        continue
    folder = next(root.glob("*/"+name+"-"+version))
    lines.append(f"{name} {version} | {license_id} | https://crates.io/api/v1/crates/{name}/{version}/download")
    for file in sorted(folder.iterdir()):
        if not file.is_file() or not file.name.upper().startswith(("LICENSE","LICENCE","COPYING","NOTICE","COPYRIGHT")):
            continue
        contents = file.read_text(encoding="utf-8",errors="replace").strip()
        if contents:
            licenses.setdefault(contents,[]).append(name+" "+version)
slint = next(root.glob("*/slint-1.19.1/LICENSES/LicenseRef-Slint-Royalty-free-2.0.md"))
lines.append(slint.read_text(encoding="utf-8"))
lines.append(Path("packaging/MPL-2.0.txt").read_text(encoding="utf-8"))
for content,names in licenses.items():
    lines.extend(["\n"+", ".join(names),content])
Path("target/preview/NOTICE.txt").write_text("\n".join(lines),encoding="utf-8")
print(len(licenses),"distinct local notices and license texts")
