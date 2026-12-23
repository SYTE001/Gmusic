"""Generate the six silent files for manual v1.2.0 / native comparisons."""

import argparse
from pathlib import Path
import subprocess

TRACKS = [
    ("01 Testing", "Morning Light", "River Studio", "Postcards"),
    ("02 Testing", "Quiet Room", "River Studio", "Postcards"),
    ("03 Testing", "The Shore", "Pacific Ensemble", "Southbound"),
    ("04 - River Studio - Dusk", "", "River Studio", ""),
    ("Blue - Green", "", "", ""),
    ("06 Testing", "After Rain", "Pacific Ensemble", "Field Notes"),
]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="New, disposable fixture directory")
    folder = parser.parse_args().output
    folder.mkdir(parents=True, exist_ok=False)
    audio = folder / "audio"
    audio.mkdir()
    logo = Path(__file__).resolve().parents[2] / "public/brand/logo-mark.png"
    for index, (filename, title, artist, album) in enumerate(TRACKS):
        command = [
            "ffmpeg", "-n", "-loglevel", "error", "-f", "lavfi", "-i",
            f"anullsrc=r=44100:cl=stereo:d={60 + index}",
        ]
        if album:
            command.extend([
                "-i", str(logo), "-map", "0:a", "-map", "1:v", "-c:v", "copy",
                "-disposition:v", "attached_pic",
            ])
        subprocess.run([
            *command, "-metadata", f"title={title}", "-metadata", f"artist={artist}",
            "-metadata", f"album={album}", "-id3v2_version", "3",
            str(audio / f"{filename}.mp3"),
        ], check=True)
    (folder / "fixture.lrc").write_text("""[00:00]First light
[00:02]Along the water
[00:04]<00:04>After <00:05>rain<00:07>
[00:08]River to sea
[00:14]Across the bay
[00:20]Home again
[00:25]The last train
[00:35]Final verse
[00:52]Goodnight
""", encoding="utf-8")


if __name__ == "__main__":
    main()
