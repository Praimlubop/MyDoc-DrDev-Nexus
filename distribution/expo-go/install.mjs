#!/usr/bin/env node
/**
 * Страница установки для жюри: https://<host>/install — два QR-кода (Android APK и iOS Expo Go), версии и инструкции.
 * APK раздаётся с того же Worker: репозиторий приватный, ссылка на GitHub Releases без входа не открывается.
 *
 *   node distribution/expo-go/install.mjs --apk <путь к APK> --apk-commit <sha> --ios stable [--host https://...]
 *   node distribution/expo-go/install.mjs --ios stable            # без нового APK: оставить текущий из public/android
 *
 * Потом: cd distribution/expo-go && ../../gateway/node_modules/.bin/wrangler deploy
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pub = resolve(here, 'public');
const { toQR } = await import(resolve(here, '../../app/node_modules/toqr/dist/toqr.mjs'));

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const host = arg('host', 'https://mydoc-care-app.praimlubop.workers.dev').replace(/\/$/, '');
const iosChannel = arg('ios', 'stable');
const apkSrc = arg('apk');
const apkCommit = arg('apk-commit');
const repo = 'https://github.com/Praimlubop/MyDoc-DrDev-Nexus';
const MAX_ASSET = 25 * 1024 * 1024;
/** Файл статики Workers — до 25 МиБ. Больший APK кладём частями, Worker отдаёт их одним потоком.
 *  --part-mb N — размер части (по умолчанию 24). При медленной отдаче берите 1: wrangler не загружает повторно
 *  уже принятые файлы, поэтому мелкие части копятся от попытки к попытке, а одна крупная каждый раз начинается заново. */
const partMb = Number(arg("part-mb", "24"));
if (!(partMb >= 1 && partMb <= 24)) throw new Error("--part-mb: от 1 до 24");
const PART = Math.floor(partMb * 1024 * 1024);

// APK: кладём в public/android, старые файлы убираем (откат — релизы GitHub и прошлая версия Worker).
const apkDir = resolve(pub, 'android');
mkdirSync(apkDir, { recursive: true });
if (apkSrc) {
  if (!apkCommit || !/^[0-9a-f]{7,40}$/.test(apkCommit)) throw new Error('Нужен --apk-commit <sha>.');
  const size = statSync(apkSrc).size;
  for (const f of readdirSync(apkDir)) rmSync(resolve(apkDir, f));
  const name = `MyDoc-Care-Android-${apkCommit.slice(0, 7)}-arm64.apk`;
  const bytes = readFileSync(apkSrc);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  let parts;
  if (size > MAX_ASSET || partMb < 24) {
    parts = [];
    for (let i = 0, n = 0; i < size; i += PART, n++) {
      const part = `${name}.part${n}`;
      writeFileSync(resolve(apkDir, part), bytes.subarray(i, Math.min(size, i + PART)));
      parts.push(part);
    }
  } else copyFileSync(apkSrc, resolve(apkDir, name));
  writeFileSync(resolve(apkDir, 'latest.json'), JSON.stringify({ file: name, commit: apkCommit, sha256, size, ...(parts ? { parts } : {}), builtAt: new Date().toISOString() }, null, 2));
}
const apkMetaFile = resolve(apkDir, 'latest.json');
const apk = existsSync(apkMetaFile) ? JSON.parse(readFileSync(apkMetaFile, 'utf8')) : null;

// Версия iOS — из манифеста канала.
const manifestFile = resolve(pub, iosChannel, 'manifest-ios.json');
if (!existsSync(manifestFile)) throw new Error(`Нет канала ${iosChannel}: сначала build.mjs.`);
const iosManifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
const iosCommit = iosManifest?.extra?.expoClient?.extra?.commit ?? iosManifest?.metadata?.commit ?? JSON.stringify(iosManifest).match(/"commit":"([0-9a-f]{7,40})"/)?.[1] ?? '—';
const sdk = String(iosManifest?.runtimeVersion ?? '58.0.0').replace(/^exposdk:/, '');

const androidUrl = apk ? `${host}/android/${apk.file}` : null;
const iosUrl = `exps://${host.replace(/^https?:\/\//, '')}/${iosChannel}`;
const pageUrl = `${host}/install`;

