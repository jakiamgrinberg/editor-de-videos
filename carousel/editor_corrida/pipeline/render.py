"""
Render phase: consume a plan.json, run ffmpeg to extract clips,
concatenate in chronological order, and burn the overlay PNG.
"""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Optional

from .config import DEFAULT_FORMAT, format_dims


def run(cmd, **kw):
    print(f"  $ {' '.join(str(c) for c in cmd)}")
    r = subprocess.run(cmd, capture_output=True, text=True,
                       encoding="utf-8", errors="replace", **kw)
    if r.returncode != 0:
        raise subprocess.CalledProcessError(r.returncode, cmd, r.stdout, r.stderr)
    return r


def _clip_dims(clip: dict) -> tuple[int, int]:
    """Return crop w,h honoring both new (crop_w/h) and legacy (crop_size) schemas."""
    if "crop_w" in clip and "crop_h" in clip:
        return int(clip["crop_w"]), int(clip["crop_h"])
    size = int(clip.get("crop_size", min(clip["eff_w"], clip["eff_h"])))
    return size, size


def _resolve_out_dims(plan_cfg: dict, plan: dict | None = None) -> tuple[int, int]:
    """Pick output W/H from plan.output_format if set, else legacy OUTPUT_W/H."""
    fmt = (plan or {}).get("output_format")
    if fmt:
        return format_dims(fmt)
    return int(plan_cfg.get("OUTPUT_W", 1080)), int(plan_cfg.get("OUTPUT_H", 1080))


def clip_filters(clip: dict, cfg: dict, out_w: int, out_h: int) -> str:
    """Build ffmpeg -vf filter chain for a single clip."""
    filters = []
    orient_to_filter = {
        0: None,
        1: "transpose=1",   # 90 CW
        2: "vflip,hflip",   # 180
        3: "transpose=2",   # 90 CCW
    }
    f = orient_to_filter[clip.get("orient_code", 0)]
    if f:
        filters.append(f)

    if clip.get("inverted") and clip.get("orient_code", 0) == 0:
        filters.append("vflip,hflip")

    eff_w = clip["eff_w"]
    eff_h = clip["eff_h"]
    cw, ch = _clip_dims(clip)
    cx = clip["crop_x"]
    cy = clip["crop_y"]

    if (cw, ch) != (eff_w, eff_h):
        filters.append(f"crop={cw}:{ch}:{cx}:{cy}")

    filters.append(f"scale={out_w}:{out_h}:flags=lanczos")
    filters.append(f"fps={cfg.get('OUTPUT_FPS', 30)}")
    return ",".join(filters)


def extract_clip(video_path: str, clip: dict, cfg: dict,
                 out_path: str, out_w: int, out_h: int) -> bool:
    vf = clip_filters(clip, cfg, out_w, out_h)
    duration = clip["end"] - clip["start"]
    try:
        run([
            "ffmpeg", "-y",
            "-ss", str(clip["start"]),
            "-i", video_path,
            "-t", str(duration),
            "-vf", vf,
            "-c:v", "libx264", "-preset", "fast", "-crf", "18",
            "-an",
            out_path,
        ])
        return True
    except subprocess.CalledProcessError as e:
        print(f"    [!!] Erro: {e.stderr[-300:] if e.stderr else ''}")
        return False


def concatenate_clips(clip_paths: list[str], out_path: str, session_id: str) -> bool:
    tmp_dir = Path(r"C:\Users\jakiam\_concat_tmp") / session_id
    if tmp_dir.exists():
        shutil.rmtree(tmp_dir)
    tmp_dir.mkdir(parents=True, exist_ok=True)

    tmp_clips = []
    for i, p in enumerate(clip_paths):
        tmp_p = tmp_dir / f"clip_{i:02d}.mp4"
        shutil.copy2(p, tmp_p)
        tmp_clips.append(tmp_p)

    list_file = tmp_dir / "list.txt"
    with open(list_file, "w") as f:
        for p in tmp_clips:
            f.write(f"file '{p.as_posix()}'\n")

    tmp_out = tmp_dir / "concat.mp4"
    try:
        run(["ffmpeg", "-y", "-f", "concat", "-safe", "0",
             "-i", str(list_file), "-c", "copy", str(tmp_out)])
        shutil.copy2(tmp_out, out_path)
        return True
    except subprocess.CalledProcessError as e:
        print(f"    [!!] Erro concat: {e.stderr[-300:] if e.stderr else ''}")
        return False


