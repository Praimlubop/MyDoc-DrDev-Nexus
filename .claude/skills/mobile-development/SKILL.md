---
name: mobile-development
description: Разработка мобильного приложения MyDoc на Expo/React Native и шлюза на Cloudflare Workers — структура, слои, состояние, ошибки, офлайн, сборки iOS/Android, отладка. Применять при написании и ревью кода приложения и шлюза.
---
# Mobile Development

## Стек
Expo SDK (TypeScript strict), expo-router, TanStack Query, Zustand (минимум глобального состояния), expo-secure-store, expo-notifications, i18n (ru/kk). Шлюз: Cloudflare Workers + Hono + KV, тесты vitest.

## Слои
`api/` (клиент шлюза, ApiError) → `data/` (адаптеры Demo и Live одного интерфейса) → `features/<feature>/` (хуки и экраны) → `ui/` (дизайн-система). Экран не знает, откуда данные.

## Правила
- Ключи запросов: `[tenantId, entity, params]`. Смена клиники — `queryClient.cancelQueries` + новый ключ.
- Мутации: блокировка кнопки, ключ идемпотентности, оптимистичный UI только там, где откат безопасен.
- Каждый экран: загрузка (скелетон), пусто, ошибка с повтором, офлайн.
- Без лишних абстракций: никакого DI-фреймворка, никакого Redux.
- Проверка: `tsc --noEmit`, тесты, запуск на реальном iPhone и Android до перехода к следующей фиче.

## Сборки
Разработка — Expo Go/dev build. Демо для жюри — APK (EAS Build) и веб-экспорт того же кода. iOS на устройство — Expo Go или dev build с бесплатным Apple ID.
