"""
FastAPI backend for the local clip editor.

Run:
    python -m ui.server
"""
from __future__ import annotations

import json
import mimetypes
import os
import subprocess
import sys

if sys.stdout.encoding and sys.stdout.encoding.lower() != "utf-8":
    sys.stdout = open(sys.stdout.fileno(), mode="w", encoding="utf-8", buffering=1)
if sys.stderr.encoding and sys.stderr.encoding.lower() != "utf-8":
    sys.stderr = open(sys.stderr.fileno(), mode="w", encoding="utf-8", buffering=1)
import threading
import time
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, HTTPException, Request, UploadFile, File, Form
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from typing import List

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from pipeline.analyze import (  # noqa
    build_plan, load_plan, plan_path_for, save_plan, reanalyze_one,
)
from pipeline.config import (  # noqa
    DEFAULT_FORMAT, DEFAULT_PROFILE, FORMAT_PRESETS, PROFILES, PipelineConfig,
    format_aspect, format_dims, make_config,
)
from pipeline.detect import compute_crop  # noqa
from pipeline.render import render_plan, render_preview_clip  # noqa
from pipeline.clip_library import (  # noqa
    library_dir as _lib_dir, list_clips, remove_clip, clear_analysis_cache,
    load_index, clips_dir as _clips_dir,
)


EDITOR_DIR      = ROOT
CAROUSEL_DIR    = EDITOR_DIR.parent
INPUT_ROOT      = CAROUSEL_DIR / "input"
OVERLAYS_DIR    = EDITOR_DIR / "overlays"
PUBLIC_OVERLAYS = CAROUSEL_DIR / "public" / "overlays"
OUTPUT_DIR      = EDITOR_DIR / "out"
WEB_DIST        = EDITOR_DIR / "ui" / "web" / "dist"
THUMB_ROOT      = EDITOR_DIR / "_thumbs"  # generated thumbnails cache
LIB_DIR         = _lib_dir(str(INPUT_ROOT))  # _clip_library under input/


# ── HTML slide parser ────────────────────────────────────────────────────────

_BG_CLASS_MAP = {
    "s-sum":    "sum",
    "f-sup":    "sup",
    "c-regen":  "regen",
    "f-pernas": "pernas",
    "c-lad":    "lad",
    "c-z2":     "z2",
    "f-plio":   "plio",
    "c-b2b1":   "b2b1",
    "c-b2b2":   "b2b2",
}

def _parse_overlay_html(html_path: Path) -> list[dict]:
    """Parse a carousel HTML file and return a list of slide data dicts."""
    try:
        from bs4 import BeautifulSoup
    except ImportError:
        return []

    soup = BeautifulSoup(html_path.read_text(encoding="utf-8"), "html.parser")
    slides_out = []

    for idx, slide_el in enumerate(soup.select("div.slide")):
        classes = slide_el.get("class", [])
        slide_classes = [c for c in classes if c != "slide" and c != "active"]
        slide_class = slide_classes[0] if slide_classes else ""

        # Type
        if slide_class == "s-sum":
            stype = "summary"
        elif slide_class.startswith("f-"):
            stype = "strength"
        else:
            stype = "running"

        # Background key
        bg = _BG_CLASS_MAP.get(slide_class, "regen")

        # Chip
        chip_el = slide_el.select_one(".chip")
        chip_cls = chip_el.get("class", []) if chip_el else []
        chip_day  = (chip_el.select_one(".chip-day") or {}).get_text(strip=True) if chip_el else ""
        chip_type = (chip_el.select_one(".chip-type") or {}).get_text(strip=True) if chip_el else ""
        # normalize middle dots
        chip_type = chip_type.replace("\u00a0", " ").replace("\u00b7", "·").strip()

        # Ghost
        ghost_main = slide_el.select_one(".ghost-main")
        ghost_sub  = slide_el.select_one(".ghost-sub")
        ghost_forca = slide_el.select_one(".ghost-forca")
        ghost_series = slide_el.select_one(".ghost-series")

        ghost = {
            "text":       (ghost_forca or ghost_main or {}).get_text(strip=True) if (ghost_forca or ghost_main) else "",
            "subtext":    ghost_sub.get_text(strip=True) if ghost_sub else "",
            "opacity":    0.4,
            "isStrength": stype == "strength",
            "seriesLabel": ghost_series.get_text(strip=True) if ghost_series else "SÉRIES",
        }

        # sumHead
        sum_head_el = slide_el.select_one(".sum-head")
        sum_head = sum_head_el.get_text(strip=True) if sum_head_el else ""

        # Stats
        stats = []
        stat_id = idx * 10 + 1
        for stat_el in slide_el.select(".stat"):
            sv_el = stat_el.select_one(".sv")
            sl_el = stat_el.select_one(".sl")
            if not sv_el or not sl_el:
                continue
            is_alt = "alt" in (sv_el.get("class") or [])
            # value = text without the unit span
            u_el = sv_el.select_one(".u")
            unit = u_el.get_text(strip=True) if u_el else ""
            if u_el:
                u_el.extract()
            value = sv_el.get_text(strip=True)
            label = sl_el.get_text(strip=True)
            stats.append({"id": stat_id, "value": value, "unit": unit, "label": label, "isAlt": is_alt})
            stat_id += 1

        # Zone
        has_zone = bool(slide_el.select(".zbadge"))
        zone_badges = []
        for zb in slide_el.select(".zbadge"):
            zb_cls = [c for c in (zb.get("class") or []) if c.startswith("z") and len(c) == 2]
            if zb_cls:
                zone_badges.append(zb_cls[0])
        zbpm_el = slide_el.select_one(".zbpm")
        zone_bpm = zbpm_el.get_text(strip=True) if zbpm_el else ""

        # Bot label
        bot_label_el = slide_el.select_one(".bot-label")
        bot_label = bot_label_el.get_text(strip=True) if bot_label_el else ""

        slides_out.append({
            "type":     stype,
            "bg":       bg,
            "chip":     {"day": chip_day, "type": chip_type},
            "ghost":    ghost,
            "sumHead":  sum_head,
            "stats":    stats,
            "hasZone":  has_zone,
            "zone":     {"badges": zone_badges, "bpm": zone_bpm},
            "botLabel": bot_label,
        })

    return slides_out


app = FastAPI(title="Editor Corrida UI")
app.add_middleware(
    CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"],
)


# ─── Helpers ─────────────────────────────────────────────────────────────

def session_dir(session_id: str) -> Path:
    p = (INPUT_ROOT / session_id).resolve()
    if not p.is_dir():
        raise HTTPException(status_code=404, detail=f"session not found: {session_id}")
    if INPUT_ROOT.resolve() not in p.parents and p != INPUT_ROOT.resolve():
        raise HTTPException(status_code=400, detail="invalid session path")
    return p


def overlay_path_for(session_id: str) -> Path:
    return OVERLAYS_DIR / f"{session_id}.png"


def output_path_for(session_id: str, fmt: str = DEFAULT_FORMAT) -> Path:
    short = session_id.split("_")[0]
    suffix = "" if fmt == DEFAULT_FORMAT else f"_{fmt}"
    return OUTPUT_DIR / f"{short}_final{suffix}.mp4"


def preview_dir(session_id: str) -> Path:
    d = INPUT_ROOT / session_id / "_work" / "previews"
    d.mkdir(parents=True, exist_ok=True)
    return d


def thumb_dir_for(session_id: str) -> Path:
    d = THUMB_ROOT / session_id
    d.mkdir(parents=True, exist_ok=True)
    return d


def first_video_path(session_id: str) -> Optional[Path]:
    sdir = session_dir(session_id)
    for p in sorted(sdir.iterdir()):
        if p.suffix.lower() in (".mp4", ".mov") and "_work" not in p.name:
            return p
    return None


def _gen_thumb(video_path: Path, out_path: Path,
               at_seconds: float = 2.0,
               width: int = 480) -> bool:
    if out_path.is_file() and out_path.stat().st_size > 0:
        return True
    out_path.parent.mkdir(parents=True, exist_ok=True)
    try:
        subprocess.run(
            ["ffmpeg", "-y", "-ss", str(at_seconds), "-i", str(video_path),
             "-frames:v", "1", "-vf", f"scale={width}:-1",
             "-q:v", "4", str(out_path)],
            capture_output=True, check=True, text=True,
            encoding="utf-8", errors="replace"
        )
        return out_path.is_file() and out_path.stat().st_size > 0
    except Exception:
        return False


# ─── Background job tracking ─────────────────────────────────────────────

_jobs: dict[str, dict] = {}
_jobs_lock = threading.Lock()


def _run_job(job_id: str, fn, *args, **kwargs):
    print(f"[JOB START] {job_id}", flush=True)
    try:
        result = fn(*args, **kwargs)
        with _jobs_lock:
            _jobs[job_id]["status"] = "done"
            _jobs[job_id]["result"] = result
        print(f"[JOB DONE]  {job_id}  result={result}", flush=True)
    except Exception as e:
        import traceback
        with _jobs_lock:
            _jobs[job_id]["status"] = "error"
            _jobs[job_id]["error"] = str(e)
        print(f"[JOB ERROR] {job_id}  {e}", flush=True)
        traceback.print_exc()
    finally:
        with _jobs_lock:
            _jobs[job_id]["ended_at"] = time.time()


