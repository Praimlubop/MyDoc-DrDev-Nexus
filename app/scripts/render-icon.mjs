// Рисует иконку приложения (вариант H4: мягкий крест с тоновой тенью и внутренним контуром) в PNG.
// Форма задана дугами, поэтому считаем попадание точки аналитически и сглаживаем суперсэмплингом 4×4.
// Запуск: node app/scripts/render-icon.mjs
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const { PNG } = require('pngjs');
const assets = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets');

const COLORS = {
  bg: [0xf6, 0xe9, 0xec],
  shadow: [0xe2, 0xb9, 0xc5],
  cross: [0x88, 0x39, 0x53],
  contour: [0xc9, 0x8a, 0x9e],
};

/** Крест в координатах 1024: плечи шириной 300, скругления концов r150, внутренние углы r130. d — смещение границы наружу. */
function inside(x, y, d = 0) {
  const a = 150 + d;
  const dx = Math.abs(x - 512);
  const dy = Math.abs(y - 512);
  if (dx <= a && dy <= 280) return true; // вертикальное плечо
  if (dy <= a && dx <= 280) return true; // горизонтальное плечо
  const cap = (cx, cy) => (x - cx) ** 2 + (y - cy) ** 2 <= (150 + d) ** 2;
  if (cap(512, 232) || cap(512, 792) || cap(232, 512) || cap(792, 512)) return true;
  // Внутренние углы: квадрант между плечами минус круг скругления.
  if (dx <= 280 && dy <= 280) {
    const r = 130 - d;
    if (r <= 0) return true;
    return (dx - 280) ** 2 + (dy - 280) ** 2 >= r * r;
  }
  return false;
}

/** Слои иконки для точки (x, y) холста size; scale — доля холста под крест. */
function layers(px, py, size, scale, withBg) {
  const k = 1024 / size;
  // Тень утяжеляет правый нижний угол: сдвигаем композицию на половину смещения тени, чтобы она стояла по центру.
  const x = (px * k - 512) / scale + 512 + 20;
  const y = (py * k - 512) / scale + 512 + 20;
  const out = [];
  if (withBg) out.push(COLORS.bg);
  if (inside(x - 40, y - 40)) out.push(COLORS.shadow);
  if (inside(x, y)) {
    out.push(COLORS.cross);
    // Внутренний контур: тот же крест в масштабе 0.62, линия 26 в его координатах.
    const u = (x - 512) / 0.62 + 512;
    const v = (y - 512) / 0.62 + 512;
    if (inside(u, v, 13) && !inside(u, v, -13)) out.push(COLORS.contour);
  }
  return out;
}

function render(file, size, { scale = 0.76, bg = true, mono = false } = {}) {
  const png = new PNG({ width: size, height: size });
  const S = 4;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const x = px + (sx + 0.5) / S;
          const y = py + (sy + 0.5) / S;
          if (mono) {
            // Монохромная иконка Android: только силуэт креста, цвет задаёт система.
            const k = 1024 / size;
            if (inside((x * k - 512) / scale + 512, (y * k - 512) / scale + 512)) { r += 255; g += 255; b += 255; a += 1; }
            continue;
          }
          const l = layers(x, y, size, scale, bg);
          if (!l.length) continue;
          const c = l[l.length - 1];
          r += c[0]; g += c[1]; b += c[2]; a += 1;
        }
      }
      const i = (py * size + px) * 4;
      const n = S * S;
      png.data[i] = a ? Math.round(r / a) : 0;
      png.data[i + 1] = a ? Math.round(g / a) : 0;
      png.data[i + 2] = a ? Math.round(b / a) : 0;
      png.data[i + 3] = Math.round((a / n) * 255);
    }
  }
  writeFileSync(join(assets, file), PNG.sync.write(png));
  console.log(file, size);
}

render('icon.png', 1024);
// Android adaptive: передний план прозрачный, крест в безопасной зоне (66% холста).
render('android-icon-foreground.png', 512, { scale: 0.6, bg: false });
render('android-icon-monochrome.png', 432, { scale: 0.6, bg: false, mono: true });
render('favicon.png', 48);
// Фон adaptive-иконки — сплошной тон.
{
  const png = new PNG({ width: 512, height: 512 });
  for (let i = 0; i < png.data.length; i += 4) png.data.set([...COLORS.bg, 255], i);
  writeFileSync(join(assets, 'android-icon-background.png'), PNG.sync.write(png));
  console.log('android-icon-background.png', 512);
}
