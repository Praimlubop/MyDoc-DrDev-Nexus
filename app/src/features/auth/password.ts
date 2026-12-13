/** Те же правила, что в шлюзе (`gateway/src/core/credentials.ts` → `passwordProblem`). Окончательно проверяет шлюз. */
export function passwordHint(next: string, repeat: string): string | null {
  if (next.length < 8) return 'Не короче 8 символов.';
  if (next.length > 64) return 'Не длиннее 64 символов.';
  if (!/\p{L}/u.test(next) || !/\d/.test(next)) return 'Нужны и буквы, и цифры.';
  if (next !== repeat) return 'Пароли не совпадают.';
  return null;
}
