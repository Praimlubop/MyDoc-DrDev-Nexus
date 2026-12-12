/** Запуск шлюза в Node: локальная разработка и развёртывание в инфраструктуре MyDoc (контейнер). */
import { serve } from '@hono/node-server';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createApp } from './app.ts';
import { Store, type Collection } from './core/store.ts';

const port = Number(process.env.PORT ?? 8787);
// За туннелем слушаем только localhost: снаружи шлюз доступен лишь через cloudflared.
const hostname = process.env.HOST ?? '0.0.0.0';
const dataFile = resolve(process.env.DATA_FILE ?? 'data/store.json');

const store = new Store({
  load() {
    try {
      return JSON.parse(readFileSync(dataFile, 'utf8')) as Record<string, Collection>;
    } catch {
      return null;
    }
  },
  save(data) {
    mkdirSync(dirname(dataFile), { recursive: true });
    const tmp = `${dataFile}.tmp`;
    writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    renameSync(tmp, dataFile);
  },
});

const app = createApp(process.env, { store });

const server = serve({ fetch: app.fetch, port, hostname }, (info) => {
  console.log(`MyDoc gateway: http://localhost:${info.port}/v1/health`);
});

// Облачная платформа при деплое шлёт SIGTERM: дописываем протоколы, шаги и сессии на диск до выхода.
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    store.flushNow();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
