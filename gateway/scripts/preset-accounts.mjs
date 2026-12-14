#!/usr/bin/env node
/**
 * Учётные записи заказчика для входа в приложение (тестовый стенд MyDoc).
 *
 * В API MyDoc нет метода входа, поэтому пароль, выданный заказчиком, шлюз проверяет сам — по хешу PBKDF2.
 * Скрипт спрашивает телефон и пароль скрытым вводом, считает хеш и записывает только хеши:
 *   - в секрет Cloudflare PRESET_ACCOUNTS (облачный шлюз);
 *   - в gateway/.dev.vars (локальный шлюз; файл не в git, права 600).
 * Пароли не печатаются, не пишутся на диск и не попадают в историю команд.
 *
 * Запуск из корня репозитория:  node gateway/scripts/preset-accounts.mjs
 * Только локально:               node gateway/scripts/preset-accounts.mjs --local-only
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

const accounts = [];
for (const role of ['patient', 'doctor']) {
  const label = role === 'patient' ? 'пациента' : 'врача';
  const phone = normalize(await ask(`Телефон ${label} (пусто — пропустить): `));
  if (!phone) continue;
  if (!/^7\d{10}$/.test(phone)) {
    console.error('Номер должен быть в формате +7 XXX XXX XX XX.');
    process.exit(1);
  }
  const password = await ask(`Пароль ${label}: `, true);
  const again = await ask('Ещё раз: ', true);
  if (!password || password !== again) {
    console.error('Пароли не совпали.');
    process.exit(1);
  }
  accounts.push({ role, phone, hash: await hashPassword(password) });
}
if (!accounts.length) {
  console.log('Ничего не задано.');
  process.exit(0);
}
const value = JSON.stringify(accounts);

// Локальный шлюз.
const lines = existsSync(devVars) ? readFileSync(devVars, 'utf8').split('\n').filter((l) => !l.startsWith('PRESET_ACCOUNTS=')) : [];
while (lines.length && lines[lines.length - 1] === '') lines.pop();
lines.push(`PRESET_ACCOUNTS=${value}`, '');
writeFileSync(devVars, lines.join('\n'), { mode: 0o600 });
chmodSync(devVars, 0o600);
console.log(`Записано в gateway/.dev.vars: ${accounts.length} аккаунт(а), только хеши.`);

// Облачный шлюз.
if (!localOnly) {
  const r = spawnSync('npx', ['wrangler', 'secret', 'put', 'PRESET_ACCOUNTS'], { cwd: gatewayDir, input: value, stdio: ['pipe', 'inherit', 'inherit'] });
  if (r.status !== 0) {
    console.error('Секрет Cloudflare не записан. Локальный файл обновлён.');
    process.exit(r.status ?? 1);
  }
  console.log('Секрет PRESET_ACCOUNTS записан в Cloudflare.');
}
