#!/usr/bin/env node
/**
 * Учётная запись руководителя клиники (Nexus Clinic Intelligence, тестовый стенд MyDoc).
 *
 * Роль manager изолирована: она не выдаётся врачам и пациентам автоматически, вход — только записью из секрета
 * MANAGER_ACCOUNTS. Номер руководителя не должен принадлежать врачу или пациенту MyDoc и не должен входить в DEMO_PHONES:
 * иначе шлюз откажет во входе. Скрипт спрашивает телефон, пароль (скрытый ввод) и клинику (id подписчика, по умолчанию md),
 * считает хеш PBKDF2 и записывает только хеш:
 *   - в секрет Cloudflare MANAGER_ACCOUNTS (облачный шлюз);
 *   - в gateway/.dev.vars (локальный шлюз; файл не в git, права 600).
 * Пароль не печатается, не пишется на диск и не попадает в историю команд. Запись заменяет прежний список руководителей.
 *
 * Запуск из корня репозитория:  node gateway/scripts/manager-accounts.mjs
 * Только локально:               node gateway/scripts/manager-accounts.mjs --local-only
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { webcrypto as crypto } from 'node:crypto';

const gatewayDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const devVars = resolve(gatewayDir, '.dev.vars');
const localOnly = process.argv.includes('--local-only');

const b64url = (u8) => Buffer.from(u8).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Тот же формат, что gateway/src/core/crypto.ts → hashPassword. */
async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100_000 }, key, 256);
  return `pbkdf2$${b64url(salt)}$${b64url(new Uint8Array(bits))}`;
}

function ask(question, hidden = false) {
  return new Promise((done) => {
    process.stdout.write(question);
    const stdin = process.stdin;
    let value = '';
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode?.(false);
          stdin.pause();
          stdin.off('data', onData);
          process.stdout.write('\n');
          return done(value.trim());
        }
        if (ch === '\u0003') process.exit(130);
        if (ch === '\u007f' || ch === '\b') {
          if (value.length) {
            value = value.slice(0, -1);
            if (!hidden) process.stdout.write('\b \b');
          }
          continue;
        }
        value += ch;
        process.stdout.write(hidden ? '•' : ch);
      }
    };
    stdin.on('data', onData);
  });
}

const normalize = (raw) => {
  let d = String(raw).replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('8')) d = `7${d.slice(1)}`;
  return d;
};

const phone = normalize(await ask('Телефон руководителя: '));
if (!/^7\d{10}$/.test(phone)) {
  console.error('Номер должен быть в формате +7 XXX XXX XX XX.');
  process.exit(1);
}
const tenantId = (await ask('Клиника (id подписчика, Enter — md): ')) || 'md';
if (!/^[a-z0-9_-]{1,32}$/.test(tenantId)) {
  console.error('Некорректный id клиники.');
  process.exit(1);
}
const password = await ask('Пароль руководителя (не короче 12 символов): ', true);
const again = await ask('Ещё раз: ', true);
if (password.length < 12 || password !== again) {
  console.error('Пароли не совпали или короче 12 символов.');
  process.exit(1);
}
const value = JSON.stringify([{ phone, tenantId, hash: await hashPassword(password) }]);

const lines = existsSync(devVars) ? readFileSync(devVars, 'utf8').split('\n').filter((l) => !l.startsWith('MANAGER_ACCOUNTS=')) : [];
while (lines.length && lines[lines.length - 1] === '') lines.pop();
lines.push(`MANAGER_ACCOUNTS=${value}`, '');
writeFileSync(devVars, lines.join('\n'), { mode: 0o600 });
chmodSync(devVars, 0o600);
console.log('Записано в gateway/.dev.vars: руководитель клиники ' + tenantId + ', только хеш. Перезапустите локальный шлюз.');

if (!localOnly) {
  const r = spawnSync('npx', ['wrangler', 'secret', 'put', 'MANAGER_ACCOUNTS'], { cwd: gatewayDir, input: value, stdio: ['pipe', 'inherit', 'inherit'] });
  if (r.status !== 0) {
    console.error('Секрет Cloudflare не записан. Локальный файл обновлён.');
    process.exit(r.status ?? 1);
  }
  console.log('Секрет MANAGER_ACCOUNTS записан в Cloudflare.');
}
