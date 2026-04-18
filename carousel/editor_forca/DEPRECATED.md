# editor_forca DEPRECATED

Pipeline unificado em `carousel/editor_corrida/`. Use o perfil **`strength`** ao
analisar treinos de força.

## Migração

Antigo:
```bash
cd carousel/editor_forca && python analyze_clips.py <input_dir>
```

Novo (via UI):
```
http://127.0.0.1:8000/  →  Novo Projeto  →  Template "Sessão de Força"
```

Novo (via CLI):
```python
from pipeline.config import make_config
from pipeline.analyze import build_plan, save_plan, plan_path_for

cfg = make_config(profile="strength", overrides={"CLIP_MIN": 3, "CLIP_MAX": 6})
plan = build_plan(input_dir, overlay_png, output_mp4, cfg=cfg)
save_plan(plan, plan_path_for(input_dir))
```

## Diferenças do perfil `strength`

| Param              | running | strength |
|--------------------|---------|----------|
| `IDLE_MOTION_THR`  | 0.3     | **0.8**  |
| `ZOOM_FACTOR`      | 0.90    | **0.75** |
| `MIN_POSE_SCORE`   | 0.15    | **0.30** |
| `SCORE_W_POSE`     | 0.4     | **0.6**  |
| `DETECT_SHAKE`     | False   | **True** |
| `INVERSION_THR`    | 0.30    | **0.05** |

`DETECT_SHAKE=True` aplica penalidade de uniformidade no optical flow para
filtrar movimento global de câmera (a diferença que existia em
`editor_forca/analyze_clips.py` linhas 133-139).

Código original preservado aqui apenas como referência. Não rodar mais.