def apply_overlay(concat_mp4: str, overlay_png: str,
                  out_path: str, out_w: int, out_h: int) -> bool:
    """Burn overlay PNG on top of concat video.

    Uses `-i` for the overlay (not the `movie=` filter) so paths with
    spaces/accents/Windows drive letters don't need manual escaping.
    """
    try:
        Path(out_path).parent.mkdir(parents=True, exist_ok=True)
        run([
            "ffmpeg", "-y",
            "-i", concat_mp4,
            "-i", overlay_png,
            "-filter_complex",
            f"[1:v]scale={out_w}:{out_h}:force_original_aspect_ratio=decrease,"
            f"pad={out_w}:{out_h}:(ow-iw)/2:(oh-ih)/2:color=0x00000000,"
            f"format=rgba[ov];"
            f"[0:v][ov]overlay=0:0:format=auto",
            "-c:v", "libx264", "-preset", "fast", "-crf", "18",
            "-pix_fmt", "yuv420p",
            out_path,
        ])
        return True
    except subprocess.CalledProcessError as e:
        print(f"    [!!] Erro overlay: {e.stderr[-300:] if e.stderr else ''}")
        return False


def overlay_for_video(plan: dict, v: dict) -> str | None:
    """Resolve overlay path for a video — per-video > global fallback."""
    p = v.get("overlay") or plan.get("overlay")
    return p if p and Path(p).is_file() else None


