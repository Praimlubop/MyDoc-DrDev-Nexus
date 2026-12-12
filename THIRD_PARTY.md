# Сторонние компоненты и лицензии

Версии и лицензии взяты из установленных пакетов (`node_modules/*/package.json`) 13.12.2026.

## Приложение (`app/`)

| Пакет | Версия | Лицензия | Где |
|---|---|---|---|
| expo | 58.1.3 | MIT | в сборке |
| expo-router | 58.1.0 | MIT | в сборке |
| expo-constants | 58.0.16 | MIT | в сборке |
| expo-haptics | 58.0.8 | MIT | в сборке |
| expo-linking | 58.0.17 | MIT | в сборке |
| expo-secure-store | 58.0.4 | MIT | в сборке |
| expo-status-bar | 58.0.6 | MIT | в сборке |
| @expo/metro-runtime | 58.0.19 | MIT | в сборке |
| react, react-dom | 19.3.0 | MIT | в сборке |
| react-native | 0.88.2 | MIT | в сборке |
| react-native-web | 0.21.4 | MIT | в сборке |
| react-native-safe-area-context | 5.11.1 | MIT | в сборке |
| react-native-screens | 4.31.0 | MIT | в сборке |
| @tanstack/react-query | 5.108.7 | MIT | в сборке |
| zustand | 5.1.0 | MIT | в сборке |
| typescript | 6.0.3 | Apache-2.0 | разработка |
| @types/react | 19.3.3 | MIT | разработка |

Во всём дереве зависимостей приложения (около 460 пакетов) преобладают MIT, ISC, BSD и Apache-2.0. Пакеты с другими лицензиями используются только инструментами сборки и в приложение на телефоне не попадают:

- `lightningcss` — MPL-2.0 (инструменты сборки web-версии);
- `caniuse-lite` — CC-BY-4.0 (данные о браузерах для сборщика);
- `argparse` — Python-2.0 (разбор аргументов в инструментах);
- `node-forge` — BSD-3-Clause или GPL-2.0 на выбор, используем BSD-3-Clause (сертификаты dev-сервера).

## Шлюз (`gateway/`)

| Пакет | Версия | Лицензия | Где |
|---|---|---|---|
| hono | 5.0.1 | MIT | в сборке |
| @hono/node-server | 2.1.11 | MIT | резервный шлюз на Node |
| typescript | 7.0.2 | Apache-2.0 | разработка |
| tsx | 4.23.15 | MIT | разработка |
| vitest | 5.1.2 | MIT | разработка |
| wrangler | 4.173.1 | MIT или Apache-2.0 | развёртывание |
| @types/node | 26.6.12 | MIT | разработка |

Движок разбора протоколов написан командой и внешних моделей не использует.

## Сервисы

| Сервис | Для чего | Условия |
|---|---|---|
| API MyDoc v1.1 | данные клиник | токен подписчика от организаторов |
| Cloudflare Workers, Durable Objects | основной шлюз | бесплатный тариф |
| cloudflared (быстрый туннель) | резервный шлюз | без аккаунта, адрес временный |
| Expo Go, EAS Build | запуск на iOS, сборка APK (сборка ещё не выполнялась) | бесплатный тариф Expo |

## Эксперименты с моделями (не входят в продукт)

Для сравнения с движком правил на синтетических наборах запускались локально, без отправки данных во внешние сервисы:

| Модель или библиотека | Лицензия |
|---|---|
| @huggingface/transformers 3 (transformers.js) | Apache-2.0 |
| intfloat/multilingual-e5-small | MIT |
| sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2 | Apache-2.0 |
| BAAI/bge-m3 | MIT |
| Qwen/Qwen2.5-1.5B-Instruct | Apache-2.0 |

Результаты — [docs/NEXUS_INTELLIGENCE.md](docs/NEXUS_INTELLIGENCE.md).
