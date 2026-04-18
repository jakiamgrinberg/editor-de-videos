"""
Rebuild S7_final.mp4 com:
  1. Clips de preparação (idx 0-8, antes da corrida) -> duração 1.5s
  2. Todos os clips com rotação -180 -> aplica vflip,hflip no filtro
  3. Clip idx 0 (0323) estava de cabeça pra baixo -> força vflip,hflip

Uso:
    python rebuild_s7.py
"""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------
INPUT_DIR   = Path(r"C:\Users\jakiam\OneDrive - AUTOMIND AUTOMACAO INDUSTRIAL LTDA\Área de Trabalho\teste\carousel\input\S7_sab_corrida_longao1")
META_JSON   = Path(r"C:\Users\jakiam\OneDrive - AUTOMIND AUTOMACAO INDUSTRIAL LTDA\Área de Trabalho\teste\carousel\editor_corrida\out\S7_final_meta.json")
OVERLAY_PNG = Path(r"C:\Users\jakiam\OneDrive - AUTOMIND AUTOMACAO INDUSTRIAL LTDA\Área de Trabalho\teste\carousel\editor_corrida\overlays\S7_sab_corrida_longao1.png")
OUTPUT_MP4  = Path(r"C:\Users\jakiam\OneDrive - AUTOMIND AUTOMACAO INDUSTRIAL LTDA\Área de Trabalho\teste\carousel\editor_corrida\out\S7_final.mp4")
WORK_DIR    = Path(r"C:\Users\jakiam\_concat_tmp\s7_rebuild")

OUT_W, OUT_H = 1080, 1080
FPS = 30

# Clips 0-8 = preparação -> 1.5s. Clips 9+ = corrida -> manter duração original (3.5s)
PREP_MAX_IDX    = 8   # inclusive
PREP_CLIP_DUR   = 1.5

# Arquivos com -180 (vflip+hflip necessário)
INVERTED_SOURCES = {
    "DJI_20260411051737_0325_D.MP4",  # idx 1
    "DJI_20260411052145_0326_D.MP4",  # idx 2
    "DJI_20260411052351_0327_D.MP4",  # idx 3
    "DJI_20260411054923_0338_D.MP4",  # idx 8
    "DJI_20260411061902_0351_D.MP4",  # idx 11
    "DJI_20260411071025_0362_D.MP4",  # idx 12
    "DJI_20260411072509_0364_D.MP4",  # idx 13
    "DJI_20260411081438_0372_D.MP4",  # idx 14
    "DJI_20260411082606_0374_D.MP4",  # idx 15
    # idx 0 (0323) sem side_data mas estava aparecendo invertido -> também inverte
    "DJI_20260411051414_0323_D.MP4",
}


def run(cmd):
    print(f"  $ {' '.join(str(c) for c in cmd)}")
    r = subprocess.run(cmd, capture_output=True, text=True,
                       encoding="utf-8", errors="replace")
    if r.returncode != 0:
        print(f"  STDERR: {r.stderr[-500:]}")
        raise subprocess.CalledProcessError(r.returncode, cmd)
    return r


def build_vf(source: str, video_idx: int) -> str:
    filters = []

    # Rotação -180 -> vflip,hflip
    if source in INVERTED_SOURCES:
        filters.append("vflip,hflip")

    filters.append(f"scale={OUT_W}:{OUT_H}")
    filters.append(f"fps={FPS}")
    return ",".join(filters)


def extract_clip(src_path: Path, start: float, duration: float,
                 vf: str, out_path: Path) -> bool:
    try:
        run([
            "ffmpeg", "-y",
            "-ss", str(start),
            "-i", str(src_path),
            "-t", str(duration),
            "-vf", vf,
            "-c:v", "libx264", "-preset", "fast", "-crf", "18",
            "-an",
            str(out_path),
        ])
        return True
    except subprocess.CalledProcessError:
        return False


def main():
    with open(META_JSON, encoding="utf-8") as f:
        meta = json.load(f)

    WORK_DIR.mkdir(parents=True, exist_ok=True)

    rendered_paths = []
    rendered_meta  = []

    for clip_info in meta["clips"]:
        idx    = clip_info["video_idx"]
        source = clip_info["source"]
        start  = clip_info["start"]
        orig_dur = clip_info["clip_dur"]

        # Preparação -> 1.5s; corrida -> original
        dur = PREP_CLIP_DUR if idx <= PREP_MAX_IDX else orig_dur

        src_path = INPUT_DIR / source
        out_name = f"clip_{idx:02d}_{Path(source).stem}.mp4"
        out_path = WORK_DIR / out_name

        vf = build_vf(source, idx)

        print(f"\n[{idx:2}] {source}")
        print(f"  {start:.2f}s + {dur:.2f}s | {'PREP' if idx <= PREP_MAX_IDX else 'RACE'} | inv={'YES' if source in INVERTED_SOURCES else 'no'}")

        ok = extract_clip(src_path, start, dur, vf, out_path)
        if not ok:
            print(f"  [!!] falhou, pulando")
            continue

        rendered_paths.append(out_path)
        rendered_meta.append({**clip_info, "clip_dur": dur})

    if not rendered_paths:
        print("Nenhum clip renderizado.")
        sys.exit(1)

    # Concatenar
    list_file = WORK_DIR / "list.txt"
    with open(list_file, "w") as f:
        for p in rendered_paths:
            f.write(f"file '{p.as_posix()}'\n")

    concat_tmp = WORK_DIR / "concat.mp4"
    print("\nConcatenando...")
    run(["ffmpeg", "-y", "-f", "concat", "-safe", "0",
         "-i", str(list_file), "-c", "copy", str(concat_tmp)])

    # Overlay
    if OVERLAY_PNG.is_file():
        print("\nAplicando overlay...")
        run([
            "ffmpeg", "-y",
            "-i", str(concat_tmp),
            "-i", str(OVERLAY_PNG),
            "-filter_complex",
            f"[1:v]scale={OUT_W}:{OUT_H}:force_original_aspect_ratio=decrease,"
            f"pad={OUT_W}:{OUT_H}:(ow-iw)/2:(oh-ih)/2:color=0x00000000,"
            f"format=rgba[ov];"
            f"[0:v][ov]overlay=0:0:format=auto",
            "-c:v", "libx264", "-preset", "fast", "-crf", "18",
            "-pix_fmt", "yuv420p",
            str(OUTPUT_MP4),
        ])
    else:
        shutil.copy2(concat_tmp, OUTPUT_MP4)

    total = sum(c["clip_dur"] for c in rendered_meta)
    print(f"\n{'='*60}")
    print(f"PRONTO: {OUTPUT_MP4}")
    print(f"Clips: {len(rendered_meta)} | Duração total: {total:.1f}s")
    print(f"{'='*60}")

    # Atualiza meta.json
    new_meta = {**meta, "clips": rendered_meta, "total_duration": total}
    with open(str(META_JSON), "w", encoding="utf-8") as f:
        json.dump(new_meta, f, indent=2, ensure_ascii=False)


if __name__ == "__main__":
    main()
