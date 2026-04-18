"""
Analysis phase: read input videos, detect scenes + orientation + crop,
emit a plan.json that the render phase (and the UI) will consume.

No ffmpeg calls here, no clip extraction.

Supports per-video detection profiles via `manifest`:
    manifest = {
        "<filename>": {"profile": "running"|"strength",
                        "overlay": "abs/path/to.png",
                        "day": "ter"},
        ...
    }
"""
from __future__ import annotations

import glob
import json
import sys
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path
from typing import Callable, Optional

from .config import (
    ANALYZE_WORKERS,
    DEFAULT_FORMAT,
    DEFAULT_PROFILE,
    PipelineConfig,
    format_aspect,
    format_dims,
    make_config,
)
from .detect import (
    analyze_scene,
    best_clip_in_scene,
    build_pose_detector,
    compute_crop,
    get_video_info,
    segment_by_activity,
)


def list_videos(input_dir: str) -> list[str]:
    paths = sorted(set(
        glob.glob(f"{input_dir}/*.MP4") + glob.glob(f"{input_dir}/*.mp4") +
        glob.glob(f"{input_dir}/*.mov") + glob.glob(f"{input_dir}/*.MOV")
    ))
    return [p for p in paths if "_work" not in p.replace("\\", "/")]


def _analyze_one_video(video_path: str, video_idx: int,
                       cfg_dict: dict, aspect: float,
                       overlay: Optional[str] = None,
                       day: Optional[str] = None,
                       lib_dir: Optional[str] = None) -> dict:
    """Runs in a worker process (or thread). Builds its own pose detector.

    If lib_dir is provided, checks the analysis cache first.
    """
    from .clip_library import get_analysis, put_analysis
    cfg = PipelineConfig.from_dict(cfg_dict)

    # ── Cache hit? ──────────────────────────────────────────────────────
    if lib_dir:
        from pathlib import Path as _Path
        lib = _Path(lib_dir)
        cached = get_analysis(lib, video_path, cfg.PROFILE, cfg_dict)
        if cached is not None:
            # Patch mutable per-call fields that are NOT part of the analysis
            cached["video_idx"] = video_idx
            if overlay is not None:
                cached["overlay"] = overlay
            elif "overlay" in cached and overlay is None:
                cached.pop("overlay", None)
            if day is not None:
                cached["day"] = day
            elif "day" in cached and day is None:
                cached.pop("day", None)
            cached["_from_cache"] = True
            return cached

    # ── Full analysis ───────────────────────────────────────────────────
    pose_detector = None if cfg.SKIP_POSE else build_pose_detector()
    try:
        result = _analyze_core(video_path, video_idx, cfg, aspect,
                               pose_detector, overlay=overlay, day=day)
    finally:
        if pose_detector is not None:
            try:
                pose_detector.close()
            except Exception:
                pass

    # ── Store in cache ──────────────────────────────────────────────────
    if lib_dir:
        try:
            from pathlib import Path as _Path
            put_analysis(_Path(lib_dir), video_path, cfg.PROFILE, cfg_dict, result)
        except Exception:
            pass  # cache write failure is non-fatal

    return result


def _analyze_core(video_path: str, video_idx: int, cfg: PipelineConfig,
                  aspect: float, pose_detector,
                  overlay: Optional[str] = None,
                  day: Optional[str] = None) -> dict:
    """Shared analysis logic (used by both serial and worker paths)."""
    vname = Path(video_path).name
    info = get_video_info(video_path)
    scenes_raw = segment_by_activity(video_path, info, cfg)

    scene_analyses = []
    for s_start, s_end in scenes_raw:
        r = analyze_scene(video_path, s_start, s_end, pose_detector, info, cfg)
        if r:
            scene_analyses.append(r)

    clip_entry = None
    selected_idx = -1
    if scene_analyses:
        selected_idx = max(range(len(scene_analyses)),
                           key=lambda i: scene_analyses[i]["score"])
        best = scene_analyses[selected_idx]
        cs, ce = best_clip_in_scene(best, cfg)
        crop = compute_crop(best, cfg, aspect=aspect)
        clip_entry = {
            "enabled":     True,
            "start":       round(cs, 3),
            "end":         round(ce, 3),
            "duration":    round(ce - cs, 3),
            "orient_code": best["orient_code"],
            "inverted":    bool(best["inverted"]),
            "subject_x":   best["subject_x"],
            "subject_y":   best["subject_y"],
            "eff_w":       best["eff_w"],
            "eff_h":       best["eff_h"],
            "crop_w":      crop["w"],
            "crop_h":      crop["h"],
            "crop_x":      crop["x"],
            "crop_y":      crop["y"],
            "score":       best["score"],
            "motion":      best["motion"],
            "pose":        best["pose"],
        }

    out = {
        "path":       video_path,
        "source":     vname,
        "video_idx":  video_idx,
        "duration":   info["duration"],
        "width":      info["width"],
        "height":     info["height"],
        "fps":        info["fps"],
        "rotation":   info["rotation"],
        "profile":    cfg.PROFILE,
        "scenes":     scene_analyses,
        "selected_scene_idx": selected_idx,
        "clip":       clip_entry,
    }
    if overlay is not None:
        out["overlay"] = overlay
    if day is not None:
        out["day"] = day
    return out