function qrSvg(text, label) {
  const modules = toQR(text);
  const n = Math.sqrt(modules.length);
  const cell = 8;
  const quiet = 4;
  const size = (n + quiet * 2) * cell;
  let path = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (modules[y * n + x]) path += `M${(x + quiet) * cell} ${(y + quiet) * cell}h${cell}v${cell}h-${cell}z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="${label}"><rect width="100%" height="100%" fill="#fff"/><path fill="#2C2027" d="${path}"/></svg>`;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const mb = (b) => (b / 1024 / 1024).toFixed(1).replace('.', ',');

const qrDir = resolve(pub, 'qr');
mkdirSync(qrDir, { recursive: true });
const qrIos = qrSvg(iosUrl, 'QR-код: iPhone, Expo Go');
writeFileSync(resolve(qrDir, 'ios.svg'), qrIos);
writeFileSync(resolve(qrDir, 'install.svg'), qrSvg(pageUrl, 'QR-код: страница установки'));
const qrAndroid = androidUrl ? qrSvg(androidUrl, 'QR-код: Android APK') : '';
if (androidUrl) writeFileSync(resolve(qrDir, 'android.svg'), qrAndroid);

const html = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MyDoc Care × Nexus — установка</title>
<meta name="robots" content="noindex">
<style>
  :root { --bg:#FAF5F3; --card:#fff; --text:#2C2027; --muted:#635359; --line:#E1D2D4; --accent:#883953; --tint:#F0DCE2; --ok:#106B50; }
  * { box-sizing: border-box; }
  body { margin:0; font: 16px/1.5 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif; background:var(--bg); color:var(--text); }
  main { max-width: 980px; margin: 0 auto; padding: 40px 20px 56px; }
  .eyebrow { color: var(--accent); font-weight: 600; letter-spacing: .02em; }
  h1 { font-size: clamp(28px, 5vw, 40px); line-height: 1.1; letter-spacing: -.02em; margin: 6px 0 10px; }
  .lead { color: var(--muted); max-width: 640px; margin: 0 0 28px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 20px; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 20px; padding: 24px; display: flex; flex-direction: column; gap: 14px; }
  .card h2 { font-size: 22px; margin: 0; letter-spacing: -.01em; }
  .qr { width: 100%; max-width: 260px; aspect-ratio: 1; align-self: center; border-radius: 12px; overflow: hidden; border: 1px solid var(--line); }
  .qr svg { width: 100%; height: 100%; display: block; }
  ol { margin: 0; padding-left: 20px; color: var(--text); }
  li + li { margin-top: 6px; }
  .btn { display: block; text-align: center; background: var(--accent); color: #fff; text-decoration: none; font-weight: 600; padding: 14px 16px; border-radius: 14px; }
  .btn.secondary { background: var(--tint); color: var(--accent); }
  .meta { font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--muted); word-break: break-all; }
  .note { background: var(--card); border: 1px solid var(--line); border-radius: 20px; padding: 20px 24px; margin-top: 20px; color: var(--muted); }
  .note b { color: var(--text); }
  .phone-only { display: none; }
  @media (max-width: 700px) { .qr { display: none; } .phone-only { display: block; } }
</style>
</head>
<body>
<main>
  <div class="eyebrow">MedTech Hackathon 2026 · кейс MyDoc</div>
  <h1>MyDoc Care × Nexus</h1>
  <p class="lead">Приложение пациента и врача клиники на API MyDoc. Наведите камеру телефона на QR-код своей платформы. С телефона нажмите кнопку под нужной платформой.</p>

  <div class="grid">
    <section class="card" aria-labelledby="android">
      <h2 id="android">Android</h2>
      ${apk ? `<div class="qr">${qrAndroid}</div>
      <a class="btn" href="${esc(androidUrl)}" download>Скачать APK · ${mb(apk.size)} МБ</a>
      <ol>
        <li>Скачайте файл и откройте его из уведомления или папки «Загрузки».</li>
        <li>Разрешите установку из этого источника, если телефон спросит.</li>
        <li>Если стоит прошлая версия MyDoc Care и установка не идёт — удалите её и повторите.</li>
      </ol>
      <div class="meta">Android 7.0+, ARM64 · коммит ${esc(apk.commit.slice(0, 7))}<br>SHA-256: ${esc(apk.sha256)}</div>` : `<p>APK готовится. Обновите страницу позже.</p>`}
    </section>

    <section class="card" aria-labelledby="ios">
      <h2 id="ios">iPhone</h2>
      <div class="qr">${qrIos}</div>
      <a class="btn secondary phone-only" href="https://apps.apple.com/app/expo-go/id982107779">1. Установить Expo Go</a>
      <a class="btn phone-only" href="${esc(iosUrl)}">2. Открыть MyDoc Care в Expo Go</a>
      <ol>
        <li>Установите Expo Go из App Store.</li>
        <li>Наведите камеру iPhone на QR-код и откройте ссылку в Expo Go.</li>
        <li>Первый запуск загружает приложение около 10 секунд.</li>
      </ol>
      <div class="meta">Expo SDK ${esc(sdk)} · канал ${esc(iosChannel)} · коммит ${esc(String(iosCommit).slice(0, 7))}<br>${esc(iosUrl)}</div>
    </section>
  </div>

  <div class="note">
    <b>Вход.</b> Используйте учётные записи пациента и врача, которые заказчик выдал в чате финалистов. Пациент и врач — существующие карточки тестового стенда MyDoc, клиника MD. Данные приходят из MyDoc через API.<br><br>
    <b>Что где.</b> Метка «Данные MyDoc» — получено через API MyDoc. «Создано в приложении» — функция приложения, в MyDoc не передаётся. «Имитация» — внешняя система, например оплата. «Синтетический сценарий» — подготовленный пример работы Nexus.<br><br>
    Исходный код: <a href="${repo}">${repo.replace('https://', '')}</a> (доступ по приглашению). Страница обновлена ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC.
  </div>
</main>
</body>
</html>
`;
mkdirSync(resolve(pub, 'install'), { recursive: true });
writeFileSync(resolve(pub, 'install', 'index.html'), html);
console.log(`Страница: ${pageUrl}`);
console.log(`iOS: ${iosUrl} (коммит ${iosCommit})`);
console.log(`Android: ${androidUrl ?? 'APK ещё нет'}`);
