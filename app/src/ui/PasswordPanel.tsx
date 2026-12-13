import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Text } from 'react-native';
import type { SetPasswordRequest } from '../../../contracts/api';
import { api, ApiError } from '../api/client';
import { Button, Card, ChoiceChip, Field } from './Controls';
import { useTheme } from './theme';
import { passwordHint } from '../features/auth/password';

export function PasswordPanel({ otp, hasPassword }: { otp: boolean; hasPassword?: boolean }) {
  const { colors, font } = useTheme();
  const cache = useQueryClient();
  const lock = useRef(false);
  const [state, setState] = useState<'closed' | 'editing' | 'saving' | 'saved'>('closed');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState('');
  // Правила — те же, что у шлюза (`passwordHint`, тест `password.test.mjs`).
  const valid = !passwordHint(next, repeat) && (otp || !!current);
  const busy = state === 'saving';
  const secure = { secureTextEntry: true, editable: !busy, autoCorrect: false, autoCapitalize: 'none' as const };
  function clear() {
    setCurrent(''); setNext(''); setRepeat(''); setError('');
  }
  async function save() {
    if (lock.current || !valid) return;
    lock.current = true;
    setState('saving'); setError('');
    try {
      const body: SetPasswordRequest = { newPassword: next, ...(current ? { currentPassword: current } : {}) };
      const response = await api.post<{ok: boolean}>('/auth/password', body);
      if (!response.data.ok) throw new Error();
      clear(); setState('saved');
      void cache.invalidateQueries({ queryKey: ['me'] });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Не удалось подтвердить смену пароля. Если потребуется, войдите по коду.');
      setState('editing');
    } finally { lock.current = false; }
  }
  if (state === 'closed' || state === 'saved') return <Card>
    <Text style={font.h2}>Безопасность</Text>
    {state === 'saved' && <Text accessibilityLiveRegion="polite" style={font.body}>Пароль сохранён. Другие сеансы завершены.</Text>}
    <ChoiceChip label={hasPassword || state === 'saved' ? 'Изменить пароль' : 'Задать пароль'} selected={false} onPress={() => setState('editing')} />
  </Card>;
  return <Card>
    <Text style={font.h2}>Пароль для текущей роли</Text>
    {otp && <Text style={font.small}>Первые 15 минут после входа по коду текущий пароль можно пропустить.</Text>}
    <Field label="Текущий пароль" {...secure} autoComplete="current-password" value={current} onChangeText={setCurrent} />
    <Text style={font.small}>От 8 до 64 символов, с буквами и цифрами. Не используйте номер телефона.</Text>
    <Field label="Новый пароль" {...secure} autoComplete="new-password" value={next} onChangeText={setNext} />
    <Field label="Повторите новый пароль" {...secure} autoComplete="new-password" value={repeat} onChangeText={setRepeat}
      error={repeat && next !== repeat ? 'Пароли не совпадают' : undefined} />
    <Text style={font.small}>После сохранения другие сеансы будут завершены.</Text>
    {!!error && <Text accessibilityRole="alert" style={[font.body,{ color: colors.danger }]}>{error}</Text>}
    <Button label="Сохранить пароль" disabled={!valid} busy={busy} onPress={save} />
    {!busy && <ChoiceChip label="Отмена" selected={false} onPress={() => { clear(); setState('closed'); }} />}
  </Card>;
}