def _resolve_video_cfg(filename: str, base_cfg: PipelineConfig,
                       manifest: Optional[dict]) -> tuple[PipelineConfig, Optional[str], Optional[str]]:
    """Look up per-video manifest entry; return (cfg, overlay, day)."""
    if not manifest:
        return base_cfg, None, None
    entry = manifest.get(filename) or manifest.get(Path(filename).name)
    if not entry:
        return base_cfg, None, None
    profile = entry.get("profile")
    if profile and profile != base_cfg.PROFILE:
        # Build a per-video config (preserving base overrides like CLIP_MIN/MAX).
        # We layer: profile defaults < template overrides < manifest profile
        overrides = {k: v for k, v in base_cfg.to_dict().items()
                     if k in {"CLIP_MIN", "CLIP_MAX", "VIDEO_EDGE_SKIP",
                              "POSE_DOWNSCALE", "OUTPUT_W", "OUTPUT_H",
                              "OUTPUT_FPS", "SKIP_POSE"}}
        cfg = make_config(profile, overrides=overrides)
    else:
        cfg = base_cfg
    return cfg, entry.get("overlay"), entry.get("day")


def build_plan(input_dir: str,
               overlay_png: Optional[str],
               output_mp4: Optional[str],
               cfg: PipelineConfig | None = None,
               output_format: str = DEFAULT_FORMAT,
               overlay_enabled: bool = True,
               progress: Optional[Callable[..., None]] = None,
               workers: Optional[int] = None,
               verbose: bool = True,
               manifest: Optional[dict] = None,
               summary_cfg: Optional[dict] = None,
               cancel_check: Optional[Callable[[], bool]] = None,
               lib_dir: Optional[Path] = None) -> dict:
    cfg = cfg or PipelineConfig()
    video_paths = list_videos(input_dir)
    if not video_paths:
        raise SystemExit(f"Nenhum video em {input_dir}")

    session_id = Path(input_dir).name
    aspect = format_aspect(output_format)
    n = len(video_paths)
    workers = workers if workers is not None else min(ANALYZE_WORKERS, n)
    lib_dir_str = str(lib_dir) if lib_dir else None

    videos_out: list[dict] = [None] * n  # type: ignore[list-item]
    done_count = 0
    cancelled = False

    def _check_cancel() -> bool:
        return bool(cancel_check and cancel_check())

    if progress:
        progress(0, n, "", "starting")

    if workers <= 1:
        # Serial path: lazily build pose detector only if any video needs it.
        # With cache: if hit → no pose detector needed.
        pose_detector = None
        try:
            for idx, video_path in enumerate(video_paths):
                if _check_cancel():
                    cancelled = True
                    break
                fname = Path(video_path).name
                v_cfg, v_overlay, v_day = _resolve_video_cfg(fname, cfg, manifest)

                # Try cache before building pose detector
                cached = None
                if lib_dir:
                    from .clip_library import get_analysis
                    cached = get_analysis(lib_dir, video_path, v_cfg.PROFILE, v_cfg.to_dict())

                if cached is not None:
                    if verbose:
                        print(f"\n[{idx+1}/{n}] {fname} ✓ cache")
                    if progress:
                        progress(done_count, n, fname, "cache")
                    cached["video_idx"] = idx
                    if v_overlay is not None:
                        cached["overlay"] = v_overlay
                    if v_day is not None:
                        cached["day"] = v_day
                    cached["_from_cache"] = True
                    videos_out[idx] = cached
                else:
                    if verbose:
                        print(f"\n[{idx+1}/{n}] {fname} (profile={v_cfg.PROFILE})")
                    if progress:
                        progress(done_count, n, fname,
                                 "pose" if not v_cfg.SKIP_POSE else "segmenting")
                    if not v_cfg.SKIP_POSE and pose_detector is None:
                        pose_detector = build_pose_detector()
                    result = _analyze_core(
                        video_path, idx, v_cfg, aspect, pose_detector,
                        overlay=v_overlay, day=v_day)
                    if lib_dir:
                        try:
                            from .clip_library import put_analysis
                            put_analysis(lib_dir, video_path, v_cfg.PROFILE, v_cfg.to_dict(), result)
                        except Exception:
                            pass
                    videos_out[idx] = result

                done_count += 1
                if progress:
                    progress(done_count, n, fname,
                             "cache" if videos_out[idx].get("_from_cache") else "done")
        finally:
            if pose_detector is not None:
                pose_detector.close()
    else:
        Executor = ProcessPoolExecutor
        with Executor(max_workers=workers) as ex:
            futures = {}
            for i, p in enumerate(video_paths):
                fname = Path(p).name
                v_cfg, v_overlay, v_day = _resolve_video_cfg(fname, cfg, manifest)
                fut = ex.submit(_analyze_one_video, p, i, v_cfg.to_dict(),
                                aspect, v_overlay, v_day, lib_dir_str)
                futures[fut] = i
            for fut in as_completed(futures):
                if _check_cancel():
                    cancelled = True
                    for f in futures:
                        f.cancel()
                    break
                i = futures[fut]
                fname = Path(video_paths[i]).name
                try:
                    result = fut.result()
                    videos_out[i] = result
                    from_cache = result.get("_from_cache", False)
                except Exception as e:
                    if verbose:
                        print(f"[{i}] erro: {e}")
                    videos_out[i] = {
                        "path": video_paths[i],
                        "source": fname,
                        "video_idx": i,
                        "error": str(e),
                        "scenes": [], "clip": None,
                        "selected_scene_idx": -1,
                    }
                    from_cache = False
                done_count += 1
                phase = "cache" if from_cache else "done"
                if progress:
                    progress(done_count, n, fname, phase)
                if verbose:
                    tag = "✓ cache" if from_cache else "OK"
                    print(f"  [{done_count}/{n}] {tag} {fname}")

    if cancelled:
        raise SystemExit("Análise cancelada pelo usuário")

    plan = {
        "session_id":      session_id,
        "input_dir":       input_dir,
        "overlay":         overlay_png,
        "overlay_enabled": bool(overlay_enabled and overlay_png) or _any_video_overlay(videos_out),
        "output":          output_mp4,
        "output_format":   output_format,
        "ordering":        "chronological",
        "profile":         cfg.PROFILE,
        "config":          cfg.to_dict(),
        "videos":          [v for v in videos_out if v is not None],
    }
    if summary_cfg:
        plan["summary"] = dict(summary_cfg)
    # Reflect format dims into legacy OUTPUT_W/H so render can find them.
    ow, oh = format_dims(output_format)
    plan["config"]["OUTPUT_W"] = ow
    plan["config"]["OUTPUT_H"] = oh
    return plan


