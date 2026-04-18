"""Config defaults for the unified pipeline (corrida + força profiles)."""
from __future__ import annotations

import os
from dataclasses import dataclass, asdict, field
from pathlib import Path


# Output format presets (w, h) — plan.output_format picks one of these keys.
FORMAT_PRESETS: dict[str, tuple[int, int]] = {
    "feed_1x1":     (1080, 1080),
    "feed_4x5":     (1080, 1350),
    "stories_9x16": (1080, 1920),
    "youtube_16x9": (1920, 1080),
}

DEFAULT_FORMAT = "feed_1x1"


def format_dims(fmt: str) -> tuple[int, int]:
    return FORMAT_PRESETS.get(fmt, FORMAT_PRESETS[DEFAULT_FORMAT])


def format_aspect(fmt: str) -> float:
    w, h = format_dims(fmt)
    return w / h


# ─── Detection profiles ──────────────────────────────────────────────────
# Two analysis personalities for the same pipeline:
#   "running"  = was editor_corrida — captures continuous motion, lighter pose
#   "strength" = was editor_forca   — exigent pose, filters camera shake

PROFILES: dict[str, dict] = {
    "running": {
        "SAMPLE_FPS":       2,
        "IDLE_MOTION_THR":  0.3,
        "IDLE_MIN_SEC":     2.0,
        "MIN_SEGMENT_DUR":  2.5,
        "MIN_POSE_SCORE":   0.15,
        "ZOOM_FACTOR":      0.90,
        "SCORE_W_MOTION":   0.6,
        "SCORE_W_POSE":     0.4,
        "DETECT_SHAKE":     False,
        "INVERSION_THR":    0.30,
    },
    "strength": {
        "SAMPLE_FPS":       4,
        "IDLE_MOTION_THR":  0.8,
        "IDLE_MIN_SEC":     1.5,
        "MIN_SEGMENT_DUR":  3.0,
        "MIN_POSE_SCORE":   0.30,
        "ZOOM_FACTOR":      0.75,
        "SCORE_W_MOTION":   0.4,
        "SCORE_W_POSE":     0.6,
        "DETECT_SHAKE":     True,
        "INVERSION_THR":    0.05,
    },
}

DEFAULT_PROFILE = "running"


@dataclass
class PipelineConfig:
    # Profile identifier (used by serializer; doesn't drive anything by itself)
    PROFILE: str = DEFAULT_PROFILE

    # Analyze phase — profile-driven defaults
    SAMPLE_FPS: int = 2
    CLIP_MIN: float = 2.5
    CLIP_MAX: float = 3.5
    VIDEO_EDGE_SKIP: float = 3.0
    IDLE_MOTION_THR: float = 0.3
    IDLE_MIN_SEC: float = 2.0
    MIN_SEGMENT_DUR: float = 2.5
    MIN_POSE_SCORE: float = 0.15
    ZOOM_FACTOR: float = 0.90
    POSE_DOWNSCALE: int = 256

    # Score weights (profile-dependent)
    SCORE_W_MOTION: float = 0.6
    SCORE_W_POSE: float = 0.4

    # Behaviour flags (profile-dependent)
    DETECT_SHAKE: bool = False
    INVERSION_THR: float = 0.30
    SKIP_POSE: bool = False  # template-level shortcut for fast analyze

    # Render phase (legacy; kept for backward compat with saved plans)
    OUTPUT_W: int = 1080
    OUTPUT_H: int = 1080
    OUTPUT_FPS: int = 30

    def to_dict(self) -> dict:
        return asdict(self)

    @classmethod
    def from_dict(cls, d: dict) -> "PipelineConfig":
        known = {f.name for f in cls.__dataclass_fields__.values()}
        return cls(**{k: v for k, v in d.items() if k in known})


def make_config(profile: str = DEFAULT_PROFILE,
                overrides: dict | None = None) -> PipelineConfig:
    """Build a PipelineConfig from a profile name + per-template overrides."""
    if profile not in PROFILES:
        profile = DEFAULT_PROFILE
    base = {"PROFILE": profile, **PROFILES[profile]}
    if overrides:
        # Only known fields are honoured
        known = {f.name for f in PipelineConfig.__dataclass_fields__.values()}
        for k, v in overrides.items():
            if k in known:
                base[k] = v
    return PipelineConfig(**base)


# Prefer lite model for speed (CPU-only user). Fallback to full if absent.
_LITE = r"C:\Users\jakiam\pose_landmarker_lite.task"
_FULL = r"C:\Users\jakiam\pose_landmarker.task"
POSE_MODEL_PATH = _LITE if Path(_LITE).is_file() else _FULL


ANALYZE_WORKERS = int(os.environ.get("ANALYZE_WORKERS", str(min(os.cpu_count() or 4, 6))))