def start_job(kind: str, fn, *args, **kwargs) -> str:
    job_id = f"{kind}-{int(time.time()*1000)}"
    with _jobs_lock:
        _jobs[job_id] = {
            "id": job_id, "kind": kind, "status": "running",
            "started_at": time.time(), "error": None, "result": None,
            "progress": {"done": 0, "total": 0},
        }
    t = threading.Thread(target=_run_job, args=(job_id, fn) + args, kwargs=kwargs, daemon=True)
    t.start()
    return job_id


def _progress_updater(job_id: str):
    def upd(done: int, total: int, current_file: str = "", phase: str = ""):
        with _jobs_lock:
            if job_id in _jobs:
                _jobs[job_id]["progress"] = {
                    "done": done,
                    "total": total,
                    "current_file": current_file,
                    "phase": phase,
                }
        label = f" [{current_file}]" if current_file else ""
        ph = f" ({phase})" if phase else ""
        print(f"[PROGRESS] {job_id}  {done}/{total}{label}{ph}", flush=True)
    return upd


def _is_cancelled(job_id: str) -> bool:
    with _jobs_lock:
        j = _jobs.get(job_id)
        return bool(j and j.get("cancel_requested"))


# ─── API routes ──────────────────────────────────────────────────────────

@app.post("/api/sessions/create")
async def create_session(
    session_name: str = Form(...),
    template: str = Form("workout_week"),
    output_format: str = Form(None),
    files: List[UploadFile] = File(...),
    overlay: UploadFile = File(None),
):
    """Create a new session: save uploaded videos + optional overlay into a new
    folder under INPUT_ROOT. Frontend fires /analyze immediately after."""
    # Sanitize session name (no path traversal, ASCII-safe)
    safe_name = "".join(c if c.isalnum() or c in "_-" else "_" for c in session_name)[:80]
    if not safe_name:
        safe_name = f"project_{int(time.time())}"

    sdir = (INPUT_ROOT / safe_name).resolve()
    if INPUT_ROOT.resolve() != sdir.parent:
        raise HTTPException(400, "invalid session name")

    INPUT_ROOT.mkdir(parents=True, exist_ok=True)
    sdir.mkdir(parents=True, exist_ok=True)

    saved = []
    for f in files:
        fname = Path(f.filename).name  # strip any path parts
        dest = sdir / fname
        with dest.open("wb") as out:
            while True:
                chunk = await f.read(1 << 20)  # 1MB chunks
                if not chunk:
                    break
                out.write(chunk)
        saved.append(fname)

    # Optional overlay: save as <session_name>.png under overlays/
    if overlay is not None:
        OVERLAYS_DIR.mkdir(parents=True, exist_ok=True)
        overlay_dest = OVERLAYS_DIR / f"{safe_name}.png"
        with overlay_dest.open("wb") as out:
            while True:
                chunk = await overlay.read(1 << 20)
                if not chunk:
                    break
                out.write(chunk)

    return {
        "session_id":  safe_name,
        "input_dir":   str(sdir),
        "video_count": len(saved),
        "files":       saved,
        "template":    template,
        "output_format": output_format or DEFAULT_FORMAT,
    }


@app.get("/api/sessions")
def list_sessions():
    if not INPUT_ROOT.is_dir():
        return []

    raw: list[dict] = []
    raw_manifests: dict[str, dict] = {}

    for d in sorted(INPUT_ROOT.iterdir()):
        if not d.is_dir():
            continue
        videos = [p for p in d.iterdir()
                  if p.suffix.lower() in (".mp4", ".mov") and "_work" not in p.name]
        plan_p    = plan_path_for(str(d))
        overlay   = overlay_path_for(d.name)
        manifest_p = d / "manifest.json"
        has_output = any(output_path_for(d.name, fmt).is_file() for fmt in FORMAT_PRESETS)

        has_multi_manifest = False
        mdata: dict | None = None
        if manifest_p.is_file():
            try:
                mdata = json.loads(manifest_p.read_text(encoding="utf-8"))
                overlays: set[str] = set()
                for slots in (mdata.get("days") or {}).values():
                    for s in (slots or []):
                        overlays.add(s.get("overlay") or "__none__")
                has_multi_manifest = len(overlays) > 1
                if has_multi_manifest:
                    raw_manifests[d.name] = mdata
            except Exception:
                pass

        summary_cfg = None
        if mdata and mdata.get("summary"):
            summary_cfg = mdata["summary"]

        # Summary sessions: created by build_summary_session from a parent
        # project. They live under INPUT_ROOT like any other session but their
        # manifest marks type == 'summary' and points back to the source project.
        is_summary_sess   = bool(mdata and mdata.get("type") == "summary")
        source_project    = (mdata or {}).get("source_project")
        summary_sess_id   = (mdata or {}).get("summary_session_id")

        raw.append({
            "session_id":         d.name,
            "input_dir":          str(d),
            "video_count":        len(videos),
            "has_plan":           plan_p.is_file(),
            "has_overlay":        overlay.is_file(),
            "has_output":         has_output,
            "has_multi_manifest": has_multi_manifest,
            "manifest_summary":   summary_cfg,
            "child_sessions":     [],
            "is_child_session":   False,
            "is_summary":         is_summary_sess,
            "source_project":     source_project,
            "summary_session_id": summary_sess_id,
        })

    # Build parent → child relationships via overlay stems in manifests
    existing_ids = {s["session_id"] for s in raw}
    all_children: set[str] = set()

    # Re-read manifests for sessions not flagged has_multi_manifest so we can
    # resolve summary_session_id links even on projects without multi-overlay.
    def _manifest(sid):
        mf = raw_manifests.get(sid)
        if mf is not None:
            return mf
        mp = INPUT_ROOT / sid / "manifest.json"
        if mp.is_file():
            try:
                return json.loads(mp.read_text(encoding="utf-8"))
            except Exception:
                return {}
        return {}

    for s in raw:
        children: list[str] = []
        if s["has_multi_manifest"]:
            mdata = raw_manifests.get(s["session_id"]) or {}
            for slots in (mdata.get("days") or {}).values():
                for entry in (slots or []):
                    ov = entry.get("overlay") or ""
                    if ov:
                        stem = Path(ov).stem
                        if stem in existing_ids and stem not in children:
                            children.append(stem)
        # Add the summary session as a child (if one was materialized)
        if s.get("summary_session_id") and s["summary_session_id"] in existing_ids:
            if s["summary_session_id"] not in children:
                children.append(s["summary_session_id"])
        s["child_sessions"] = children
        all_children.update(children)

    out = []
    for s in raw:
        s["is_child_session"] = s["session_id"] in all_children
        # Include if: has videos OR is a project container OR is a summary
        # session (which has plan.json but no physical video files).
        if s["video_count"] > 0 or s["child_sessions"] or (s.get("is_summary") and s["has_plan"]):
            out.append(s)

    return out


@app.post("/api/sessions/{session_id}/save_manifest")
async def save_manifest_ep(session_id: str, request: Request):
    """Save manifest.json for a session without running analysis.
    Used to create a parent project container for a weekly calendar.
    Accepts either { manifest: {...} } or the manifest object directly."""
    sdir = session_dir(session_id)
    payload = await request.json()
    # Accept both { manifest: {...} } and direct { days: {...}, summary: {...} }
    if "manifest" in payload and isinstance(payload["manifest"], dict):
        m = payload["manifest"]
    elif "days" in payload:
        m = payload
    else:
        raise HTTPException(400, "manifest inválido — esperado {days: ...} ou {manifest: {days: ...}}")
    with (sdir / "manifest.json").open("w", encoding="utf-8") as fh:
        json.dump(m, fh, indent=2, ensure_ascii=False)
    return {"ok": True}


@app.get("/api/formats")
def get_formats():
    return [
        {"key": k, "w": w, "h": h, "aspect": round(w/h, 4),
         "label": {
             "feed_1x1":     "Feed 1:1",
             "feed_4x5":     "Feed 4:5",
             "stories_9x16": "Stories 9:16",
             "youtube_16x9": "YouTube 16:9",
         }.get(k, k)}
        for k, (w, h) in FORMAT_PRESETS.items()
    ]


def _overlay_label(name: str) -> str:
    """Derive readable label from filename like 'S2_ter_corrida_regenerativo.png'."""
    stem = Path(name).stem
    parts = stem.split("_")
    DAY_MAP = {
        "seg": "Seg", "ter": "Ter", "qua": "Qua", "qui": "Qui",
        "sex": "Sex", "sab": "Sáb", "dom": "Dom",
    }
    if len(parts) >= 3 and parts[1].lower() in DAY_MAP:
        day = DAY_MAP[parts[1].lower()]
        rest = " ".join(p.capitalize() for p in parts[2:])
        return f"{day} · {rest}"
    return stem.replace("_", " ")


@app.get("/api/overlays")
def list_overlays():
    if not OVERLAYS_DIR.is_dir():
        return []
    out = []
    for p in sorted(OVERLAYS_DIR.iterdir()):
        if p.suffix.lower() != ".png":
            continue
        out.append({
            "name":  p.name,
            "url":   f"/api/overlays/{p.name}",
            "label": _overlay_label(p.name),
        })
    return out


