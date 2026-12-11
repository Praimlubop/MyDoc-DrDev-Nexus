/** Запуск шлюза в Node: локальная разработка и развёртывание в инфраструктуре MyDoc (контейнер). */
import { serve } from '@hono/node-server';
import { createApp } from './app.ts';

const port = Number(process.env.PORT ?? 8787);
const app = createApp(process.env);

serve({ fetch: app.fetch, port, hostname: '0.0.0.0' }, (info) => {
  console.log(`MyDoc gateway: http://localhost:${info.port}/v1/health`);
});
