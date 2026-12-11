/** Сборка шлюза. Один и тот же код запускается в Node (локально, в инфраструктуре MyDoc) и в edge-рантайме. */
import { Hono } from 'hono';
import { CONTRACT_VERSION } from '../../contracts/api.ts';
import { GatewayError, envelope, errorBody, fromMyDoc } from './core/http.ts';
import { TenantRegistry, type Env } from './core/tenants.ts';
import { MyDocError } from './mydoc/client.ts';
import { publicRoutes } from './routes/public.ts';

export function createApp(env: Env, registry = new TenantRegistry(env)) {
  const app = new Hono();

  app.use('*', async (c, next) => {
    c.header('X-Contract-Version', String(CONTRACT_VERSION));
    c.header('Cache-Control', 'no-store');
    await next();
  });

  app.get('/v1/health', (c) =>
    c.json(
      envelope(
        {
          ok: true,
          contractVersion: CONTRACT_VERSION,
          tenants: registry.all().map((t) => ({ id: t.config.id, stats: t.client.stats })),
        },
        { source: 'live' },
      ),
    ),
  );

  app.route('/v1', publicRoutes(registry));

  app.notFound((c) => c.json(errorBody(new GatewayError('NOT_FOUND', 404, 'Маршрут не найден.'), crypto.randomUUID()), 404));

  app.onError((err, c) => {
    const correlationId = crypto.randomUUID();
    const ge =
      err instanceof GatewayError
        ? err
        : err instanceof MyDocError
          ? fromMyDoc(err)
          : new GatewayError('INTERNAL', 500, 'Что-то пошло не так. Попробуйте ещё раз.', true);
    // В лог — только код и тип ошибки, без тела запроса и персональных данных.
    console.error(`[${correlationId}] ${c.req.method} ${c.req.path} → ${ge.code}`, err instanceof MyDocError ? err.kind : err.message);
    return c.json(errorBody(ge, correlationId), ge.status as 400);
  });

  return app;
}