@app.post("/api/overlays/upload")
async def upload_overlay(overlay: UploadFile = File(...)):
    """Upload a PNG overlay so it appears in the dropdown for any project."""
    OVERLAYS_DIR.mkdir(parents=True, exist_ok=True)
    raw = Path(overlay.filename or "overlay.png").name
    safe = "".join(c if c.isalnum() or c in "._-" else "_" for c in raw)[:120]
    if not safe.lower().endswith(".png"):
        safe += ".png"
    dest = (OVERLAYS_DIR / safe).resolve()
    if OVERLAYS_DIR.resolve() != dest.parent:
        raise HTTPException(400, "nome inválido")
    with dest.open("wb") as out:
        while True:
            chunk = await overlay.read(1 << 20)
            if not chunk:
                break
            out.write(chunk)
    return {"name": safe, "url": f"/api/overlays/{safe}", "label": _overlay_label(safe)}


@app.get("/api/overlays/meta/{name}")
def get_overlay_meta(name: str):
    safe = "".join(c if c.isalnum() or c in "._-" else "_" for c in name)[:120]
    stem = Path(safe).stem
    meta_path = (OVERLAYS_DIR / f"{stem}.json").resolve()
    if OVERLAYS_DIR.resolve() != meta_path.parent:
        raise HTTPException(400, "nome inválido")
    if not meta_path.is_file():
        raise HTTPException(404, "metadados não encontrados")
    return json.loads(meta_path.read_text(encoding="utf-8"))