def _any_video_overlay(videos: list) -> bool:
    return any(v and v.get("overlay") for v in videos)


def reanalyze_one(plan: dict, video_idx: int, profile: Optional[str] = None,
                  overlay: Optional[str] = None,
                  day: Optional[str] = None) -> dict:
    """Re-run analysis for a single video already in `plan`. Mutates and
    returns the updated plan. Used by /reanalyze_video endpoint when user
    changes profile of an existing video in the editor."""
    target = next((v for v in plan["videos"] if v.get("video_idx") == video_idx), None)
    if not target:
        raise ValueError(f"video_idx {video_idx} not in plan")

    base_cfg = PipelineConfig.from_dict(plan["config"])
    if profile and profile != base_cfg.PROFILE:
        overrides = {k: v for k, v in base_cfg.to_dict().items()
                     if k in {"CLIP_MIN", "CLIP_MAX", "VIDEO_EDGE_SKIP",
                              "POSE_DOWNSCALE", "OUTPUT_W", "OUTPUT_H",
                              "OUTPUT_FPS", "SKIP_POSE"}}
        cfg = make_config(profile, overrides=overrides)
    else:
        cfg = base_cfg

    aspect = format_aspect(plan.get("output_format", DEFAULT_FORMAT))
    pose_detector = None if cfg.SKIP_POSE else build_pose_detector()
    try:
        new_v = _analyze_core(target["path"], video_idx, cfg, aspect,
                              pose_detector,
                              overlay=overlay if overlay is not None else target.get("overlay"),
                              day=day if day is not None else target.get("day"))
    finally:
        if pose_detector is not None:
            pose_detector.close()

    plan["videos"] = [new_v if v.get("video_idx") == video_idx else v
                      for v in plan["videos"]]
    return plan


def plan_path_for(input_dir: str) -> Path:
    return Path(input_dir) / "_work" / "plan.json"


def save_plan(plan: dict, path: Path | str) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(plan, f, indent=2, ensure_ascii=False)


def load_plan(path: Path | str) -> dict:
    with open(path, "r", encoding="utf-8") as f:
        plan = json.load(f)
    # Back-compat: migrate old schema (crop_size) to new (crop_w/crop_h).
    for v in plan.get("videos", []):
        c = v.get("clip")
        if c and "crop_size" in c and "crop_w" not in c:
            c["crop_w"] = c["crop_size"]
            c["crop_h"] = c["crop_size"]
    plan.setdefault("output_format", DEFAULT_FORMAT)
    plan.setdefault("overlay_enabled", bool(plan.get("overlay")))
    plan.setdefault("profile", DEFAULT_PROFILE)
    return plan


def main():
    if len(sys.argv) < 4:
        print("Uso: python -m pipeline.analyze <input_dir> <overlay_png> <output_mp4>")
        sys.exit(1)
    input_dir, overlay_png, output_mp4 = sys.argv[1], sys.argv[2], sys.argv[3]
    plan = build_plan(input_dir, overlay_png, output_mp4)
    out = plan_path_for(input_dir)
    save_plan(plan, out)
    print(f"\nPlan gravado em: {out}")


if __name__ == "__main__":
    main()
