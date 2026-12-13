# Раздача iOS-версии для экспертов через Expo Go

Эксперт открывает приложение в Expo Go по ссылке или QR-коду. Наш компьютер, локальная сеть и аккаунт Expo для этого не нужны.

## Почему не EAS Update

С 12 мая 2026 года Expo Go загружает обновления EAS только владельцу проекта и участникам его организации ([журнал изменений Expo](https://expo.dev/changelog/expo-go-loading-changes-may-2026)). Свой сервер обновлений Expo Go открывает, если бандл — обычный JavaScript без байткода Hermes.

## Как устроено

- `build.mjs` собирает `expo export --no-bytecode` для iOS и Android и пишет манифесты протокола expo-updates (`runtimeVersion: exposdk:58.0.0`). Адрес шлюза зашивается в бандл: `EXPO_PUBLIC_GATEWAY_URL`.
- `worker.js` — статический Worker: по заголовку `expo-platform` отдаёт манифест, остальное — файлы сборки. Данных и секретов в нём нет.
- Два канала: `stable` — проверенная конкурсная версия, `next` — новая версия (редизайн) до переноса в `stable`.

## Сборка и выкатка

```bash
export PATH="$HOME/.local/node/bin:$PATH"
node distribution/expo-go/build.mjs stable https://mydoc-care-app.praimlubop.workers.dev
cd distribution/expo-go && ../../gateway/node_modules/.bin/wrangler deploy
```

Перед выкаткой `next` пересоберите и `stable` из проверенного коммита: Worker публикует папку `public/` целиком.

## Откат

Статические файлы версионируются вместе с Worker. Список версий и откат:

```bash
cd distribution/expo-go && ../../gateway/node_modules/.bin/wrangler deployments list
```

```bash
cd distribution/expo-go && ../../gateway/node_modules/.bin/wrangler rollback <id версии>
```

## Ограничения

- Только библиотеки из Expo Go SDK 58; в `app.json` нет `runtimeVersion`.
- Эксперту нужен Expo Go с поддержкой SDK 58 (последняя версия из App Store).
- Face ID и уведомления в Expo Go ограничены — это проверяется на своей сборке.