@app.put("/api/overlays/meta/{name}")
async def put_overlay_meta(name: str, request: Request):
    safe = "".join(c if c.isalnum() or c in "._-" else "_" for c in name)[:120]
    stem = Path(safe).stem
    meta_path = (OVERLAYS_DIR / f"{stem}.json").resolve()
    if OVERLAYS_DIR.resolve() != meta_path.parent:
        raise HTTPException(400, "nome inválido")
    OVERLAYS_DIR.mkdir(parents=True, exist_ok=True)
    body = await request.json()
    meta_path.write_text(json.dumps(body, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"ok": True}


@app.get("/api/overlays/html-slides")
def get_html_slides():
    """Return parsed slide data from all carousel HTML sources in public/overlays/."""
    result = []
    if not PUBLIC_OVERLAYS.is_dir():
        return result
    for html_file in sorted(PUBLIC_OVERLAYS.glob("*.html")):
        slides = _parse_overlay_html(html_file)
        result.append({"file": html_file.name, "slides": slides})
    return result


@app.get("/api/profiles")
def list_profiles():
    """Available detection profiles for the UI dropdown."""
    return [
        {"id": pid, "label": ("Corrida" if pid == "running" else
                              "Força"   if pid == "strength" else pid).strip(),
         "default": pid == DEFAULT_PROFILE}
        for pid in PROFILES.keys()
    ]


@app.get("/api/config/defaults")
def default_config():
    return PipelineConfig().to_dict()


@app.post("/api/sessions/{session_id}/analyze")
def analyze_session(session_id: str, payload: Optional[dict] = None):
    sdir = session_dir(session_id)
    overlay = overlay_path_for(session_id)
    payload = payload or {}

    output_format = payload.get("output_format") or DEFAULT_FORMAT
    if output_format not in FORMAT_PRESETS:
        raise HTTPException(400, f"formato inválido: {output_format}")

    overlay_enabled = bool(payload.get("overlay_enabled", overlay.is_file()))
    overlay_str = str(overlay) if overlay.is_file() else None
    # Skip the strict check: per-video overlays from the manifest may be the
    # actual source of overlay data even when the session-level PNG is absent.

    output = output_path_for(session_id, output_format)
    profile  = payload.get("profile") or DEFAULT_PROFILE
    cfg_dict = payload.get("config") or {}
    cfg      = make_config(profile, overrides=cfg_dict)

    # Manifest (per-video overlay/profile/day) and summary config are optional.
    raw_manifest = payload.get("manifest")
    manifest = _normalize_manifest(raw_manifest) if raw_manifest else None
    summary_cfg = payload.get("summary")

    # Persist manifest alongside session for future incremental edits.
    if manifest:
        with (sdir / "manifest.json").open("w", encoding="utf-8") as fh:
            json.dump({"days": raw_manifest.get("days", {}) if isinstance(raw_manifest, dict) else {},
                       "summary": summary_cfg or {}, "profile": profile}, fh, indent=2)

    job_id = f"analyze-{int(time.time()*1000)}"
    with _jobs_lock:
        _jobs[job_id] = {
            "id": job_id, "kind": "analyze", "status": "running",
            "started_at": time.time(), "error": None, "result": None,
            "progress": {"done": 0, "total": 0, "phase": "starting"},
            "cancel_requested": False,
        }

    def work():
        plan = build_plan(
            str(sdir), overlay_str, str(output),
            cfg=cfg, output_format=output_format,
            overlay_enabled=overlay_enabled,
            progress=_progress_updater(job_id),
            verbose=False,
            manifest=manifest,
            summary_cfg=summary_cfg,
            cancel_check=lambda: _is_cancelled(job_id),
            lib_dir=LIB_DIR,
        )
        save_plan(plan, plan_path_for(str(sdir)))
        return {"session_id": session_id, "video_count": len(plan["videos"])}

    print(f"[ANALYZE] session={session_id} format={output_format} profile={profile} overlay={overlay_enabled} job={job_id}", flush=True)
    threading.Thread(target=_run_job, args=(job_id, work), daemon=True).start()
    return {"job_id": job_id}


def _normalize_manifest(raw: dict) -> dict:
    """Convert frontend manifest {days: {dia: [{file, overlay, profile}]}}
    into flat {filename: {profile, overlay, day}} expected by build_plan."""
    flat: dict = {}
    if not isinstance(raw, dict):
        return flat
    days = raw.get("days") or raw  # accept both wrapped and flat
    for day, slots in (days or {}).items():
        if not isinstance(slots, list):
            continue
        for slot in slots:
            if not isinstance(slot, dict):
                continue
            fname = slot.get("file") or slot.get("filename")
            if not fname:
                continue
            entry = {}
            if slot.get("profile"):
                entry["profile"] = slot["profile"]
            if slot.get("overlay"):
                # Resolve overlay name → absolute path under OVERLAYS_DIR
                ov = slot["overlay"]
                if not Path(ov).is_absolute():
                    ov_path = (OVERLAYS_DIR / Path(ov).name).resolve()
                    if ov_path.is_file():
                        entry["overlay"] = str(ov_path)
                else:
                    entry["overlay"] = ov
            entry["day"] = day
            flat[Path(fname).name] = entry
    return flat


@app.post("/api/sessions/{session_id}/reanalyze_video")
async def reanalyze_video(session_id: str, request: Request):
    """Re-run analysis for a single video — used when user changes profile
    of an existing video in the editor."""
    sdir = session_dir(session_id)
    payload = await request.json()
    vidx = payload.get("video_idx")
    if vidx is None:
        raise HTTPException(400, "video_idx obrigatório")

    plan = load_plan(plan_path_for(str(sdir)))

    def work():
        new_plan = reanalyze_one(
            plan,
            video_idx=int(vidx),
            profile=payload.get("profile"),
            overlay=payload.get("overlay"),
            day=payload.get("day"),
        )
        save_plan(new_plan, plan_path_for(str(sdir)))
        v = next(x for x in new_plan["videos"] if x.get("video_idx") == int(vidx))
        return {"video_idx": int(vidx), "clip": v.get("clip")}

    job_id = start_job("reanalyze", work)
    return {"job_id": job_id}


@app.post("/api/jobs/{job_id}/cancel")
def cancel_job(job_id: str):
    with _jobs_lock:
        j = _jobs.get(job_id)
        if not j:
            raise HTTPException(404, "job não encontrado")
        if j.get("status") != "running":
            return {"ok": False, "reason": f"job já está {j.get('status')}"}
        j["cancel_requested"] = True
    print(f"[CANCEL] {job_id}", flush=True)
    return {"ok": True}


@app.post("/api/sessions/init")
async def init_session(request: Request):
    """Create an empty session folder so files can be uploaded in parallel."""
    payload = await request.json()
    raw_name = (payload.get("session_name") or "").strip()
    safe = "".join(c if c.isalnum() or c in "_-" else "_" for c in raw_name)[:80]
    if not safe:
        safe = f"project_{int(time.time())}"
    INPUT_ROOT.mkdir(parents=True, exist_ok=True)
    sdir = (INPUT_ROOT / safe).resolve()
    if INPUT_ROOT.resolve() != sdir.parent:
        raise HTTPException(400, "nome de sessão inválido")
    sdir.mkdir(parents=True, exist_ok=True)
    return {"session_id": safe, "input_dir": str(sdir)}


@app.post("/api/sessions/{session_id}/upload_file")
async def upload_one_file(session_id: str, file: UploadFile = File(...)):
    """Stream a single video into an existing session — for parallel uploads."""
    sdir = session_dir(session_id)
    fname = Path(file.filename or "video.mp4").name
    dest = (sdir / fname).resolve()
    if sdir.resolve() != dest.parent:
        raise HTTPException(400, "filename inválido")
    with dest.open("wb") as out:
        while True:
            chunk = await file.read(1 << 22)  # 4MB chunks for speed
            if not chunk:
                break
            out.write(chunk)
    return {"name": fname, "size": dest.stat().st_size}


@app.post("/api/sessions/{session_id}/split_by_manifest")
def split_by_manifest(session_id: str):
    """Split a calendar mega-session into individual sessions, one per overlay group.
    Copies files (no re-upload needed) and runs analysis sequentially in one job."""
    import shutil

    sdir = session_dir(session_id)
    manifest_p = sdir / "manifest.json"
    if not manifest_p.is_file():
        raise HTTPException(404, "manifest.json não existe — não é uma sessão calendar")

    manifest = json.loads(manifest_p.read_text(encoding="utf-8"))
    days = manifest.get("days") or {}
    profile_default = manifest.get("profile") or DEFAULT_PROFILE

    # Read config from source plan if it exists (preserves SKIP_POSE, CLIP_MIN etc.)
    source_plan_p = plan_path_for(str(sdir))
    source_cfg_dict: dict = {}
    source_fmt = DEFAULT_FORMAT
    if source_plan_p.is_file():
        try:
            sp = load_plan(source_plan_p)
            source_cfg_dict = sp.get("config") or {}
            source_fmt = sp.get("output_format") or DEFAULT_FORMAT
        except Exception:
            pass

    # Group files by overlay name (overlay → {overlay, profile, day, files[]})
    overlay_groups: dict[str, dict] = {}
    for day, entries in days.items():
        if not isinstance(entries, list):
            continue
        for entry in entries:
            fname = entry.get("file") or entry.get("filename")
            if not fname:
                continue
            overlay = entry.get("overlay") or "__no_overlay__"
            if overlay not in overlay_groups:
                overlay_groups[overlay] = {
                    "overlay":  entry.get("overlay") or None,
                    "profile":  entry.get("profile") or profile_default,
                    "day":      day,
                    "files":    [],
                }
            overlay_groups[overlay]["files"].append(fname)

    if not overlay_groups:
        raise HTTPException(400, "manifest sem entradas de arquivos")

    # Build session specs (copy files now, analyze later in background)
    session_specs = []
    for overlay_key, group in overlay_groups.items():
        if overlay_key != "__no_overlay__":
            raw_sid = Path(overlay_key).stem
        else:
            raw_sid = f"{session_id}_{group['day']}_{group['profile']}"

        safe_sid = "".join(c if c.isalnum() or c in "_-" else "_" for c in raw_sid)[:80]
        new_sdir = (INPUT_ROOT / safe_sid).resolve()
        if INPUT_ROOT.resolve() != new_sdir.parent:
            continue

        new_sdir.mkdir(parents=True, exist_ok=True)

        # Copy files (skip if already exists)
        copied = []
        for fname in group["files"]:
            src = (sdir / fname).resolve()
            dst = (new_sdir / fname).resolve()
            if new_sdir.resolve() not in dst.parents and dst != new_sdir.resolve():
                continue
            if src.is_file():
                if not dst.is_file():
                    try:
                        shutil.copy2(src, dst)
                    except Exception as e:
                        print(f"[SPLIT] copy failed: {e}", flush=True)
                        continue
                copied.append(fname)

        if not copied:
            continue

        # Save mini manifest
        mini_manifest = {
            "days": {
                group["day"]: [
                    {"file": f, "overlay": group["overlay"], "profile": group["profile"]}
                    for f in group["files"]
                ]
            },
            "summary": {"enabled": False},
            "profile": group["profile"],
        }
        with (new_sdir / "manifest.json").open("w", encoding="utf-8") as fh:
            json.dump(mini_manifest, fh, indent=2)

        # Resolve overlay
        overlay_path_str = None
        if group["overlay"]:
            ov_p = (OVERLAYS_DIR / Path(group["overlay"]).name).resolve()
            if ov_p.is_file():
                overlay_path_str = str(ov_p)

        session_specs.append({
            "session_id":    safe_sid,
            "sdir":          new_sdir,
            "overlay_path":  overlay_path_str,
            "output":        output_path_for(safe_sid, source_fmt),
            "output_format": source_fmt,
            "profile":       group["profile"],
            "mini_manifest": mini_manifest,
            "file_count":    len(copied),
            "overlay":       group["overlay"],
        })
        print(f"[SPLIT] queued session={safe_sid} files={len(copied)}", flush=True)

    if not session_specs:
        raise HTTPException(400, "nenhuma sessão criada — verifique os arquivos")

    # One background job that analyzes all sessions sequentially
    master_job_id = f"split-{int(time.time()*1000)}"
    with _jobs_lock:
        _jobs[master_job_id] = {
            "id": master_job_id, "kind": "split", "status": "running",
            "started_at": time.time(), "error": None, "result": None,
            "progress": {"done": 0, "total": len(session_specs), "current_file": "", "phase": "starting"},
            "cancel_requested": False,
        }

    def run_all():
        results = []
        total = len(session_specs)
        for i, spec in enumerate(session_specs):
            if _is_cancelled(master_job_id):
                break
            with _jobs_lock:
                if master_job_id in _jobs:
                    _jobs[master_job_id]["progress"] = {
                        "done": i, "total": total,
                        "current_file": spec["session_id"], "phase": "analyzing",
                    }
            print(f"[SPLIT] analyzing {i+1}/{total}: {spec['session_id']}", flush=True)

            # Build config: use source overrides (preserves SKIP_POSE etc.) + profile
            cfg = make_config(spec["profile"], overrides=source_cfg_dict)
            norm_mf = _normalize_manifest({"days": spec["mini_manifest"]["days"]})

            plan = build_plan(
                str(spec["sdir"]),
                spec["overlay_path"],
                str(spec["output"]),
                cfg=cfg,
                output_format=spec["output_format"],
                overlay_enabled=bool(spec["overlay_path"]),
                verbose=False,
                manifest=norm_mf,
                summary_cfg=None,
                workers=None,  # uses ANALYZE_WORKERS default
                lib_dir=LIB_DIR,
            )
            save_plan(plan, plan_path_for(str(spec["sdir"])))
            results.append({"session_id": spec["session_id"], "video_count": len(plan["videos"])})

        with _jobs_lock:
            if master_job_id in _jobs:
                _jobs[master_job_id]["progress"]["done"] = total
        return results

    threading.Thread(target=_run_job, args=(master_job_id, run_all), daemon=True).start()

    return {
        "job_id":         master_job_id,
        "source_session": session_id,
        "created":        [{"session_id": s["session_id"], "job_id": master_job_id,
                            "file_count": s["file_count"], "overlay": s["overlay"]}
                           for s in session_specs],
    }


@app.post("/api/sessions/{session_id}/analyze_incremental")
async def analyze_incremental(session_id: str, request: Request):
    """Analyze only the videos listed in `files` and merge into existing plan.
    Used by AddVideoDialog after uploading new files into an existing session."""
    sdir = session_dir(session_id)
    payload = await request.json()
    new_files = payload.get("files") or []
    if not new_files:
        raise HTTPException(400, "files vazio")

    plan_p = plan_path_for(str(sdir))
    if not plan_p.is_file():
        raise HTTPException(404, "plan.json não existe — rode /analyze antes")

    plan = load_plan(plan_p)
    base_cfg = PipelineConfig.from_dict(plan["config"])
    aspect = format_aspect(plan.get("output_format", DEFAULT_FORMAT))
    manifest = _normalize_manifest(payload.get("manifest")) if payload.get("manifest") else {}
    next_idx = max((v.get("video_idx", -1) for v in plan["videos"]), default=-1) + 1

    def work():
        from pipeline.analyze import _analyze_core, _resolve_video_cfg
        from pipeline.detect import build_pose_detector

        pose_detector = None
        added = []
        try:
            for offset, fname in enumerate(new_files):
                video_path = str((sdir / Path(fname).name).resolve())
                if not Path(video_path).is_file():
                    continue
                v_cfg, v_overlay, v_day = _resolve_video_cfg(
                    Path(fname).name, base_cfg, manifest)
                if not v_cfg.SKIP_POSE and pose_detector is None:
                    pose_detector = build_pose_detector()
                v = _analyze_core(video_path, next_idx + offset, v_cfg, aspect,
                                  pose_detector, overlay=v_overlay, day=v_day)
                added.append(v)
        finally:
            if pose_detector is not None:
                pose_detector.close()
        plan["videos"].extend(added)
        save_plan(plan, plan_path_for(str(sdir)))
        return {"added": len(added), "total": len(plan["videos"])}

    job_id = start_job("analyze_inc", work)
    return {"job_id": job_id}


@app.get("/api/sessions/{session_id}/plan")
def get_plan(session_id: str):
    sdir = session_dir(session_id)
    p = plan_path_for(str(sdir))
    if not p.is_file():
        raise HTTPException(status_code=404, detail="plan.json não existe — rode /analyze antes")
    return load_plan(p)


@app.put("/api/sessions/{session_id}/plan")
async def put_plan(session_id: str, request: Request):
    sdir = session_dir(session_id)
    plan = await request.json()
    if not isinstance(plan, dict) or "videos" not in plan:
        raise HTTPException(status_code=400, detail="plan inválido")
    # Keep output path consistent with output_format.
    fmt = plan.get("output_format", DEFAULT_FORMAT)
    plan["output"] = str(output_path_for(session_id, fmt))
    # Resolve overlay name → absolute path so render_plan can find the file.
    ov = plan.get("overlay")
    if ov and not Path(ov).is_absolute():
        ov_abs = (OVERLAYS_DIR / Path(ov).name).resolve()
        plan["overlay"] = str(ov_abs) if ov_abs.is_file() else ov
    save_plan(plan, plan_path_for(str(sdir)))
    return {"ok": True}


@app.post("/api/sessions/{session_id}/recompute_crop")
async def recompute_crop(session_id: str, request: Request):
    """Recompute crop rect for a given video in the current plan."""
    sdir = session_dir(session_id)
    payload = await request.json()
    vidx = payload.get("video_idx")
    if vidx is None:
        raise HTTPException(status_code=400, detail="video_idx obrigatório")
    plan = load_plan(plan_path_for(str(sdir)))
    cfg = PipelineConfig.from_dict(plan["config"])
    if "zoom" in payload:
        cfg.ZOOM_FACTOR = float(payload["zoom"])
    v = next((x for x in plan["videos"] if x["video_idx"] == vidx), None)
    if not v or not v.get("clip"):
        raise HTTPException(status_code=404, detail="video/clip não encontrado")
    clip = v["clip"]
    scene = {
        "eff_w": clip["eff_w"], "eff_h": clip["eff_h"],
        "subject_x": clip["subject_x"], "subject_y": clip["subject_y"],
    }
    aspect = format_aspect(plan.get("output_format", DEFAULT_FORMAT))
    crop = compute_crop(scene, cfg, aspect=aspect)
    clip["crop_w"] = crop["w"]
    clip["crop_h"] = crop["h"]
    clip["crop_x"] = crop["x"]
    clip["crop_y"] = crop["y"]
    clip.pop("crop_size", None)
    save_plan(plan, plan_path_for(str(sdir)))
    return clip


@app.post("/api/sessions/{session_id}/preview/{video_idx}")
def preview_clip(session_id: str, video_idx: int):
    """Generate a ≤2.5s ffmpeg preview applying current clip settings."""
    sdir = session_dir(session_id)
    plan = load_plan(plan_path_for(str(sdir)))
    v = next((x for x in plan["videos"] if x["video_idx"] == video_idx), None)
    if not v or not v.get("clip"):
        raise HTTPException(status_code=404, detail="video/clip not found")
    clip = v["clip"]
    out = preview_dir(session_id) / f"{video_idx:02d}_preview.mp4"
    out_w, out_h = format_dims(plan.get("output_format", DEFAULT_FORMAT))
    ok = render_preview_clip(v["path"], clip, plan["config"], str(out),
                             out_w=out_w, out_h=out_h)
    if not ok:
        raise HTTPException(status_code=500, detail="ffmpeg preview falhou")
    return {"url": f"/api/sessions/{session_id}/preview_file/{video_idx}",
            "mtime": out.stat().st_mtime}


@app.get("/api/sessions/{session_id}/preview_file/{video_idx}")
def preview_file(session_id: str, video_idx: int):
    p = preview_dir(session_id) / f"{video_idx:02d}_preview.mp4"
    if not p.is_file():
        raise HTTPException(status_code=404, detail="preview não gerado")
    return FileResponse(str(p), media_type="video/mp4")


@app.post("/api/sessions/{session_id}/render")
async def render_session(session_id: str, request: Request):
    sdir = session_dir(session_id)
    plan_p = plan_path_for(str(sdir))
    if not plan_p.is_file():
        raise HTTPException(status_code=404, detail="plan.json não existe")

    try:
        payload = await request.json()
    except Exception:
        payload = {}

    render_all  = bool((payload or {}).get("render_all"))
    source_path = (payload or {}).get("source_path")

    def work():
        plan = load_plan(plan_p)

        if source_path is not None:
            vids = [v for v in plan["videos"] if v.get("path") == source_path]
            if not vids:
                raise ValueError(f"source_path não encontrado no plano: {source_path}")
            single_plan = dict(plan)
            single_plan["videos"] = vids
            stem = Path(source_path).stem
            single_plan["output"] = str(output_path_for(f"{session_id}_{stem}", plan.get("output_format", DEFAULT_FORMAT)))
            output = render_plan(single_plan, lib_dir=LIB_DIR)
            return {"output": output}

        if render_all and any(v.get("day") for v in plan.get("videos", [])):
            # Group by day → one MP4 per day
            from collections import defaultdict
            by_day: dict[str, list] = defaultdict(list)
            for v in plan["videos"]:
                day = v.get("day") or "sem_dia"
                by_day[day].append(v)

            outputs = []
            for day, vids in sorted(by_day.items()):
                day_plan = dict(plan)
                day_plan["videos"] = vids
                day_out = str(output_path_for(f"{session_id}_{day}", plan.get("output_format", DEFAULT_FORMAT)))
                day_plan["output"] = day_out
                day_plan["session_id"] = f"{session_id}_{day}"
                out = render_plan(day_plan, lib_dir=LIB_DIR)
                outputs.append({"day": day, "output": out})

            return {"outputs": outputs}
        else:
            output = render_plan(plan, lib_dir=LIB_DIR)
            return {"output": output}

    job_id = start_job("render", work)
    return {"job_id": job_id}


def _aggregate_parent_plan(parent_session_id: str) -> tuple[dict, dict, list[str]]:
    """Load parent manifest + aggregate child plans into a single plan dict.

    Returns (manifest_data, agg_plan, child_ids). Raises HTTPException on errors.
    Shared between render_summary and summary_preview endpoints.
    """
    parent_dir = session_dir(parent_session_id)
    manifest_p = parent_dir / "manifest.json"
    if not manifest_p.is_file():
        raise HTTPException(404, "manifest.json não existe neste projeto")

    with manifest_p.open(encoding="utf-8") as f:
        manifest_data = json.load(f)

    child_ids = []
    for day_slots in (manifest_data.get("days") or {}).values():
        for entry in (day_slots or []):
            ov = entry.get("overlay") or ""
            if ov:
                stem = Path(ov).stem
                try:
                    cdir = session_dir(stem)
                except HTTPException:
                    continue
                if cdir.is_dir() and plan_path_for(str(cdir)).is_file():
                    if stem not in child_ids:
                        child_ids.append(stem)

    if not child_ids:
        raise HTTPException(400, "Nenhuma sessão filha com plan.json encontrada")

    combined_videos: list[dict] = []
    ref_plan = None
    for child_id in child_ids:
        cdir = session_dir(child_id)
        plan_p = plan_path_for(str(cdir))
        if not plan_p.is_file():
            continue
        child_plan = load_plan(plan_p)
        if ref_plan is None:
            ref_plan = child_plan
        combined_videos.extend(child_plan.get("videos", []))

    if not combined_videos or ref_plan is None:
        raise HTTPException(400, "Nenhum vídeo nos planos das sessões filhas")

    agg_plan = dict(ref_plan)
    agg_plan["videos"] = combined_videos
    agg_plan["session_id"] = parent_session_id
    return manifest_data, agg_plan, child_ids


@app.post("/api/sessions/{session_id}/render_summary")
async def render_summary(session_id: str, request: Request):
    """Render a weekly highlight reel for a parent project.
    Aggregates plans from all child sessions listed in the parent's manifest
    and runs build_summary_video across all of them."""
    parent_dir = session_dir(session_id)

    try:
        payload = await request.json()
    except Exception:
        payload = {}

    manifest_data, agg_plan, _child_ids = _aggregate_parent_plan(session_id)
    summary_cfg = payload.get("summary_cfg") or manifest_data.get("summary") or {}
    if not summary_cfg.get("enabled"):
        raise HTTPException(400, "Resumo da semana não está habilitado (summary.enabled=false)")

    def work():
        from pipeline.summary import build_summary_video
        out_dir = parent_dir / "summary_output"
        out_dir.mkdir(parents=True, exist_ok=True)

        # recap-data.json goes into Remotion's public/ so WeekRecap can read it
        recap_data_path = CAROUSEL_DIR / "public" / "recap-data.json"

        result_path = build_summary_video(agg_plan, summary_cfg, out_dir,
                                          recap_data_path=recap_data_path)
        if not result_path:
            raise RuntimeError("build_summary_video não gerou saída")

        return {"output": result_path, "session_id": session_id,
                "recap_data": str(recap_data_path)}

    job_id = start_job("render_summary", work)
    return {"job_id": job_id}


@app.post("/api/sessions/{session_id}/summary_preview")
async def summary_preview(session_id: str, request: Request):
    """Dry-run summary selection — returns the clip list with scores without
    any ffmpeg work. Synchronous because it only reads plan.json and does math.

    Body (all optional — falls back to manifest): {
      summary_cfg?:   {clip_duration, total_duration, overlay, enabled},
      weights?:       {motion, pose},
      exclusions?:    [{session_id, video_idx, start, end}, ...],
      pins?:          [{session_id, video_idx, start, end}, ...],
      manual_order?:  ["sid:vidx:start-end", ...],
    }
    """
    try:
        payload = await request.json()
    except Exception:
        payload = {}

    manifest_data, agg_plan, _child_ids = _aggregate_parent_plan(session_id)
    manifest_summary = manifest_data.get("summary") or {}

    # Merge: request body overrides manifest field-by-field
    override_cfg = payload.get("summary_cfg") or {}
    effective_cfg = {
        **manifest_summary,
        **override_cfg,
    }
    # Curation fields live at top-level of payload too; merge into effective cfg
    for k in ("weights", "exclusions", "pins", "manual_order"):
        if payload.get(k) is not None:
            effective_cfg[k] = payload[k]
        elif manifest_summary.get(k) is not None and effective_cfg.get(k) is None:
            effective_cfg[k] = manifest_summary.get(k)

    from pipeline.summary import select_summary_clips
    result = select_summary_clips(agg_plan, effective_cfg, include_rejected=True)
    # Drop internal-only _selected_internal before returning JSON
    result.pop("_selected_internal", None)
    # Echo the effective config so the frontend can reflect it
    result["effective_cfg"] = {
        "enabled": bool(effective_cfg.get("enabled", manifest_summary.get("enabled", True))),
        "clip_duration": effective_cfg.get("clip_duration"),
        "total_duration": effective_cfg.get("total_duration"),
        "overlay": effective_cfg.get("overlay"),
        "weights": effective_cfg.get("weights"),
        "exclusions": effective_cfg.get("exclusions") or [],
        "pins": effective_cfg.get("pins") or [],
        "manual_order": effective_cfg.get("manual_order") or [],
    }
    return result


@app.post("/api/sessions/{session_id}/summary_curation")
async def summary_curation(session_id: str, request: Request):
    """Persist curation state (weights, exclusions, pins, manual_order, params)
    into the parent project's manifest.json summary block."""
    parent_dir = session_dir(session_id)
    manifest_p = parent_dir / "manifest.json"
    if not manifest_p.is_file():
        raise HTTPException(404, "manifest.json não existe neste projeto")

    try:
        payload = await request.json()
    except Exception:
        payload = {}

    with manifest_p.open(encoding="utf-8") as f:
        manifest_data = json.load(f)

    summary = dict(manifest_data.get("summary") or {})
    # Basic params (if sent)
    for k in ("enabled", "clip_duration", "total_duration", "overlay"):
        if k in payload and payload[k] is not None:
            summary[k] = payload[k]
    # Curation state
    for k in ("weights", "exclusions", "pins", "manual_order"):
        if k in payload:
            summary[k] = payload[k]

    manifest_data["summary"] = summary
    tmp = manifest_p.with_suffix(".tmp.json")
    tmp.write_text(json.dumps(manifest_data, indent=2, ensure_ascii=False),
                   encoding="utf-8")
    tmp.replace(manifest_p)
    return {"ok": True, "summary": summary}


@app.get("/api/sessions/{session_id}/summary_thumb")
def summary_thumb(session_id: str, video_idx: int, at: float):
    """Thumbnail at an arbitrary timestamp. Cached on disk by (vidx, at_tenths)."""
    sdir = session_dir(session_id)
    plan = load_plan(plan_path_for(str(sdir)))
    v = next((x for x in plan["videos"] if int(x.get("video_idx", -1)) == int(video_idx)), None)
    if not v:
        raise HTTPException(404, "video not found in plan")
    at_clamped = max(0.0, float(at))
    at_key = int(round(at_clamped * 10))  # 0.1s resolution
    tdir = thumb_dir_for(session_id)
    out = tdir / f"sum_{int(video_idx):02d}_{at_key:06d}.jpg"
    if not out.is_file():
        if not _gen_thumb(Path(v["path"]), out, at_seconds=at_clamped, width=320):
            raise HTTPException(500, "ffmpeg thumb falhou")
    return FileResponse(str(out), media_type="image/jpeg")


@app.get("/api/sessions/{session_id}/summary_clip_preview")
def summary_clip_preview(session_id: str, video_idx: int, start: float, end: float):
    """Extract a short MP4 of the summary window — cached on disk.

    Applies the video's current clip settings (orient/crop) so what the user
    sees matches what the final summary will contain.
    """
    sdir = session_dir(session_id)
    plan = load_plan(plan_path_for(str(sdir)))
    v = next((x for x in plan["videos"] if int(x.get("video_idx", -1)) == int(video_idx)), None)
    if not v or not v.get("clip"):
        raise HTTPException(404, "video/clip not found in plan")

    s = max(0.0, float(start))
    e = max(s + 0.1, float(end))
    s_key = int(round(s * 100))
    e_key = int(round(e * 100))
    tdir = thumb_dir_for(session_id)
    out = tdir / f"sumclip_{int(video_idx):02d}_{s_key:07d}_{e_key:07d}.mp4"

    if not out.is_file():
        clip = dict(v["clip"])
        clip["start"] = s
        clip["end"]   = e
        out_w, out_h = format_dims(plan.get("output_format", DEFAULT_FORMAT))
        if not render_preview_clip(v["path"], clip, plan["config"],
                                   str(out), out_w=out_w, out_h=out_h,
                                   max_duration=max(0.1, e - s)):
            raise HTTPException(500, "ffmpeg preview falhou")
    return FileResponse(str(out), media_type="video/mp4")


@app.post("/api/sessions/{session_id}/build_summary_session")
async def build_summary_session(session_id: str, request: Request):
    """Materialize the current summary curation into a NEW editable session.

    Creates `input/{session_id}_resumo/` with a plan.json where each selected
    summary window becomes a regular video entry. The new session reuses the
    original video files (no copies) — its plan.json stores composite source
    names like "<origem>/<file.mp4>" that `stream_video` resolves against
    INPUT_ROOT. The parent project's manifest.json gets `summary_session_id`
    so the list endpoint surfaces the new session as a child.

    Returns {session_id, path, n_clips}.
    """
    parent_dir = session_dir(session_id)
    manifest_p = parent_dir / "manifest.json"
    if not manifest_p.is_file():
        raise HTTPException(404, "manifest.json não existe neste projeto")

    try:
        payload = await request.json()
    except Exception:
        payload = {}

    manifest_data, agg_plan, _child_ids = _aggregate_parent_plan(session_id)
    manifest_summary = manifest_data.get("summary") or {}

    # Merge override cfg + manifest (same logic as summary_preview)
    override_cfg = payload.get("summary_cfg") or {}
    effective_cfg = {**manifest_summary, **override_cfg}
    for k in ("weights", "exclusions", "pins", "manual_order",
              "diversify", "min_gap_same_video"):
        if payload.get(k) is not None:
            effective_cfg[k] = payload[k]
    effective_cfg["enabled"] = True  # force-enable for the selection step

    from pipeline.summary import select_summary_clips
    sel = select_summary_clips(agg_plan, effective_cfg, include_rejected=False)
    selected = sel.get("_selected_internal") or []
    if not selected:
        raise HTTPException(400, "Nenhum clip selecionado — curadoria vazia")

    # Build the new session layout
    new_sid = f"{session_id}_resumo"
    new_dir = (INPUT_ROOT / new_sid)
    new_dir.mkdir(parents=True, exist_ok=True)

    # Build a new plan — each selected window becomes a video entry.
    new_videos = []
    input_root_abs = INPUT_ROOT.resolve()
    for i, cand in enumerate(selected):
        v_orig = cand["_video_ref"]
        path_abs = Path(v_orig["path"])
        # Compose "<src_session>/<filename>" so stream_video can resolve it
        try:
            rel = path_abs.resolve().relative_to(input_root_abs).as_posix()
        except ValueError:
            # Path outside INPUT_ROOT — fall back to basename (may break preview)
            rel = Path(v_orig.get("source", path_abs.name)).name

        clip_orig = dict(v_orig.get("clip") or {})
        # Narrow the clip window to the summary window; keep all other fields
        clip_new = dict(clip_orig)
        clip_new["start"]    = round(cand["start"], 3)
        clip_new["end"]      = round(cand["end"], 3)
        clip_new["duration"] = v_orig.get("duration") or clip_orig.get("duration")
        clip_new["enabled"]  = True
        # Preserve scoring metadata so Inspector still shows it
        clip_new["score"]  = cand.get("score", clip_orig.get("score"))
        clip_new["motion"] = cand.get("motion", clip_orig.get("motion"))
        clip_new["pose"]   = cand.get("pose", clip_orig.get("pose"))

        new_videos.append({
            "path":     str(path_abs),
            "source":   rel,
            "video_idx": i,
            "duration": v_orig.get("duration"),
            "width":    v_orig.get("width"),
            "height":   v_orig.get("height"),
            "fps":      v_orig.get("fps"),
            "rotation": v_orig.get("rotation"),
            "profile":  v_orig.get("profile"),
            "scenes":   v_orig.get("scenes") or [],
            "selected_scene_idx": v_orig.get("selected_scene_idx", 0),
            "clip":     clip_new,
            # Origin metadata — shown in UI, useful for render-time lookups
            "_origin_session": cand.get("session_id"),
            "_origin_video_idx": int(v_orig.get("video_idx", 0)),
        })

    # Copy reference plan-level config from the aggregate; leave overlay blank
    # unless the summary has one configured (that's meant for the summary reel
    # itself and not each clip, so we intentionally don't propagate it here).
    new_plan = {
        "session_id":      new_sid,
        "input_dir":       str(new_dir),
        "overlay":         None,
        "overlay_enabled": False,
        "output":          str(output_path_for(new_sid, agg_plan.get("output_format", DEFAULT_FORMAT))),
        "output_format":   agg_plan.get("output_format", DEFAULT_FORMAT),
        "ordering":        "manual",
        "profile":         agg_plan.get("profile"),
        "config":          agg_plan.get("config") or {},
        "videos":          new_videos,
    }

    # Save plan.json and a small manifest identifying this as a summary session
    plan_p = plan_path_for(str(new_dir))
    plan_p.parent.mkdir(parents=True, exist_ok=True)
    tmp_plan = plan_p.with_suffix(".tmp.json")
    tmp_plan.write_text(json.dumps(new_plan, indent=2, ensure_ascii=False,
                                    default=str),
                        encoding="utf-8")
    tmp_plan.replace(plan_p)

    new_manifest = {
        "type":           "summary",
        "source_project": session_id,
        "summary":        effective_cfg,
        "n_clips":        len(new_videos),
    }
    (new_dir / "manifest.json").write_text(
        json.dumps(new_manifest, indent=2, ensure_ascii=False),
        encoding="utf-8")

    # Link it from the parent manifest so the list endpoint exposes it
    manifest_data["summary_session_id"] = new_sid
    tmp_parent = manifest_p.with_suffix(".tmp.json")
    tmp_parent.write_text(json.dumps(manifest_data, indent=2, ensure_ascii=False),
                          encoding="utf-8")
    tmp_parent.replace(manifest_p)

    return {"session_id": new_sid, "path": str(new_dir),
            "n_clips": len(new_videos)}


@app.delete("/api/sessions/{session_id}")
async def delete_session(session_id: str):
    """Remove only editor-generated artifacts for a session.
    Deletes: plan.json, manifest.json, _work/ folder, output .mp4 files.
    PRESERVES: original video files (.mp4/.mov) in the session folder.
    The session folder itself is only removed if it becomes empty of videos."""
    import shutil as _shutil
    sdir = session_dir(session_id)
    if not sdir.is_dir():
        raise HTTPException(404, f"sessão '{session_id}' não encontrada")

    removed = []

    # Remove generated artifacts inside the session folder
    artifacts = ["plan.json", "manifest.json"]
    for name in artifacts:
        p = sdir / name
        if p.is_file():
            try:
                p.unlink()
                removed.append(name)
            except Exception:
                pass

    # Remove _work/ subfolder (previews, crops, temp files)
    work_dir = sdir / "_work"
    if work_dir.is_dir():
        try:
            _shutil.rmtree(str(work_dir))
            removed.append("_work/")
        except Exception:
            pass

    # Remove summary_output/ subfolder
    sum_dir = sdir / "summary_output"
    if sum_dir.is_dir():
        try:
            _shutil.rmtree(str(sum_dir))
            removed.append("summary_output/")
        except Exception:
            pass

    # Remove output .mp4 files in out/ directory
    for fmt_key in ("feed_1x1", "stories_9x16", "landscape_16x9"):
        out = output_path_for(session_id, fmt_key)
        if out and Path(out).is_file():
            try:
                Path(out).unlink()
                removed.append(str(out))
            except Exception:
                pass

    # Remove thumbnail cache for this session
    thumb_d = THUMB_ROOT / session_id
    if thumb_d.is_dir():
        try:
            _shutil.rmtree(str(thumb_d))
            removed.append("_thumbs/")
        except Exception:
            pass

    return {"deleted": session_id, "removed": removed}


@app.get("/api/jobs/{job_id}")
def job_status(job_id: str):
    with _jobs_lock:
        j = _jobs.get(job_id)
    if not j:
        raise HTTPException(status_code=404, detail="job não encontrado")
    return j


# ─── Thumbnails ──────────────────────────────────────────────────────────

@app.get("/api/sessions/{session_id}/preview_thumb")
def session_preview_thumb(session_id: str):
    """Single thumbnail from the first video in a session (for card art)."""
    v = first_video_path(session_id)
    if not v:
        raise HTTPException(404, "nenhum video")
    out = thumb_dir_for(session_id) / "session_thumb.jpg"
    if not _gen_thumb(v, out, at_seconds=2.0, width=640):
        raise HTTPException(500, "falha ao gerar thumb")
    return FileResponse(str(out), media_type="image/jpeg")


@app.get("/api/sessions/{session_id}/thumb/{video_idx}")
def clip_thumb(session_id: str, video_idx: int):
    """Thumbnail at clip.start for a given video in the plan."""
    sdir = session_dir(session_id)
    plan_p = plan_path_for(str(sdir))
    if not plan_p.is_file():
        raise HTTPException(404, "plan.json não existe")
    plan = load_plan(plan_p)
    v = next((x for x in plan["videos"] if x["video_idx"] == video_idx), None)
    if not v:
        raise HTTPException(404, "video não no plan")
    at = float(v.get("clip", {}).get("start") or 1.0)
    out = thumb_dir_for(session_id) / f"clip_{video_idx:02d}.jpg"
    # Always regenerate so thumbnail reflects current clip.start.
    out.unlink(missing_ok=True)
    if not _gen_thumb(Path(v["path"]), out, at_seconds=at, width=320):
        raise HTTPException(500, "falha ao gerar thumb")
    return FileResponse(str(out), media_type="image/jpeg",
                        headers={"Cache-Control": "no-store"})


# ─── Static video streaming with Range support ──────────────────────────

def _stream_range(path: Path, start: int, end: int, chunk_size: int = 1 << 20):
    with open(path, "rb") as f:
        f.seek(start)
        remaining = end - start + 1
        while remaining > 0:
            data = f.read(min(chunk_size, remaining))
            if not data:
                break
            remaining -= len(data)
            yield data


@app.get("/api/sessions/{session_id}/video/{filename:path}")
def stream_video(session_id: str, filename: str, request: Request):
    # Summary sessions reference videos from OTHER session folders via composite
    # sources like "<origin_session>/<file.mp4>". Detect that and resolve
    # against INPUT_ROOT (with a path-traversal guard). Plain filenames still
    # resolve inside the current session dir.
    input_root_abs = INPUT_ROOT.resolve()
    if "/" in filename or "\\" in filename:
        fpath = (INPUT_ROOT / filename).resolve()
        if input_root_abs not in fpath.parents or not fpath.is_file():
            raise HTTPException(status_code=404, detail="video não existe")
    else:
        sdir = session_dir(session_id)
        fpath = (sdir / filename).resolve()
        if sdir.resolve() not in fpath.parents or not fpath.is_file():
            raise HTTPException(status_code=404, detail="video não existe")

    file_size = fpath.stat().st_size
    range_hdr = request.headers.get("range")
    media_type = mimetypes.guess_type(str(fpath))[0] or "video/mp4"

    if range_hdr and range_hdr.startswith("bytes="):
        try:
            s, e = range_hdr[6:].split("-")
            start = int(s) if s else 0
            end = int(e) if e else file_size - 1
        except ValueError:
            raise HTTPException(status_code=400, detail="Range header inválido")
        end = min(end, file_size - 1)
        headers = {
            "Content-Range":  f"bytes {start}-{end}/{file_size}",
            "Accept-Ranges":  "bytes",
            "Content-Length": str(end - start + 1),
        }
        return StreamingResponse(_stream_range(fpath, start, end),
                                 status_code=206, media_type=media_type, headers=headers)

    return FileResponse(str(fpath), media_type=media_type,
                        headers={"Accept-Ranges": "bytes"})


# ─── Reference video endpoints (Phase 5) ────────────────────────────────

@app.get("/api/reference/deps")
def reference_deps():
    """Check which optional dependencies are available."""
    from pipeline.reference import check_deps
    return check_deps()


@app.post("/api/sessions/{session_id}/reference/download")
async def reference_download(session_id: str, request: Request):
    from pipeline.reference import download_reference
    sdir = session_dir(session_id)
    payload = await request.json()
    url = (payload or {}).get("url", "").strip()
    if not url:
        raise HTTPException(400, "url obrigatória")

    ref_dir = sdir / "_work" / "reference"

    def work():
        return download_reference(url, ref_dir)

    job_id = start_job("ref_download", work)
    return {"job_id": job_id}


@app.post("/api/sessions/{session_id}/reference/analyze")
def reference_analyze(session_id: str):
    """Detect beats + onsets on already-downloaded reference."""
    from pipeline.reference import detect_beats
    sdir = session_dir(session_id)
    ref_dir = sdir / "_work" / "reference"
    audio = ref_dir / "reference_audio.m4a"
    if not audio.is_file():
        raise HTTPException(404, "reference não baixada ainda")

    def work():
        result = detect_beats(audio)
        # Persist
        with (ref_dir / "beats.json").open("w", encoding="utf-8") as f:
            json.dump(result, f, indent=2)
        return result

    job_id = start_job("ref_analyze", work)
    return {"job_id": job_id}


@app.post("/api/sessions/{session_id}/reference/transcribe")
def reference_transcribe(session_id: str):
    """Transcribe reference audio via whisper."""
    from pipeline.reference import transcribe
    sdir = session_dir(session_id)
    ref_dir = sdir / "_work" / "reference"
    audio = ref_dir / "reference_audio.m4a"
    if not audio.is_file():
        raise HTTPException(404, "reference não baixada ainda")

    def work():
        segs = transcribe(audio)
        with (ref_dir / "captions.json").open("w", encoding="utf-8") as f:
            json.dump(segs, f, indent=2, ensure_ascii=False)
        return {"count": len(segs)}

    job_id = start_job("ref_transcribe", work)
    return {"job_id": job_id}


@app.get("/api/sessions/{session_id}/reference")
def reference_get(session_id: str):
    """Return persisted reference metadata, beats and captions if any."""
    sdir = session_dir(session_id)
    ref_dir = sdir / "_work" / "reference"
    out = {"has_video": False, "has_beats": False, "has_captions": False}
    meta_p = ref_dir / "reference_meta.json"
    if meta_p.is_file():
        out["meta"] = json.loads(meta_p.read_text(encoding="utf-8"))
        out["has_video"] = True
    beats_p = ref_dir / "beats.json"
    if beats_p.is_file():
        out["beats"] = json.loads(beats_p.read_text(encoding="utf-8"))
        out["has_beats"] = True
    caps_p = ref_dir / "captions.json"
    if caps_p.is_file():
        out["captions"] = json.loads(caps_p.read_text(encoding="utf-8"))
        out["has_captions"] = True
    return out


@app.post("/api/sessions/{session_id}/reference/apply_rhythm")
async def reference_apply_rhythm(session_id: str, request: Request):
    """Apply beat-rhythm to the plan's clip timings."""
    from pipeline.reference import apply_rhythm_to_plan
    sdir = session_dir(session_id)
    payload = await request.json()
    target_beats = int(payload.get("target_beats", 1))

    plan = load_plan(plan_path_for(str(sdir)))
    ref_dir = sdir / "_work" / "reference"
    beats_p = ref_dir / "beats.json"
    if not beats_p.is_file():
        raise HTTPException(404, "beats.json não existe — rode /analyze antes")
    beats = json.loads(beats_p.read_text(encoding="utf-8")).get("beats", [])

    updated = apply_rhythm_to_plan(plan, beats, target_beats=target_beats)
    save_plan(updated, plan_path_for(str(sdir)))
    return updated


@app.get("/api/sessions/{session_id}/reference/video")
def reference_video(session_id: str):
    sdir = session_dir(session_id)
    ref_dir = sdir / "_work" / "reference"
    for ext in (".mp4", ".webm", ".mkv", ".mov"):
        p = ref_dir / f"reference{ext}"
        if p.is_file():
            return FileResponse(str(p), media_type="video/mp4")
    raise HTTPException(404, "reference não baixada")


@app.get("/api/overlays/{filename}")
def get_overlay(filename: str):
    p = OVERLAYS_DIR / filename
    if not p.is_file():
        raise HTTPException(status_code=404, detail="overlay não existe")
    return FileResponse(str(p), media_type="image/png")


@app.get("/api/sessions/{session_id}/output")
def get_output(session_id: str, format: str = DEFAULT_FORMAT):
    if format not in FORMAT_PRESETS:
        raise HTTPException(400, "formato inválido")
    p = output_path_for(session_id, format)
    if not p.is_file():
        raise HTTPException(status_code=404, detail="output não existe")
    return FileResponse(str(p), media_type="video/mp4")


# ─── Clip library endpoints ──────────────────────────────────────────────────

@app.get("/api/library")
def library_list(
    day: str = None,
    sport_type: str = None,
    date_from: str = None,
    date_to: str = None,
):
    filters = {
        "day": day or "",
        "sport_type": sport_type or "",
        "date_from": date_from or "",
        "date_to": date_to or "",
    }
    clips = list_clips(LIB_DIR, filters)
    return clips


@app.get("/api/library/{clip_id}/stream")
def library_stream(clip_id: str, request: Request):
    """Stream a library clip MP4 with Range support."""
    fpath = (_clips_dir(LIB_DIR) / f"{clip_id}.mp4").resolve()
    if not fpath.is_file():
        raise HTTPException(404, "clip não encontrado")

    file_size = fpath.stat().st_size
    range_hdr = request.headers.get("range")
    if range_hdr and range_hdr.startswith("bytes="):
        try:
            s, e = range_hdr[6:].split("-")
            start = int(s) if s else 0
            end = int(e) if e else file_size - 1
        except ValueError:
            raise HTTPException(400, "Range header inválido")
        end = min(end, file_size - 1)
        headers = {
            "Content-Range":  f"bytes {start}-{end}/{file_size}",
            "Accept-Ranges":  "bytes",
            "Content-Length": str(end - start + 1),
        }
        return StreamingResponse(_stream_range(fpath, start, end),
                                 status_code=206, media_type="video/mp4", headers=headers)
    return FileResponse(str(fpath), media_type="video/mp4",
                        headers={"Accept-Ranges": "bytes"})


@app.get("/api/library/{clip_id}/thumb")
def library_thumb(clip_id: str):
    """Thumbnail for a library clip."""
    mp4 = (_clips_dir(LIB_DIR) / f"{clip_id}.mp4").resolve()
    if not mp4.is_file():
        raise HTTPException(404, "clip não encontrado")
    out = THUMB_ROOT / "_library" / f"{clip_id}.jpg"
    if not _gen_thumb(mp4, out, at_seconds=0.5, width=320):
        raise HTTPException(500, "falha ao gerar thumb")
    return FileResponse(str(out), media_type="image/jpeg")


@app.delete("/api/library/{clip_id}")
def library_delete(clip_id: str):
    ok = remove_clip(LIB_DIR, clip_id)
    if not ok:
        raise HTTPException(404, "clip não encontrado")
    return {"ok": True}


@app.delete("/api/library/cache")
def library_clear_cache():
    count = clear_analysis_cache(LIB_DIR)
    return {"ok": True, "removed": count}


@app.post("/api/library/project")
async def library_create_project(request: Request):
    """Create a new session from selected library clip IDs.

    Payload: { clip_ids: [str], session_name: str, overlay: str?, output_format: str? }
    """
    payload = await request.json()
    clip_ids: list = payload.get("clip_ids") or []
    if not clip_ids:
        raise HTTPException(400, "clip_ids obrigatório")

    raw_name = (payload.get("session_name") or f"reel_{int(time.time())}").strip()
    safe_name = "".join(c if c.isalnum() or c in "_-" else "_" for c in raw_name)[:80]

    sdir = (INPUT_ROOT / safe_name).resolve()
    if INPUT_ROOT.resolve() != sdir.parent:
        raise HTTPException(400, "nome inválido")
    sdir.mkdir(parents=True, exist_ok=True)

    index = load_index(LIB_DIR)
    by_id = {c["clip_id"]: c for c in index.get("clips", [])}

    import shutil as _shutil
    videos = []
    for i, cid in enumerate(clip_ids):
        entry = by_id.get(cid)
        if not entry:
            continue
        src = (_clips_dir(LIB_DIR) / f"{cid}.mp4").resolve()
        if not src.is_file():
            continue
        fname = f"{i:02d}_{cid}.mp4"
        dst = sdir / fname
        _shutil.copy2(src, dst)
        videos.append({"idx": i, "clip_id": cid, "file": fname, "entry": entry})

    if not videos:
        raise HTTPException(400, "nenhum clip válido encontrado")

    output_format = payload.get("output_format") or DEFAULT_FORMAT
    overlay_name = payload.get("overlay") or ""
    overlay_str = None
    if overlay_name:
        ov_p = (OVERLAYS_DIR / Path(overlay_name).name).resolve()
        if ov_p.is_file():
            overlay_str = str(ov_p)

    out_w, out_h = format_dims(output_format)
    output_mp4 = str(output_path_for(safe_name, output_format))

    plan_videos = []
    for v in videos:
        e = v["entry"]
        dur = float(e.get("duration") or 0) or 3.0
        plan_videos.append({
            "path":      str(sdir / v["file"]),
            "source":    v["file"],
            "video_idx": v["idx"],
            "duration":  dur,
            "width":     out_w,
            "height":    out_h,
            "fps":       30,
            "rotation":  0,
            "profile":   e.get("sport_type", "running"),
            "day":       e.get("day"),
            "scenes":    [],
            "selected_scene_idx": -1,
            "clip": {
                "enabled":     True,
                "start":       0,
                "end":         dur,
                "duration":    dur,
                "orient_code": 0,
                "inverted":    False,
                "subject_x":   out_w // 2,
                "subject_y":   out_h // 2,
                "eff_w":       out_w,
                "eff_h":       out_h,
                "crop_w":      out_w,
                "crop_h":      out_h,
                "crop_x":      0,
                "crop_y":      0,
                "score":       float(e.get("score") or 0),
                "motion":      float(e.get("motion") or 0),
                "pose":        float(e.get("pose") or 0),
            },
        })

    plan = {
        "session_id":      safe_name,
        "input_dir":       str(sdir),
        "overlay":         overlay_str,
        "overlay_enabled": bool(overlay_str),
        "output":          output_mp4,
        "output_format":   output_format,
        "ordering":        "chronological",
        "profile":         DEFAULT_PROFILE,
        "config":          PipelineConfig().to_dict(),
        "videos":          plan_videos,
        "_from_library":   True,
    }
    plan["config"]["OUTPUT_W"] = out_w
    plan["config"]["OUTPUT_H"] = out_h

    save_plan(plan, plan_path_for(str(sdir)))
    return {"session_id": safe_name, "video_count": len(plan_videos)}


@app.get("/api/brand/{filename}")
def get_brand_asset(filename: str):
    safe = Path(filename).name
    p = (CAROUSEL_DIR / "public" / "brand" / safe).resolve()
    if not p.is_file():
        raise HTTPException(404, "asset não encontrado")
    return FileResponse(str(p))


# ─── Static frontend ─────────────────────────────────────────────────────

if WEB_DIST.is_dir():
    app.mount("/", StaticFiles(directory=str(WEB_DIST), html=True), name="web")
else:
    @app.get("/")
    def _root_placeholder():
        return JSONResponse({
            "status": "backend up",
            "note": f"Frontend não buildado. `cd {WEB_DIST.parent} && npm install && npm run build`.",
            "api_docs": "/docs",
        })


def main():
    import uvicorn
    host = os.environ.get("UI_HOST", "127.0.0.1")
    port = int(os.environ.get("UI_PORT", "8000"))
    uvicorn.run("ui.server:app", host=host, port=port, reload=False)


if __name__ == "__main__":
    main()
