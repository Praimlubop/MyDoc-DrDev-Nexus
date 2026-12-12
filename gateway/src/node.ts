/** Запуск шлюза в Node: локальная разработка и развёртывание в инфраструктуре MyDoc (контейнер). */
import { serve } from '@hono/node-server';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createApp } from './app.ts';
import { Store, type Collection } from './core/store.ts';

const port = Number(process.env.PORT ?? 8787);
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

serve({ fetch: app.fetch, port, hostname: '0.0.0.0' }, (info) => {
  console.log(`MyDoc gateway: http://localhost:${info.port}/v1/health`);
});