def render_plan(plan: dict, lib_dir: Optional[Path] = None) -> str:
    """Run full render pipeline from a plan dict. Returns output path.

    Overlay is applied per-clip (using `videos[i].overlay` if set, else
    `plan.overlay` as fallback), then all clips are concatenated.

    If lib_dir is provided, each extracted clip (without overlay) is registered
    in the clip library for future reuse.
    """
    input_dir   = plan["input_dir"]
    output_mp4  = plan["output"]
    session_id  = plan["session_id"]
    cfg         = plan["config"]
    overlay_on  = plan.get("overlay_enabled", True)
    output_format = plan.get("output_format", DEFAULT_FORMAT)

    out_w, out_h = _resolve_out_dims(cfg, plan)

    import tempfile, os as _os
    _tmp_base = Path(_os.environ.get("TEMP", tempfile.gettempdir()))
    work_dir  = _tmp_base / "carousel_work" / session_id
    clips_dir = work_dir / "clips"
    # Always wipe clips dir before render so stale clips never pollute output.
    if clips_dir.exists():
        try:
            shutil.rmtree(clips_dir)
        except OSError:
            # OneDrive/antivirus may lock the dir briefly — delete files individually
            for f in clips_dir.iterdir():
                try:
                    f.unlink(missing_ok=True)
                except OSError:
                    pass
    clips_dir.mkdir(parents=True, exist_ok=True)

    enabled = [v for v in plan["videos"]
               if v.get("clip") and v["clip"].get("enabled", True)]
    if not enabled:
        raise SystemExit("Nenhum clip habilitado no plano.")

    # Preserve plan order (user may have reordered via drag-and-drop).
    # Do NOT sort by video_idx — that would override the user's ordering.

    rendered = []
    for seq_i, v in enumerate(enabled):
        clip = v["clip"]
        stem = Path(v['source']).stem
        out_path = clips_dir / f"{seq_i:03d}_{stem}_c01.mp4"
        print(f"\n[{v['video_idx']+1}] {v['source']}")
        print(f"  {clip['start']:.2f}s -> {clip['end']:.2f}s (dur {clip['end']-clip['start']:.2f}s)")
        if not extract_clip(v["path"], clip, cfg, str(out_path), out_w, out_h):
            print(f"  [!!] falhou, pulando")
            continue

        # ── Register clip in library (before overlay) ──
        if lib_dir is not None:
            try:
                from .clip_library import register_clip
                cid = register_clip(lib_dir, out_path, v, session_id, output_format)
                print(f"  + biblioteca: {cid}")
            except Exception as e:
                print(f"  [!!] biblioteca falhou: {e}")

        final_path = out_path
        if overlay_on:
            v_overlay = overlay_for_video(plan, v)
            if v_overlay:
                ov_path = clips_dir / f"{stem}_c01_ov.mp4"
                print(f"  + overlay: {Path(v_overlay).name}")
                if apply_overlay(str(out_path), v_overlay, str(ov_path), out_w, out_h):
                    final_path = ov_path
                else:
                    print(f"  [!!] overlay falhou, usando clip sem overlay")

        rendered.append({
            "path": str(final_path),
            "source": v["source"],
            "video_idx": v["video_idx"],
            "start": clip["start"],
            "clip_dur": clip["end"] - clip["start"],
            "score": clip.get("score", 0.0),
            "overlay_applied": str(final_path).endswith("_ov.mp4"),
        })

    if not rendered:
        raise SystemExit("Nenhum clip renderizado com sucesso.")

    # Optional weekly summary clip prepended to the final concat.
    summary_path = None
    summary_cfg = plan.get("summary")
    if summary_cfg and summary_cfg.get("enabled"):
        try:
            from .summary import build_summary_video
            print("\nGerando resumo semanal...")
            summary_path = build_summary_video(plan, summary_cfg, work_dir)
            if summary_path:
                print(f"  resumo: {summary_path}")
        except Exception as e:
            print(f"  [!!] resumo falhou: {e}")

    print(f"\nClips renderizados ({len(rendered)}):")
    for c in rendered:
        ov = " +overlay" if c["overlay_applied"] else ""
        print(f"  {Path(c['path']).name} | {c['source']} @ {c['start']:.1f}s | {c['clip_dur']:.1f}s{ov}")

    print("\nConcatenando...")
    Path(output_mp4).parent.mkdir(parents=True, exist_ok=True)
    concat_inputs = []
    if summary_path:
        concat_inputs.append(summary_path)
    concat_inputs.extend(c["path"] for c in rendered)
    if not concatenate_clips(concat_inputs, output_mp4, session_id):
        raise SystemExit("Falha no concat.")

    total_dur = sum(c["clip_dur"] for c in rendered)
    meta = {
        "input_dir":      input_dir,
        "overlay":        plan.get("overlay"),
        "overlay_enabled": overlay_on,
        "output":         output_mp4,
        "output_format":  plan.get("output_format", DEFAULT_FORMAT),
        "ordering":       "chronological",
        "clips":          rendered,
        "total_duration": total_dur,
    }
    meta_path = output_mp4.replace(".mp4", "_meta.json")
    Path(meta_path).parent.mkdir(parents=True, exist_ok=True)
    with open(meta_path, "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2, ensure_ascii=False)

    print(f"\n{'='*60}")
    print(f"PRONTO: {output_mp4}")
    print(f"Duracao: {total_dur:.1f}s | {len(rendered)} clips cronologicos | {out_w}x{out_h}")
    print(f"{'='*60}")
    return output_mp4


def render_preview_clip(video_path: str, clip: dict, cfg: dict,
                        out_path: str, out_w: int = 1080, out_h: int = 1080,
                        max_duration: float = 2.5) -> bool:
    """Quick ffmpeg preview of a single clip (for the UI)."""
    preview_clip = dict(clip)
    dur = clip["end"] - clip["start"]
    if dur > max_duration:
        preview_clip["end"] = clip["start"] + max_duration
    return extract_clip(video_path, preview_clip, cfg, out_path, out_w, out_h)


def main():
    if len(sys.argv) < 2:
        print("Uso: python -m pipeline.render <plan.json>")
        sys.exit(1)
    with open(sys.argv[1], "r", encoding="utf-8") as f:
        plan = json.load(f)
    render_plan(plan)


if __name__ == "__main__":
    main()
