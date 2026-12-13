#!/usr/bin/env node
/**
 * Собирает версию для Expo Go, которую эксперты открывают без нашего компьютера и без аккаунта Expo.
 *
 * Почему не EAS Update: с 12.05.2026 Expo Go загружает обновления EAS только владельцу проекта и участникам его
 * организации (https://expo.dev/changelog/expo-go-loading-changes-may-2026). Свой сервер обновлений Expo Go открывает,
 * если бандл — обычный JavaScript (без байткода Hermes). Поэтому: `expo export --no-bytecode` + манифест протокола
 * expo-updates (runtimeVersion exposdk:<SDK>) + статическое размещение (worker.js).
 *
 *   node distribution/expo-go/build.mjs <channel> <baseUrl> [gatewayUrl]
 *   channel: stable — конкурсная версия; next — новая версия (редизайн) по отдельной ссылке, stable не трогается.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const [channel, base, gateway = 'https://mydoc-care-gateway.praimlubop.workers.dev'] = process.argv.slice(2);
if (!/^(stable|next)$/.test(channel ?? '') || !/^https:\/\//.test(base ?? '')) {
  console.error('node build.mjs <stable|next> <https://host> [gatewayUrl]');
  process.exit(2);
}
const root = path.resolve(import.meta.dirname, '../..');
const app = path.join(root, 'app');
const out = path.join(import.meta.dirname, 'public', channel);
fs.rmSync(out, { recursive: true, force: true });
execFileSync('npx', ['expo', 'export', '--platform', 'ios', '--platform', 'android', '--no-bytecode', '--output-dir', out], {
  cwd: app,
  stdio: 'inherit',
  env: { ...process.env, CI: '1', EXPO_NO_TELEMETRY: '1', EXPO_PUBLIC_GATEWAY_URL: gateway },
});

const config = JSON.parse(execFileSync('npx', ['expo', 'config', '--json', '--type', 'public'], { cwd: app, env: { ...process.env, EXPO_NO_TELEMETRY: '1' } }).toString());
const sdk = config.sdkVersion;
if (!sdk) throw new Error('Нет sdkVersion в конфигурации Expo.');
if (config.runtimeVersion) throw new Error('В app.json задан runtimeVersion — Expo Go такую версию не загрузит.');
fs.copyFileSync(path.join(app, 'assets', 'icon.png'), path.join(out, 'icon.png'));

const meta = JSON.parse(fs.readFileSync(path.join(out, 'metadata.json'), 'utf8'));
const prefix = `${base.replace(/\/$/, '')}/${channel}`;
const createdAt = new Date().toISOString();
// Коммит сборки; «-dirty» — в app/ или contracts/ есть незакоммиченные изменения (такую версию пересобрать после коммита).
const commit = (() => {
  try {
    const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root }).toString().trim();
    const dirty = execFileSync('git', ['status', '--porcelain', '--', 'app', 'contracts'], { cwd: root }).toString().trim();
    return dirty ? `${head}-dirty` : head;
  } catch { return 'unknown'; }
})();
for (const platform of ['ios', 'android']) {
  const fm = meta.fileMetadata[platform];
  const bundle = fs.readFileSync(path.join(out, fm.bundle));
  const manifest = {
    id: crypto.randomUUID(),
    createdAt,
    runtimeVersion: `exposdk:${sdk}`,
    launchAsset: { key: crypto.createHash('md5').update(bundle).digest('hex'), contentType: 'application/javascript', url: `${prefix}/${fm.bundle}` },
    assets: fm.assets.map((a) => ({ key: path.basename(a.path), contentType: a.ext === 'png' ? 'image/png' : a.ext === 'ttf' ? 'font/ttf' : 'application/octet-stream', fileExtension: `.${a.ext}`, url: `${prefix}/${a.path}` })),
    metadata: { channel, commit },
    extra: { eas: {}, expoClient: { ...config, iconUrl: `${prefix}/icon.png` }, scopeKey: `@nexus/mydoc-care-${channel}` },
  };
  fs.writeFileSync(path.join(out, `manifest-${platform}.json`), JSON.stringify(manifest));
  console.log(`${channel}/${platform}: бандл ${(bundle.length / 1e6).toFixed(2)} МБ, файлов ${fm.assets.length}, ${manifest.runtimeVersion}, коммит ${commit}`);
}
console.log(`Ссылка для Expo Go: ${base.replace(/^https:/, 'exps:')}/${channel}`);
