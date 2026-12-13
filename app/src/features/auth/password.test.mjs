// node --test src/features/auth/password.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { passwordHint } from './password.ts';

test('Пароль: длина, буквы и цифры, совпадение — как в шлюзе', () => {
  assert.equal(passwordHint('abc123', 'abc123'), 'Не короче 8 символов.');
  assert.equal(passwordHint('a1'.repeat(33), 'a1'.repeat(33)), 'Не длиннее 64 символов.');
  assert.equal(passwordHint('абвгдежз', 'абвгдежз'), 'Нужны и буквы, и цифры.');
  assert.equal(passwordHint('12345678', '12345678'), 'Нужны и буквы, и цифры.');
  assert.equal(passwordHint('пароль2026', 'пароль2025'), 'Пароли не совпадают.');
  assert.equal(passwordHint('пароль2026', 'пароль2026'), null);
  assert.equal(passwordHint('Secret2026', 'Secret2026'), null);
});
