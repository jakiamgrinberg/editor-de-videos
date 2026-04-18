"""
Debug detect_orientation para videos específicos.
Mostra valores dos landmarks para entender falsos positivos.
"""
import sys, os
sys.path.insert(0, os.path.dirname(__file__))

import cv2
import numpy as np
import mediapipe as mp
from mediapipe.tasks import python as mp_tasks
from mediapipe.tasks.python import vision as mp_vision

MODEL_PATH = r"C:\Users\jakiam\_pose_landmarker.task"

def get_pose_detector():
    opts = mp_vision.PoseLandmarkerOptions(
        base_options=mp_tasks.BaseOptions(model_asset_path=MODEL_PATH),
        running_mode=mp_vision.RunningMode.IMAGE,
        num_poses=1,
        min_pose_detection_confidence=0.3,
        min_tracking_confidence=0.3,
    )
    return mp_vision.PoseLandmarker.create_from_options(opts)

def analyze_video(video_path, pose_detector, n_frames=6, skip=3.0):
    cap = cv2.VideoCapture(video_path)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30
    total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    duration = total_frames / fps

    # Sample frames starting at skip seconds
    start_frame = int(skip * fps)
    sample_frames = []
    for i in range(n_frames):
        t = skip + i * 0.5
        cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000)
        ok, frame = cap.read()
        if ok:
            sample_frames.append(frame)
    cap.release()

    print(f"\n{'='*60}")
    print(f"Video: {os.path.basename(video_path)}")
    print(f"Duration: {duration:.1f}s | Frames sampled: {len(sample_frames)}")

    cw_votes = ccw_votes = inv_votes = total = 0

    for i, frame in enumerate(sample_frames):
        t = skip + i * 0.5
        mp_img = mp.Image(image_format=mp.ImageFormat.SRGB,
                          data=cv2.cvtColor(frame, cv2.COLOR_BGR2RGB))
        result = pose_detector.detect(mp_img)
        if not result.pose_landmarks:
            print(f"  t={t:.1f}s: NO POSE")
            continue
        lms = result.pose_landmarks[0]
        if len(lms) <= 24:
            print(f"  t={t:.1f}s: TOO FEW LANDMARKS")
            continue

        total += 1
        l_sh, r_sh, nose = lms[11], lms[12], lms[0]
        l_hip, r_hip = lms[23], lms[24]

        dx = abs(l_sh.x - r_sh.x)
        dy = abs(l_sh.y - r_sh.y)
        ratio = dy / dx if dx > 0.001 else 999
        shoulders_vertical = (dy > dx * 2.0) and (dy > 0.08)

        sh_x_min = min(l_sh.x, r_sh.x)
        sh_x_max = max(l_sh.x, r_sh.x)
        sh_x_range = sh_x_max - sh_x_min
        margin = sh_x_range * 0.3

        nose_lateral = (nose.x < sh_x_min - margin) or (nose.x > sh_x_max + margin)
        nose_above_midsh = nose.y < (l_sh.y + r_sh.y) / 2
        strong = shoulders_vertical and nose_lateral and nose_above_midsh

        hip_y = (l_hip.y + r_hip.y) / 2
        inverted = nose.y > hip_y + 0.30

        vote = ""
        if strong:
            if l_sh.y > r_sh.y: cw_votes += 1; vote = "CW"
            else: ccw_votes += 1; vote = "CCW"
        if inverted:
            inv_votes += 1; vote += "+INV"

        print(f"  t={t:.1f}s: nose=({nose.x:.3f},{nose.y:.3f})"
              f" l_sh=({l_sh.x:.3f},{l_sh.y:.3f}) r_sh=({r_sh.x:.3f},{r_sh.y:.3f})"
              f" dx={dx:.3f} dy={dy:.3f} ratio={ratio:.2f}"
              f" vert={shoulders_vertical} lat={nose_lateral} above={nose_above_midsh}"
              f" strong={strong} inv={inverted}"
              f" => {vote or 'NONE'}")

    rot_threshold = total * 0.65
    result_orient = 0
    if total >= 3 and cw_votes >= rot_threshold: result_orient = 1
    elif total >= 3 and ccw_votes >= rot_threshold: result_orient = 3

    print(f"  SUMMARY: total={total} cw={cw_votes} ccw={ccw_votes} inv={inv_votes} thr={rot_threshold:.1f}")
    print(f"  => orient_code={result_orient} ({'ROTACAO:90CW' if result_orient==1 else 'ROTACAO:90CCW' if result_orient==3 else 'OK'})")

if __name__ == "__main__":
    videos = sys.argv[1:] if len(sys.argv) > 1 else []
    if not videos:
        # default: S7 false positives
        base = os.path.dirname(__file__)
        s7 = os.path.join(base, "..", "input", "S7_sab_corrida_longao1")
        # fallback: check two possible locations
        if not os.path.isdir(s7):
            s7 = os.path.join(base, "input", "S7_sab_corrida_longao1")
        videos = [
            os.path.join(s7, "DJI_20260411051737_0325_D.MP4"),
            os.path.join(s7, "DJI_20260411071025_0362_D.MP4"),
        ]

    detector = get_pose_detector()
    for v in videos:
        analyze_video(v, detector)
    detector.close()
