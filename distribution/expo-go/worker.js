/**
 * Раздача MyDoc Care без компьютера разработчика. Только статика: данных и секретов нет.
 *  - /stable, /next — манифест протокола expo-updates для Expo Go (по заголовку expo-platform) и файлы бандла;
 *    /stable — проверенная версия для жюри, /next — новая до переключения;
 *  - /install — страница установки с QR-кодами (Android APK и iOS Expo Go);
 *  - /android/<файл>.apk — APK для Android (репозиторий приватный, GitHub Releases без входа не открывается);
 *    /android/latest — переход на актуальный APK. APK больше 25 МиБ (лимит файла статики) лежит частями
 *    и отдаётся одним потоком с полной длиной: телефон получает обычный файл, SHA-256 тот же.
 */
const CHANNELS = new Set(['stable', 'next']);
const page = (status, text) => new Response(text, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const parts = url.pathname.split('/').filter(Boolean);
    const head = parts[0];

    if (!head) return Response.redirect(new URL('/install', url), 302);
    if (head === 'install') {
      const res = await env.ASSETS.fetch(new URL('/install/index.html', url));
      return new Response(res.body, { status: res.status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' } });
    }
    if (head === 'qr') {
      const res = await env.ASSETS.fetch(request);
      return new Response(res.body, { status: res.status, headers: { 'content-type': 'image/svg+xml', 'cache-control': 'no-cache' } });
    }
    if (head === 'android') {
      if (parts[1] === 'latest' || parts[1] === 'latest.apk') {
        const meta = await env.ASSETS.fetch(new URL('/android/latest.json', url));
        if (!meta.ok) return page(404, 'APK ещё не опубликован.');
        const { file } = await meta.json();
        return Response.redirect(new URL(`/android/${file}`, url), 302);
      }
      if (!/^[\w.-]+\.apk$/.test(parts[1] ?? '')) return page(404, 'Not found');
      const metaRes = await env.ASSETS.fetch(new URL('/android/latest.json', url));
      const meta = metaRes.ok ? await metaRes.json() : null;
      if (meta?.parts?.length && meta.file === parts[1]) {
        const { readable, writable } = new TransformStream();
        const pump = (async () => {
          try {
            for (const p of meta.parts) {
              const r = await env.ASSETS.fetch(new URL(`/android/${p}`, url));
              if (!r.ok || !r.body) throw new Error('part');
              await r.body.pipeTo(writable, { preventClose: true });
            }
            await writable.close();
          } catch (e) {
            await writable.abort(e);
          }
        })();
        ctx.waitUntil(pump);
        return new Response(readable, {
          headers: {
            'content-type': 'application/vnd.android.package-archive',
            'content-length': String(meta.size),
            'content-disposition': `attachment; filename="${parts[1]}"`,
            'cache-control': 'public, max-age=300',
          },
        });
      }
      const res = await env.ASSETS.fetch(request);
      if (!res.ok) return page(404, 'Файл не найден. Актуальный APK: /android/latest');
      return new Response(res.body, {
        headers: {
          'content-type': 'application/vnd.android.package-archive',
          'content-disposition': `attachment; filename="${parts[1]}"`,
          'cache-control': 'public, max-age=300',
        },
      });
    }

    if (!CHANNELS.has(head)) return page(404, 'Not found');
    if (parts.length <= 1) {
      const platform = request.headers.get('expo-platform');
      if (platform !== 'ios' && platform !== 'android') {
        return page(200, `Откройте эту ссылку в Expo Go: exps://${url.host}/${head}\nУстановка приложения: https://${url.host}/install\n`);
      }
      const manifest = await env.ASSETS.fetch(new URL(`/${head}/manifest-${platform}.json`, url));
      if (!manifest.ok) return page(404, 'Not found');
      return new Response(manifest.body, {
        headers: { 'content-type': 'application/expo+json', 'expo-protocol-version': '0', 'expo-sfv-version': '0', 'cache-control': 'private, max-age=0' },
      });
    }
    return env.ASSETS.fetch(request);
  },
};
