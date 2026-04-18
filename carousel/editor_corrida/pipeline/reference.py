"""Reference video analysis — download URL, extract audio, detect beats,
optional transcription. Feeds `apply_reference` which adjusts plan clip
timings to match the reference's cut rhythm.

Optional dependencies (graceful degrade if missing):
    yt-dlp     — download from Insta/TikTok/YouTube
    librosa    — beat detection
    faster-whisper — transcription
"""
from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Optional


def check_deps() -> dict:
    """Return which optional features are available."""
    out = {}
    try:
        import yt_dlp  # noqa
        out["yt_dlp"] = True
    except ImportError:
        out["yt_dlp"] = False
    try:
        import librosa  # noqa
        out["librosa"] = True
    except ImportError:
        out["librosa"] = False
    try:
        import faster_whisper  # noqa
        out["whisper"] = True
    except ImportError:
        out["whisper"] = False
    return out


def download_reference(url: str, dest_dir: Path) -> dict:
    """Download a video via yt-dlp. Returns {video, audio, metadata}."""
    try:
        import yt_dlp
    except ImportError:
        raise RuntimeError("yt-dlp não instalado. Rode: pip install yt-dlp")

    dest_dir = Path(dest_dir)
    dest_dir.mkdir(parents=True, exist_ok=True)

    out_tpl = str(dest_dir / "reference.%(ext)s")
    opts = {
        "outtmpl": out_tpl,
        "format": "best[ext=mp4]/best",
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=True)

    video_path = None
    for p in dest_dir.iterdir():
        if p.stem == "reference" and p.suffix.lower() in (".mp4", ".webm", ".mov", ".mkv"):
            video_path = p
            break
    if not video_path:
        raise RuntimeError("Download completou mas arquivo de vídeo não encontrado")

    # Extract audio track
    audio_path = dest_dir / "reference_audio.m4a"
    subprocess.run(
        ["ffmpeg", "-y", "-i", str(video_path),
         "-vn", "-acodec", "aac", "-b:a", "192k", str(audio_path)],
        capture_output=True, check=True, encoding="utf-8", errors="replace"
    )

    meta = {
        "url": url,
        "title": info.get("title", ""),
        "duration": info.get("duration", 0),
        "uploader": info.get("uploader", ""),
        "video_path": str(video_path),
        "audio_path": str(audio_path),
        "width": info.get("width", 0),
        "height": info.get("height", 0),
        "fps": info.get("fps", 30),
    }
    with (dest_dir / "reference_meta.json").open("w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2, ensure_ascii=False)
    return meta


def detect_beats(audio_path: Path) -> dict:
    """Detect beats using librosa. Returns {bpm, beats (seconds), onsets}."""
    try:
        import librosa
    except ImportError:
        raise RuntimeError("librosa não instalado. Rode: pip install librosa")

    y, sr = librosa.load(str(audio_path), sr=22050, mono=True)
    tempo, beat_frames = librosa.beat.beat_track(y=y, sr=sr)
    beat_times = librosa.frames_to_time(beat_frames, sr=sr)
    # Onset detection (more granular than beats — good for cuts)
    onset_env = librosa.onset.onset_strength(y=y, sr=sr)
    onset_frames = librosa.onset.onset_detect(onset_envelope=onset_env, sr=sr, units="frames")
    onset_times = librosa.frames_to_time(onset_frames, sr=sr)

    return {
        "bpm": float(tempo),
        "beats": [float(t) for t in beat_times.tolist()],
        "onsets": [float(t) for t in onset_times.tolist()],
        "duration": float(len(y) / sr),
    }


def transcribe(audio_path: Path, model_size: str = "tiny") -> list[dict]:
    """Transcribe audio to segmented text with timestamps using faster-whisper.
    Returns list of {start, end, text}."""
    try:
        from faster_whisper import WhisperModel
    except ImportError:
        raise RuntimeError("faster-whisper não instalado. Rode: pip install faster-whisper")

    model = WhisperModel(model_size, device="cpu", compute_type="int8")
    segments, info = model.transcribe(str(audio_path), vad_filter=True)
    return [
        {"start": float(s.start), "end": float(s.end), "text": s.text.strip()}
        for s in segments
    ]


def apply_rhythm_to_plan(plan: dict, beats: list[float], target_beats: int = 1) -> dict:
    """Adjust clip.start/end of each enabled video in the plan so the total
    sequence hits beat boundaries.

    target_beats = how many beats each clip should span (1 = each clip = 1 beat,
    2 = each clip = 2 beats, etc.). Typical values 1-4.
    """
    if not beats:
        return plan

    # Compute intervals between beats (music-aware clip durations)
    intervals = []
    for i in range(len(beats) - 1):
        intervals.append(beats[i + 1] - beats[i])
    if not intervals:
        return plan

    # Target clip duration = N beats * avg interval
    avg = sum(intervals) / len(intervals)
    target_dur = avg * target_beats

    for v in plan.get("videos", []):
        c = v.get("clip")
        if not c or not c.get("enabled"):
            continue
        # Re-center the clip to `target_dur` keeping midpoint
        mid = (c["start"] + c["end"]) / 2
        half = target_dur / 2
        new_start = max(0, mid - half)
        new_end   = min(v.get("duration", new_start + target_dur), new_start + target_dur)
        # If clamp pushed end back, re-shift start
        if new_end - new_start < target_dur:
            new_start = max(0, new_end - target_dur)
        c["start"] = round(new_start, 2)
        c["end"]   = round(new_end, 2)
        c["duration"] = round(c["end"] - c["start"], 2)

    return plan
