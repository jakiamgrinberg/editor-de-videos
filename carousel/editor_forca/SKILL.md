# Skill: Editor de Vídeos de Força

Editor automático de highlight reels para treinos de força.  
Recebe vídeos brutos de academia → entrega MP4 1080×1080 com overlay pronto para Instagram/Reels.

---

## Estrutura de pastas

```
editor_forca/
├── analyze_clips.py        # pipeline principal
├── SKILL.md                # este arquivo
├── input/
│   ├── S1_seg_forca_superiores/   # vídeos do dia (DJI_*.MP4)
│   ├── S3_ter_forca_pernas/
│   └── S6_qui_forca_pliometria/
├── overlays/
│   ├── S1_seg_forca_superiores.png
│   ├── S3_ter_forca_pernas.png
│   └── S6_qui_forca_pliometria.png
└── out/
    ├── S1_final.mp4
    └── S1_final_meta.json
```

---

## Como usar

```bash
python analyze_clips.py <pasta_input> <overlay_png> <output_mp4>
```

Exemplo — S1 Segunda Força Superiores:

```bash
python analyze_clips.py \
  input/S1_seg_forca_superiores \
  overlays/S1_seg_forca_superiores.png \
  out/S1_final.mp4
```

---

## O que o pipeline faz

### 1. Coleta vídeos em ordem cronológica
- Lê todos os `.MP4`/`.mov` da pasta input (ignora `_work/`)
- Ordena por nome de arquivo — DJI grava com timestamp no nome, então ordem alfabética = ordem cronológica

### 2. Segmentação por atividade (motion valleys)
- Calcula optical flow frame a frame com `cv2.calcOpticalFlowFarneback`
- Diferencia **motion de câmera** (uniforme no frame = setup/posicionando) de **motion de exercício** (localizado = sujeito se movendo)
- Identifica valleys de idle (`IDLE_MOTION_THR`) para separar blocos de exercício
- Ignora os primeiros e últimos 3s de cada vídeo (`VIDEO_EDGE_SKIP`) — sempre são ligar/desligar câmera

### 3. Análise de pose com MediaPipe
- Para cada segmento ativo, amostra frames a `SAMPLE_FPS` fps
- Usa `PoseLandmarker` (Tasks API v0.10+) para detectar visibilidade dos keypoints principais (nariz, ombros, quadris)
- Descarta segmentos com pose score < `MIN_POSE_SCORE`
- Detecta inversão: se nariz está abaixo dos quadris → aplica `vflip,hflip` no ffmpeg

### 4. Seleção — 1 clip por vídeo
- **Regra fixa**: 1 clip por arquivo de vídeo, sem exceção
- **Duração**: entre `CLIP_MIN` (2.5s) e `CLIP_MAX` (3.5s), derivada da cena real
- **Posição dentro da cena**: centralizada no meio, pulando 20% das bordas
- **Duração total** = n_vídeos × duração_média — derivada do conteúdo, não hardcoded

### 5. Extração com FFmpeg
- Crop centrado no sujeito detectado pelo MediaPipe (`ZOOM_FACTOR = 0.75` do menor lado)
- Se vídeo não é quadrado: `crop=side:side:cx:cy`
- Normaliza para `fps=30` para evitar problemas no concat (DJI 240fps vs 30fps)
- Escala final: `scale=1080:1080`

### 6. Concatenação
- Copia clips para `C:\Users\jakiam\_concat_tmp\` (evita problemas de encoding com acentos no path)
- Concat com `-c copy` (sem recodificação, rápido)

### 7. Overlay PNG
- Usa `movie` filter do ffmpeg — carrega PNG estático e replica por toda a duração do vídeo
- `format=rgba` preserva canal alpha corretamente (sem ficar rosa)
- Comando: `movie='path',scale=1080:1080,format=rgba[ov];[in][ov]overlay=0:0`

---

## Parâmetros configuráveis

| Parâmetro | Valor | Descrição |
|-----------|-------|-----------|
| `SAMPLE_FPS` | 4 | fps de análise (mais alto = mais preciso, mais lento) |
| `CLIP_MIN` | 2.5s | duração mínima do clip |
| `CLIP_MAX` | 3.5s | duração máxima do clip |
| `ZOOM_FACTOR` | 0.75 | zoom no sujeito (0.75 = crop de 75% do menor lado) |
| `OUTPUT_FPS` | 30 | fps de saída normalizado |
| `IDLE_MOTION_THR` | 0.8 | threshold de optical flow para considerar ativo |
| `IDLE_MIN_SEC` | 1.5 | segundos contínuos de idle para separar segmentos |
| `MIN_SEGMENT_DUR` | 3.0 | duração mínima de segmento ativo |
| `MIN_POSE_SCORE` | 0.30 | visibilidade mínima de keypoints |

---

## Dependências

```bash
pip install opencv-python mediapipe scenedetect auto-editor
# ffmpeg no PATH (ffmpeg.org)
```

Modelo MediaPipe em `C:\Users\jakiam\pose_landmarker.task`  
Download: https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task

---

## Regras editoriais

- **Ordem cronológica sempre** — arquivos em ordem alfabética → timestamp crescente dentro de cada arquivo
- **Nunca volta atrás** — A → B → C, nunca C → B
- **1 clip por vídeo** — cada arquivo representa um exercício ou ângulo diferente
- **Setup filtrado** — primeiros/últimos 3s ignorados + motion uniforme descartado
- **Duração derivada do conteúdo** — n_vídeos × CLIP_DURATION, não hardcoded

---

## Troubleshooting

| Problema | Causa | Solução |
|----------|-------|---------|
| Clip pega setup/ligando câmera | `IDLE_MOTION_THR` muito baixo ou `VIDEO_EDGE_SKIP` insuficiente | Aumentar `VIDEO_EDGE_SKIP` para 5s |
| Sujeito muito pequeno no quadro | `ZOOM_FACTOR` alto demais | Reduzir para 0.6 |
| Sujeito cortado | `ZOOM_FACTOR` baixo demais ou pose detection errática | Aumentar para 0.85 |
| Overlay só no 1º clip | Usar `-i png` com dois inputs (timestamps incompatíveis) | Usar `movie` filter (já implementado) |
| Overlay rosa | `format=auto` interpretando RGBA errado | Usar `format=rgba` no movie filter (já implementado) |
| Erro de encoding no ffmpeg concat | Path com acentos (Área de Trabalho) | Pipeline copia para `C:\Users\jakiam\_concat_tmp\` automaticamente |
| `pose_landmarker.task` não encontrado | Path com acento inacessível pela Tasks API | Manter modelo em `C:\Users\jakiam\pose_landmarker.task` |
