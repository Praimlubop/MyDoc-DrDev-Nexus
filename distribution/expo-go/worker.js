/**
 * Раздача версии для Expo Go: манифест протокола expo-updates по заголовку expo-platform и статические файлы.
 * /stable — конкурсная версия, /next — новая (редизайн) до переключения. Только статика: данных и секретов нет.
 */
const CHANNELS = new Set(['stable', 'next']);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const parts = url.pathname.split('/').filter(Boolean);
    const channel = parts[0] ?? 'stable';
    if (!CHANNELS.has(channel)) return new Response('Not found', { status: 404 });
    if (parts.length <= 1) {
      const platform = request.headers.get('expo-platform');
      if (platform !== 'ios' && platform !== 'android') {
        return new Response(`Откройте эту ссылку в Expo Go: exps://${url.host}/${channel}\n`, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
      }
      const manifest = await env.ASSETS.fetch(new URL(`/${channel}/manifest-${platform}.json`, url));
      if (!manifest.ok) return new Response('Not found', { status: 404 });
      return new Response(manifest.body, {
        headers: { 'content-type': 'application/expo+json', 'expo-protocol-version': '0', 'expo-sfv-version': '0', 'cache-control': 'private, max-age=0' },
      });
    }
    return env.ASSETS.fetch(request);
  },
};
