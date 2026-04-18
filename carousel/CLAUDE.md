# Projeto: Video Editor de Treinos

Sistema de edição de vídeo para conteúdo fitness. Três camadas: análise Python → editor React → composição Remotion.

## Estrutura

```
carousel/
├── editor_corrida/    # Pipeline unificado (corrida + força)
│   ├── pipeline/      # Análise Python (analyze.py, detect.py, render.py, config.py)
│   └── ui/            # FastAPI server + React SPA
│       ├── server.py
│       └── web/src/
├── editor_forca/      # DEPRECATED — não usar, pipeline migrado para editor_corrida
├── src/               # Composições Remotion (TypeScript)
│   ├── Root.tsx
│   └── compositions/
├── input/             # Sessions com vídeos DJI
├── out/               # MP4 finais
└── remotion.config.ts
```

## Como rodar o editor

É **um único editor** com dois perfis (`running` e `strength`). Rodar só de `editor_corrida`.

```bash
# Terminal 1 — backend
cd carousel/editor_corrida
python ui/server.py

# Terminal 2 — frontend
cd carousel/editor_corrida/ui/web
npm run dev
```

Acessa: http://localhost:5173

**Nunca rodar de `editor_forca/` — está deprecated.**

## Perfis de análise

O pipeline usa dois perfis definidos em `editor_corrida/pipeline/config.py`:

- **`running`** — corrida: motion leve, pose threshold baixo, captura movimento contínuo
- **`strength`** — força: pose estrita, filtra camera shake, detecta repetições

Na UI, ao criar/analisar uma sessão, selecionar o perfil correto. O backend recebe o perfil via parâmetro e roteia para a mesma lógica com configurações diferentes.

## Stack

- **Backend:** Python 3.12+, FastAPI, OpenCV, MediaPipe, PySceneDetect, FFmpeg
- **Frontend:** React 18, Zustand, dnd-kit, Vite
- **Vídeo:** Remotion 4.0 (TypeScript)

## Fluxo de uso

1. Colocar vídeos em `editor_corrida/input/<session>/`
2. Abrir o editor → criar sessão → escolher perfil (`running` ou `strength`)
3. Analisar sessão (detecta cenas, pose, motion — resultado cacheado)
4. Editar clips no timeline (crop, rotation, enable/disable)
5. Renderizar MP4 final → vai para `editor_corrida/out/`

## Assets

- `editor_corrida/input/` → todas as sessions (corrida e força)
- `editor_corrida/out/` → todos os outputs
- `editor_corrida/overlays/` → PNGs de overlay por sessão
- `editor_corrida/input/_clip_library/` → cache de análise (não re-analisa se já processado)

## Remotion (carrossel)

```bash
cd carousel
npx remotion preview    # preview hot-reload
npx remotion render     # render final
```

Dados lidos de `public/recap-data.json`. Composições: `Carousel` (9 slides, 1080×1080) e `WeekRecap`.

## Jobs assíncronos

Análise e render rodam em background. Poll via `/jobs/{job_id}` para status. Auto-save do plano a cada 1.5s de inatividade.
