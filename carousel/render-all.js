/**
 * render-all.js
 * Renderiza todas as composições em sequência:
 *   1. Carousel   → out/carousel.mp4
 *   2. WeekRecap  → out/week-recap.mp4  (roda por último)
 *
 * Uso:
 *   node render-all.js
 *
 * Requer: npx remotion disponível no PATH (já instalado via devDependencies)
 */

const { execSync } = require("child_process");
const path = require("path");
const fs = require("fs");

const ENTRY = "src/index.ts";
const OUT_DIR = path.join(__dirname, "out");

if (!fs.existsSync(OUT_DIR)) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
}

const compositions = [
  {
    id: "Carousel",
    out: "out/carousel.mp4",
    label: "Carousel (9 sessões)",
  },
  // WeekRecap SEMPRE por último — depende de todos os dias terem sido revisados
  {
    id: "WeekRecap",
    out: "out/week-recap.mp4",
    label: "WeekRecap (resumo 15s)",
  },
];

for (const comp of compositions) {
  console.log(`\n▶ Renderizando: ${comp.label}`);
  console.log(`  Composição: ${comp.id} → ${comp.out}`);

  const cmd = `npx remotion render ${ENTRY} ${comp.id} ${comp.out} --codec=h264`;

  try {
    execSync(cmd, {
      cwd: __dirname,
      stdio: "inherit",
      shell: true,
    });
    console.log(`✓ ${comp.label} concluído → ${comp.out}`);
  } catch (err) {
    console.error(`✗ Falha em ${comp.label}`);
    process.exit(1);
  }
}

console.log("\n✅ Todas as composições renderizadas com sucesso.");
console.log(`   Arquivos em: ${OUT_DIR}`);
