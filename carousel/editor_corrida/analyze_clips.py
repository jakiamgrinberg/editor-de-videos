"""
CLI compat wrapper.

Histórico: este arquivo continha o pipeline inteiro. Foi dividido em:
  pipeline/config.py    — parâmetros
  pipeline/detect.py    — motion, pose, orientação, crop
  pipeline/analyze.py   — gera plan.json
  pipeline/render.py    — consome plan.json, gera mp4 final

Uso CLI (igual ao de antes):
    python analyze_clips.py <pasta_input> <overlay_png> <output_mp4>

O plan.json intermediário é persistido em <input>/_work/plan.json
para que a UI possa carregá-lo e permitir ajustes finos.
"""
import sys

from pipeline.analyze import build_plan, plan_path_for, save_plan
from pipeline.render import render_plan


def main():
    if len(sys.argv) < 4:
        print("Uso: python analyze_clips.py <pasta_input> <overlay_png> <output_mp4>")
        sys.exit(1)

    input_dir, overlay_png, output_mp4 = sys.argv[1], sys.argv[2], sys.argv[3]

    print(f"[1/2] Analisando {input_dir}...")
    plan = build_plan(input_dir, overlay_png, output_mp4)
    pp = plan_path_for(input_dir)
    save_plan(plan, pp)
    print(f"  plan.json -> {pp}")

    print("\n[2/2] Renderizando...")
    render_plan(plan)


if __name__ == "__main__":
    main()
