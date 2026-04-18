"""
Summary clip generation: pick top-scoring sub-segments from the week's
videos and concat them into a short highlight reel that becomes the first
clip in the final render.

Strategy: re-segment each enabled video at a finer granularity (target
duration = summary.clip_duration), score each, take top-N to fill the
total summary duration, sort chronologically, extract + concat.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Optional

from .config import PipelineConfig, format_dims
from .render import extract_clip, concatenate_clips, apply_overlay


_EDITED_CLIP_BOOST = 1.5  # score multiplier for windows inside the user-edited clip range
_PIN_SCORE_SENTINEL = 1e6  # artificial score to force-include pinned windows in top-N
_EPS = 0.05               # tolerance (s) to match exclusion/pin keys across re-runs
_DIVERSIFY_DEFAULT = True # round-robin pick across sessions (and videos within a session)


def _score_window(start: float, end: float, scenes: list[dict]) -> float:
    """Interpolate composite score from cached scenes for window [start, end]."""
    overlapping = [s for s in scenes if s["end"] > start and s["start"] < end]
    if not overlapping:
        return 0.0
    total_overlap = 0.0
    weighted_score = 0.0
    for s in overlapping:
        overlap = min(end, s["end"]) - max(start, s["start"])
        total_overlap += overlap
        weighted_score += s["score"] * overlap
    return weighted_score / total_overlap if total_overlap > 0 else 0.0


def _score_window_components(start: float, end: float, scenes: list[dict]) -> tuple[float, float]:
    """Return (motion, pose) weighted averages across overlapping scenes.

    Uses the same interpolation as _score_window but returns the raw components
    from each scene. Allows the caller to recompute the composite with different
    weights without re-analyzing video frames.
    """
    overlapping = [s for s in scenes if s["end"] > start and s["start"] < end]
    if not overlapping:
        return 0.0, 0.0
    total_overlap = 0.0
    weighted_motion = 0.0
    weighted_pose = 0.0
    for s in overlapping:
        overlap = min(end, s["end"]) - max(start, s["start"])
        total_overlap += overlap
        weighted_motion += float(s.get("motion", 0.0)) * overlap
        weighted_pose += float(s.get("pose", 0.0)) * overlap
    if total_overlap <= 0:
        return 0.0, 0.0
    return weighted_motion / total_overlap, weighted_pose / total_overlap


def _normalize_motion(motion_raw: float) -> float:
    """Motion component on [0,1] — mirrors detect.py::analyze_scene formula."""
    return min(motion_raw / 3.0, 1.0)


def _candidates_from_plan(v: dict, clip_dur: float) -> list[dict]:
    """Return candidate windows with decomposed scores from cached scenes.

    Each candidate: {start, end, motion_raw, motion, pose, score_raw, edited_boosted}
    where score_raw is the composite using the scene's cached weights (without
    boost). The caller can reweight on the fly via motion/pose components.
    """
    scenes = v.get("scenes") or []
    clip   = v.get("clip") or {}
    edited_start = clip.get("start")
    edited_end   = clip.get("end")

    out: list[dict] = []

    if scenes:
        for scene in scenes:
            s, e = scene["start"], scene["end"]
            t = s
            while t + clip_dur <= e + 1e-6:
                w_end = min(t + clip_dur, e)
                motion_raw, pose = _score_window_components(t, w_end, scenes)
                score_raw = _score_window(t, w_end, scenes)
                edited = (edited_start is not None and edited_end is not None
                          and w_end > edited_start and t < edited_end)
                out.append({
                    "start": t,
                    "end":   w_end,
                    "motion_raw": motion_raw,
                    "motion":     _normalize_motion(motion_raw),
                    "pose":       pose,
                    "score_raw":  score_raw,
                    "edited_boosted": bool(edited),
                })
                t += clip_dur
    else:
        # Fallback: no scenes cached — use the edited clip window directly
        if edited_start is not None and edited_end is not None:
            parent_score = clip.get("score", 0.5)
            parent_motion = clip.get("motion", 0.0)
            parent_pose = clip.get("pose", 0.0)
            t = edited_start
            while t + clip_dur <= edited_end + 1e-6:
                out.append({
                    "start": t,
                    "end":   min(t + clip_dur, edited_end),
                    "motion_raw": parent_motion,
                    "motion":     _normalize_motion(parent_motion),
                    "pose":       parent_pose,
                    "score_raw":  parent_score,
                    "edited_boosted": True,
                })
                t += clip_dur
        elif clip.get("duration"):
            dur = float(clip["duration"])
            parent_score = clip.get("score", 0.5)
            parent_motion = clip.get("motion", 0.0)
            parent_pose = clip.get("pose", 0.0)
            out.append({
                "start": 0.0,
                "end":   min(clip_dur, dur),
                "motion_raw": parent_motion,
                "motion":     _normalize_motion(parent_motion),
                "pose":       parent_pose,
                "score_raw":  parent_score,
                "edited_boosted": False,
            })

    return out


def _session_id_from_video(v: dict) -> str:
    """Derive child session_id from the video path (parent directory name)."""
    try:
        return Path(v["path"]).parent.name
    except Exception:
        return ""


def _candidate_key(session_id: str, video_idx: int, start: float, end: float) -> str:
    return f"{session_id}:{video_idx}:{start:.2f}-{end:.2f}"


def _match_entry(entries: list[dict] | None, session_id: str, video_idx: int,
                 start: float, end: float) -> bool:
    if not entries:
        return False
    for e in entries:
        if (e.get("session_id") == session_id
                and int(e.get("video_idx", -1)) == video_idx
                and abs(float(e.get("start", -1)) - start) < _EPS
                and abs(float(e.get("end", -1)) - end) < _EPS):
            return True
    return False


def _diversified_top_n(candidates: list[dict], n_target: int,
                       min_gap_same_video: float) -> tuple[list[dict], list[dict]]:
    """Round-robin selection that guarantees breadth across sessions/videos.

    Pass 1: at least one clip per session, ordered by session's best score.
    Pass 2..K: keep rotating — prefers unused videos within a session, then
    avoids windows that overlap (or sit within `min_gap_same_video` seconds)
    of an already-selected clip from the same video.

    Returns (selected, rejected_pool) where rejected_pool contains all
    non-selected candidates sorted by score desc.
    """
    from collections import OrderedDict

    if n_target <= 0 or not candidates:
        return [], sorted(candidates, key=lambda x: -x["score"])

    # Group by session_id, each group sorted by score desc
    sorted_all = sorted(candidates, key=lambda x: -x["score"])
    by_session: "OrderedDict[str, list[dict]]" = OrderedDict()
    session_best_score: dict[str, float] = {}
    for c in sorted_all:
        sid = c["session_id"]
        if sid not in by_session:
            by_session[sid] = []
            session_best_score[sid] = c["score"]
        by_session[sid].append(c)

    # Iterate sessions from best-scoring to worst in each round. Pinned clips
    # (sentinel score) naturally float to the top of their session's list.
    session_ids = sorted(by_session.keys(), key=lambda s: -session_best_score[s])

    selected: list[dict] = []
    selected_keys: set[str] = set()
    # (session_id, video_idx) -> [(start, end), ...] already picked ranges
    picked_ranges: dict[tuple[str, int], list[tuple[float, float]]] = {}

    def _too_close(cand: dict) -> bool:
        ranges = picked_ranges.get((cand["session_id"], cand["video_idx"]))
        if not ranges:
            return False
        s, e = cand["start"], cand["end"]
        for rs, re_ in ranges:
            # Overlap
            if s < re_ and e > rs:
                return True
            # Close neighbor on either side
            if min_gap_same_video > 0:
                gap = min(abs(s - re_), abs(rs - e))
                if gap < min_gap_same_video:
                    return True
        return False

    def _record(cand: dict) -> None:
        selected.append(cand)
        selected_keys.add(cand["key"])
        picked_ranges.setdefault(
            (cand["session_id"], cand["video_idx"]), []
        ).append((cand["start"], cand["end"]))

    # First, hard-include pinned clips (sentinel scores put them at list tops)
    for sid in session_ids:
        for c in by_session[sid]:
            if c.get("pinned") and c["key"] not in selected_keys:
                if len(selected) >= n_target:
                    break
                _record(c)
        if len(selected) >= n_target:
            break

    # Round-robin. Inside each session, we try in priority order:
    #   (a) a video_idx we haven't used for that session yet, without too_close
    #   (b) any candidate not too_close to existing picks
    #   (c) fallback: any remaining candidate (accepts overlap as last resort)
    max_rounds = n_target + 2
    for _ in range(max_rounds):
        if len(selected) >= n_target:
            break
        added_this_round = 0
        for sid in session_ids:
            if len(selected) >= n_target:
                break
            cands = by_session[sid]
            used_vids_in_session = {
                vidx for (s, vidx) in picked_ranges.keys() if s == sid
            }
            picked = None
            # (a) unused video_idx + not too close
            for c in cands:
                if c["key"] in selected_keys:
                    continue
                if c["video_idx"] in used_vids_in_session:
                    continue
                if _too_close(c):
                    continue
                picked = c; break
            # (b) any not-too-close candidate
            if picked is None:
                for c in cands:
                    if c["key"] in selected_keys:
                        continue
                    if _too_close(c):
                        continue
                    picked = c; break
            # (c) last-resort: accept overlap
            if picked is None:
                for c in cands:
                    if c["key"] not in selected_keys:
                        picked = c; break
            if picked is not None:
                _record(picked)
                added_this_round += 1
        if added_this_round == 0:
            break

    rejected = [c for c in sorted_all if c["key"] not in selected_keys]
    return selected, rejected


def select_summary_clips(plan: dict, summary_cfg: dict,
                         *, include_rejected: bool = False) -> dict:
    """Pure selection phase — reads cached plan data, no ffmpeg work.

    summary_cfg may include curation fields:
      - weights:      {"motion": float, "pose": float}  (override plan weights)
      - exclusions:   [{session_id, video_idx, start, end}, ...]
      - pins:         [{session_id, video_idx, start, end}, ...]
      - manual_order: ["sid:vidx:start-end", ...]  (optional override of chronological)

    Returns:
      {
        "params":   {clip_duration, total_duration, n_target, score_w_motion,
                     score_w_pose, edited_boost, profile},
        "selected": [cand, ...],
        "rejected": [cand, ...]  (only if include_rejected),
        "stats":    {n_enabled_videos, n_candidates, n_selected, n_excluded, n_pinned},
      }
    Each cand dict: {key, session_id, video_idx, source, path, start, end,
                     score, motion, pose, edited_boosted, pinned,
                     excluded_reason?}.
    """
    if not summary_cfg:
        summary_cfg = {}

    clip_dur   = float(summary_cfg.get("clip_duration", 1.2))
    total_dur  = float(summary_cfg.get("total_duration", 15))
    n_target   = int(summary_cfg["n_clips"]) if summary_cfg.get("n_clips") else max(1, int(total_dur / clip_dur))

    cfg = plan.get("config") or {}
    weights_override = summary_cfg.get("weights") or {}
    w_motion = float(weights_override.get("motion", cfg.get("SCORE_W_MOTION", 0.5)))
    w_pose   = float(weights_override.get("pose",   cfg.get("SCORE_W_POSE",   0.5)))

    exclusions = summary_cfg.get("exclusions") or []
    pins       = summary_cfg.get("pins")       or []
    manual_order = summary_cfg.get("manual_order")

    enabled = [v for v in plan["videos"]
               if v.get("clip") and v["clip"].get("enabled", True)]

    # Diversity controls — computed up-front so they're available for the
    # early-return params block too.
    diversify = summary_cfg.get("diversify")
    if diversify is None:
        diversify = _DIVERSIFY_DEFAULT
    min_gap = float(summary_cfg.get("min_gap_same_video",
                                    max(0.0, clip_dur * 1.5)))

    # Collect all candidates from enabled videos
    all_candidates: list[dict] = []
    for v in enabled:
        try:
            wins = _candidates_from_plan(v, clip_dur)
        except Exception as e:
            print(f"[summary] {v.get('source', '?')}: erro gerando candidatos — {e}")
            continue
        sid = _session_id_from_video(v)
        for w in wins:
            # Re-weight composite on the fly using override weights
            score = w["motion"] * w_motion + w["pose"] * w_pose
            if w["edited_boosted"]:
                score *= _EDITED_CLIP_BOOST
            key = _candidate_key(sid, v["video_idx"], w["start"], w["end"])
            cand = {
                "key":        key,
                "session_id": sid,
                "video_idx":  int(v["video_idx"]),
                "source":     v.get("source", ""),
                "path":       v.get("path", ""),
                "start":      round(w["start"], 3),
                "end":        round(w["end"], 3),
                "score":      round(score, 4),
                "motion":     round(w["motion"], 4),
                "pose":       round(w["pose"], 4),
                "edited_boosted": w["edited_boosted"],
                "pinned":     False,
                "_video_ref": v,   # internal — stripped before return
            }
            all_candidates.append(cand)

    if not all_candidates:
        return {
            "params": {
                "clip_duration": clip_dur, "total_duration": total_dur,
                "n_target": n_target, "score_w_motion": w_motion,
                "score_w_pose": w_pose, "edited_boost": _EDITED_CLIP_BOOST,
                "profile": plan.get("profile") or cfg.get("_profile"),
                "diversify": diversify, "min_gap_same_video": min_gap,
            },
            "selected": [],
            "rejected": [] if include_rejected else None,
            "stats": {"n_enabled_videos": len(enabled), "n_candidates": 0,
                      "n_selected": 0, "n_excluded": 0, "n_pinned": 0},
        }

    # Apply exclusions — mark them as rejected with reason
    excluded_set: list[dict] = []
    remaining: list[dict] = []
    for c in all_candidates:
        if _match_entry(exclusions, c["session_id"], c["video_idx"], c["start"], c["end"]):
            c = dict(c)
            c["excluded_reason"] = "user_excluded"
            excluded_set.append(c)
        else:
            remaining.append(c)

    # Apply pins — force these into top-N with sentinel score
    pinned_keys: set[str] = set()
    for c in remaining:
        if _match_entry(pins, c["session_id"], c["video_idx"], c["start"], c["end"]):
            c["pinned"] = True
            c["score"] = _PIN_SCORE_SENTINEL + c["score"]  # preserve relative order
            pinned_keys.add(c["key"])

    # Diversified selection: at least 1 per session, spread across videos,
    # avoid adjacent/overlapping clips from the same video.
    if diversify:
        selected, rejected_pool = _diversified_top_n(remaining, n_target, min_gap)
    else:
        remaining.sort(key=lambda x: -x["score"])
        selected = remaining[:n_target]
        rejected_pool = remaining[n_target:]

    # Decide final ordering — manual_order overrides chronological
    def _order_key_chrono(c):
        return (c["video_idx"], c["start"])

    if manual_order:
        order_index = {k: i for i, k in enumerate(manual_order)}
        selected.sort(key=lambda c: (order_index.get(c["key"], 1_000_000 + c["video_idx"]),))
    else:
        selected.sort(key=_order_key_chrono)

    # Strip internal refs before returning (caller shouldn't see _video_ref)
    def _public(c):
        out = {k: v for k, v in c.items() if k != "_video_ref"}
        # Undo pin sentinel in the surfaced score (show the "real" score)
        if out.get("pinned"):
            out["score"] = round(out["score"] - _PIN_SCORE_SENTINEL, 4)
        return out

    result = {
        "params": {
            "clip_duration": clip_dur,
            "total_duration": total_dur,
            "n_target": n_target,
            "score_w_motion": w_motion,
            "score_w_pose": w_pose,
            "edited_boost": _EDITED_CLIP_BOOST,
            "profile": plan.get("profile") or cfg.get("_profile"),
        },
        "selected": [_public(c) for c in selected],
        "stats": {
            "n_enabled_videos": len(enabled),
            "n_candidates": len(all_candidates),
            "n_selected": len(selected),
            "n_excluded": len(excluded_set),
            "n_pinned": len(pinned_keys),
        },
    }
    if include_rejected:
        # Combine user-excluded and unselected into rejected pool (with reasons)
        rej = []
        for c in rejected_pool:
            rej.append(_public(c))
        for c in excluded_set:
            rej.append(_public(c))
        # Sort rejected by -score so top candidates show first (user can pin them)
        rej.sort(key=lambda x: -x.get("score", 0))
        result["rejected"] = rej
    # Attach internal selected list for the renderer (keeps _video_ref)
    result["_selected_internal"] = selected
    return result


def build_summary_video(plan: dict, summary_cfg: dict,
                        work_dir: Path,
                        recap_data_path: Optional[Path] = None) -> Optional[str]:
    """Generate summary.mp4 in `work_dir` from top-scoring short clips
    across all enabled videos in `plan`. Returns path or None if no clips.

    If `recap_data_path` is provided, writes a JSON file there with the
    selected clips so Remotion's WeekRecap can consume them dynamically.
    """
    if not summary_cfg or not summary_cfg.get("enabled"):
        return None

    sel = select_summary_clips(plan, summary_cfg, include_rejected=False)
    selected_internal = sel.get("_selected_internal") or []
    if not selected_internal:
        return None

    out_w, out_h = _resolve_dims(plan)
    overlay_p = summary_cfg.get("overlay")
    total_dur = sel["params"]["total_duration"]

    # Render each window as a short MP4 honoring orientation/crop
    summary_dir = work_dir / "summary"
    summary_dir.mkdir(parents=True, exist_ok=True)
    rendered = []
    for i, cand in enumerate(selected_internal):
        v = cand["_video_ref"]
        clip_template = dict(v["clip"])
        clip_template["start"] = cand["start"]
        clip_template["end"]   = cand["end"]
        out_p = summary_dir / f"sum_{i:02d}.mp4"
        if extract_clip(v["path"], clip_template, plan["config"],
                        str(out_p), out_w, out_h):
            rendered.append(str(out_p))

    if not rendered:
        return None

    concat_p = work_dir / "summary.mp4"
    if not concatenate_clips(rendered, str(concat_p), plan["session_id"]):
        return None

    # Apply overlay to summary if configured.
    final_p = concat_p
    if overlay_p:
        ov_abs = _resolve_overlay_path(overlay_p)
        if ov_abs and ov_abs.is_file():
            final_with_ov = work_dir / "summary_ov.mp4"
            if apply_overlay(str(concat_p), str(ov_abs), str(final_with_ov),
                             out_w, out_h):
                final_p = final_with_ov

    # Export recap-data.json for Remotion WeekRecap
    if recap_data_path is not None:
        _write_recap_data(selected_internal, recap_data_path, total_dur=total_dur)

    return str(final_p)


def _write_recap_data(selected: list[dict], out_path: Path,
                      total_dur: float = 15.0) -> None:
    """Write recap-data.json consumed by Remotion WeekRecap.

    Schema:
      { total_duration: number, clips: [{ session, video, startSec }] }
      - total_duration: intended video length in seconds (drives durationInFrames)
      - session:  folder name under input/ (e.g. "S1_seg_forca_superiores")
      - video:    relative path from Remotion public/ root for staticFile()
      - startSec: best start time detected by the pipeline
    """
    clips = []
    for cand in selected:
        v = cand.get("_video_ref") or {}
        video_abs = Path(v.get("path", cand.get("path", "")))
        # Build "input/<session>/<filename>" relative path for staticFile()
        parts = video_abs.parts
        try:
            idx = next(i for i in range(len(parts) - 1, -1, -1)
                       if parts[i].lower() == "input")
            rel = "/".join(parts[idx:])
        except StopIteration:
            rel = f"input/{video_abs.parent.name}/{video_abs.name}"

        clips.append({
            "session":  video_abs.parent.name,
            "video":    rel,
            "startSec": round(cand["start"], 3),
        })

    payload = {
        "total_duration": round(total_dur, 3),
        "clips": clips,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = out_path.with_suffix(".tmp.json")
    tmp.write_text(json.dumps(payload, indent=2, ensure_ascii=False),
                   encoding="utf-8")
    tmp.replace(out_path)
    print(f"[summary] recap-data.json -> {out_path} ({len(clips)} clips, {total_dur}s)")


def _resolve_overlay_path(p: str) -> Path | None:
    """Try absolute first; then look in editor_corrida/overlays/ next to this file."""
    pp = Path(p)
    if pp.is_absolute() and pp.is_file():
        return pp
    # editor_corrida/overlays sits two levels up: pipeline/ → editor_corrida/
    overlays_dir = Path(__file__).resolve().parent.parent / "overlays"
    cand = overlays_dir / pp.name
    return cand if cand.is_file() else None


def _resolve_dims(plan: dict) -> tuple[int, int]:
    fmt = plan.get("output_format")
    if fmt:
        return format_dims(fmt)
    cfg = plan.get("config", {})
    return int(cfg.get("OUTPUT_W", 1080)), int(cfg.get("OUTPUT_H", 1080))
