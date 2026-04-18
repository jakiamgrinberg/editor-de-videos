const puppeteer = require('puppeteer');
const path = require('path');

const FILE = path.resolve(__dirname, 'public/overlays/carrossel-semana-v1.html');
const OUT  = path.resolve(__dirname, 'public/overlays');

const SLIDES = [
  'S0_resumo_semana',
  'S1_seg_forca_superiores',
  'S2_ter_corrida_regenerativo',
  'S3_ter_forca_pernas',
  'S4_qua_corrida_lad',
  'S5_qui_corrida_z2',
  'S6_qui_forca_pliometria',
  'S7_sab_corrida_longao1',
  'S8_dom_corrida_longao2',
];

(async () => {
  const browser = await puppeteer.launch({ headless: 'new' });
  const page    = await browser.newPage();

  await page.goto(`file:///${FILE}`, { waitUntil: 'networkidle0' });

  // Fundo transparente via CDP
  const client = await page.createCDPSession();
  await client.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });

  // Viewport exato do frame
  await page.setViewport({ width: 540, height: 540, deviceScaleFactor: 2 });

  // Remove apenas os backgrounds de cor sólida — mantém gradientes do overlay e chip
  await page.evaluate(() => {
    document.body.style.background = 'transparent';
    document.getElementById('carousel').style.background = 'transparent';
    const style = document.createElement('style');
    style.textContent = `
      .bg, .bg::after { display: none !important; }
      .chip { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }
    `;
    document.head.appendChild(style);
  });

  const frame = await page.$('#carousel');

  for (let i = 0; i < SLIDES.length; i++) {
    if (i === 0) { console.log(`– ${SLIDES[i]}.png (pulado)`); continue; }

    // Navega para o slide via função go() já definida no HTML
    await page.evaluate(n => go(n), i);
    await new Promise(r => setTimeout(r, 400)); // aguarda transição

    await frame.screenshot({
      path: `${OUT}/${SLIDES[i]}.png`,
      omitBackground: true,
    });

    console.log(`✓ ${SLIDES[i]}.png`);
  }

  await browser.close();
  console.log('Exportação concluída.');
})();
