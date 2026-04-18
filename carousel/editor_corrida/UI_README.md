# Editor Corrida — UI Local

## Estrutura

```
editor_corrida/
├── analyze_clips.py     # wrapper CLI (retrocompat)
├── pipeline/
│   ├── config.py        # parametros
│   ├── detect.py        # motion + pose + orientacao + crop
│   ├── analyze.py       # gera plan.json
│   └── render.py        # consome plan.json, gera mp4 final
├── ui/
│   ├── server.py        # FastAPI backend
│   └── web/             # Vite + React frontend
├── overlays/            # PNGs 1080x1080
└── out/                 # mp4 finais
```

## Primeira vez

```bash
# Python
pip install -r requirements-ui.txt

# Frontend
cd ui/web
npm install
npm run build
cd ../..
```

## Rodar

```bash
# A partir de carousel/editor_corrida/
python -m ui.server
```

Abre http://127.0.0.1:8000 no navegador.

## Fluxo

1. **Lista de sessões** — cada pasta em `carousel/input/` vira um card.
2. Clicar "Analisar" — roda pipeline em background, gera `plan.json` em
   `<input>/_work/plan.json`.
3. Clicar "Editar" — abre editor 3 colunas:
   - **Esq**: lista de clips (um por video). Click seleciona.
   - **Centro**: preview. Live CSS (instantaneo) ou "Gerar preview ffmpeg"
     pra ver exatamente o resultado final.
   - **Dir**: parametros + "Salvar plano" + "Renderizar".
4. Controles de clip: start/end, orientacao (0/90CW/180/90CCW), invertido,
   crop X/Y/size, toggle enabled. "Recalcular crop auto" refaz crop pelo
   subject detectado.
5. Click "Renderizar" — roda `pipeline/render.py` usando o plano salvo,
   gera `out/<Sn>_final.mp4`.

## Dev mode (hot reload)

```bash
# Terminal 1 — backend
python -m ui.server

# Terminal 2 — frontend com HMR
cd ui/web
npm run dev
```

Abre http://127.0.0.1:5173 (Vite proxy redireciona /api pro 8000).

## CLI antigo continua funcionando

```bash
python analyze_clips.py ../input/S7_sab_corrida_longao1 overlays/S7_sab_corrida_longao1.png out/S7_final.mp4
```

Faz analise + render de uma vez, sem UI.

## Onde fica o plano

`carousel/input/<session>/_work/plan.json` — editavel a mao se precisar.

## Previews ffmpeg

Cacheados em `carousel/input/<session>/_work/previews/NN_preview.mp4`.
Regerados quando o botao "Gerar preview ffmpeg" e clicado.
