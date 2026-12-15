import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Text } from 'react-native';
import type { SetPasswordRequest } from '../../../contracts/api';
import { api, ApiError } from '../api/client';
import { Button, Card, ChoiceChip, Field } from './Controls';
import { useTheme } from './theme';
import { passwordHint } from '../features/auth/password';
import { useI18n } from '../i18n';

export function PasswordPanel({ otp, hasPassword }: { otp: boolean; hasPassword?: boolean }) {
  const { colors, font } = useTheme();
  const { t } = useI18n();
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
      setError(e instanceof ApiError ? e.message : t('password.failed'));
      setState('editing');
    } finally { lock.current = false; }
  }
  if (state === 'closed' || state === 'saved') return <Card>
    <Text style={font.h2}>{t('password.security')}</Text>
    {state === 'saved' && <Text accessibilityLiveRegion="polite" style={font.body}>{t('password.saved')}</Text>}
    <ChoiceChip label={hasPassword || state === 'saved' ? t('password.change') : t('password.set')} selected={false} onPress={() => setState('editing')} />
  </Card>;
  return <Card>
    <Text style={font.h2}>{t('password.forRole')}</Text>
    {otp && <Text style={font.small}>{t('password.skipCurrent')}</Text>}
    <Field label={t('password.current')} {...secure} autoComplete="current-password" value={current} onChangeText={setCurrent} />
    <Text style={font.small}>{t('password.rules')}</Text>
    <Field label={t('password.new')} {...secure} autoComplete="new-password" value={next} onChangeText={setNext} />
    <Field label={t('password.repeat')} {...secure} autoComplete="new-password" value={repeat} onChangeText={setRepeat}
      error={repeat && next !== repeat ? t('password.mismatch') : undefined} />
    <Text style={font.small}>{t('password.endSessions')}</Text>
    {!!error && <Text accessibilityRole="alert" style={[font.body,{ color: colors.danger }]}>{error}</Text>}
    <Button label={t('password.save')} disabled={!valid} busy={busy} onPress={save} />
    {!busy && <ChoiceChip label={t('common.cancel')} selected={false} onPress={() => { clear(); setState('closed'); }} />}
  </Card>;
}
