// Полноэкранная картинка для жюри: два QR-кода (Android APK и iPhone Expo Go), без паролей и персональных данных.
// Адреса постоянные: /android/latest всегда ведёт на текущий APK, канал stable ведёт на принятую версию.
// Запуск: node distribution/jury/make-jury-qr.mjs  → distribution/jury/jury-qr.svg (+ PNG через qlmanage на macOS)
import { writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const { toQR } = await import(resolve(here, '../../app/node_modules/toqr/dist/toqr.mjs'));
const HOST = 'mydoc-care-app.praimlubop.workers.dev';
const ANDROID = `https://${HOST}/android/latest`;
const IOS = `exps://${HOST}/stable`;

function qr(text, x, y, size) {
  const m = toQR(text); const n = Math.sqrt(m.length); const cell = size / n;
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (m[r * n + c]) d += `M${(x + c * cell).toFixed(2)} ${(y + r * cell).toFixed(2)}h${cell.toFixed(2)}v${cell.toFixed(2)}h-${cell.toFixed(2)}z`;
  return `<path fill="#2C2027" d="${d}"/>`;
}
const F = `font-family="-apple-system, 'SF Pro Display', 'Helvetica Neue', Arial, sans-serif"`;
const SERIF = `font-family="'New York', Georgia, 'Times New Roman', serif"`;
function card(x, title, sub, steps, url) {
  const w = 640, h = 760, y = 250, q = 420;
  return `
  <g>
    <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="44" fill="#FFFFFF"/>
    <text x="${x + 56}" y="${y + 92}" ${F} font-size="52" font-weight="700" fill="#2C2027">${title}</text>
    <text x="${x + 56}" y="${y + 140}" ${F} font-size="28" fill="#8A5A6A">${sub}</text>
    <rect x="${x + (w - q - 40) / 2}" y="${y + 176}" width="${q + 40}" height="${q + 40}" rx="24" fill="#FBF6F7" stroke="#EADCE1" stroke-width="2"/>
    ${qr(url, x + (w - q) / 2, y + 196, q)}
    ${steps.map((s, i) => `<text x="${x + 56}" y="${y + 680 + i * 40}" ${F} font-size="27" fill="#4A3A42">${s}</text>`).join('')}
  </g>`;
}
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#5B2438"/><stop offset="1" stop-color="#3A1624"/></linearGradient>
  </defs>
  <rect width="1920" height="1080" fill="url(#bg)"/>
  <circle cx="1780" cy="80" r="260" fill="none" stroke="#FFFFFF" stroke-opacity="0.07" stroke-width="2"/>
  <circle cx="1780" cy="80" r="380" fill="none" stroke="#FFFFFF" stroke-opacity="0.05" stroke-width="2"/>
  <circle cx="140" cy="1040" r="300" fill="none" stroke="#FFFFFF" stroke-opacity="0.05" stroke-width="2"/>
  <rect x="120" y="92" width="72" height="72" rx="20" fill="#F7C9D6"/>
  <path d="M156 110v36M138 128h36" stroke="#5B2438" stroke-width="8" stroke-linecap="round"/>
  <text x="216" y="146" ${SERIF} font-size="64" fill="#FFFFFF">MyDoc Care</text>
  <text x="590" y="146" ${F} font-size="34" fill="#F7C9D6" font-weight="600">× Nexus</text>
  <text x="122" y="210" ${F} font-size="30" fill="#F3E3E9">Ни одного потерянного визита. Наведите камеру телефона на код своей платформы.</text>
  ${card(120, 'Android', 'приложение APK · Expo Go не нужен', ['1. Камера → открыть ссылку', '2. Скачать и установить APK'], ANDROID)}
  ${card(800, 'iPhone', 'через Expo Go (SDK 58)', ['1. Установите Expo Go из App Store', '2. Камера → открыть в Expo Go'], IOS)}
  <g>
    <text x="1500" y="320" ${F} font-size="30" font-weight="700" fill="#FFFFFF">Вход без пароля</text>
    <text x="1500" y="366" ${F} font-size="25" fill="#F3E3E9">На экране входа есть блок</text>
    <text x="1500" y="400" ${F} font-size="25" fill="#F3E3E9">«Проверка для жюри»:</text>
    <text x="1500" y="440" ${F} font-size="25" fill="#FFFFFF">• Войти как пациент</text>
    <text x="1500" y="476" ${F} font-size="25" fill="#FFFFFF">• Войти как врач</text>
    <text x="1500" y="536" ${F} font-size="25" fill="#F3E3E9">Тестовые карты стенда</text>
    <text x="1500" y="570" ${F} font-size="25" fill="#F3E3E9">MyDoc, данные синтетические.</text>
    <text x="1500" y="660" ${F} font-size="30" font-weight="700" fill="#FFFFFF">Что попробовать</text>
    <text x="1500" y="706" ${F} font-size="25" fill="#F3E3E9">Врач → Nexus → «Начать</text>
    <text x="1500" y="740" ${F} font-size="25" fill="#F3E3E9">демонстрационный приём»</text>
    <text x="1500" y="790" ${F} font-size="25" fill="#F3E3E9">Пациент → Маршрут →</text>
    <text x="1500" y="824" ${F} font-size="25" fill="#F3E3E9">«Подобрать время»</text>
  </g>
  <text x="120" y="1052" ${F} font-size="22" fill="#D9BFC9">Резерв: ${HOST}/install</text>
</svg>`;
writeFileSync(resolve(here, 'jury-qr.svg'), svg);
console.log('ok', resolve(here, 'jury-qr.svg'));
