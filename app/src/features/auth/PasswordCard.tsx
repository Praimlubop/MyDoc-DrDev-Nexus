/**
 * Свой пароль для входа по телефону (ТЗ 2.1, 2.2). Пароль хранит шлюз приложения: в API MyDoc метода входа нет.
 * Без текущего пароля шлюз разрешает смену только в первые 15 минут после входа по коду — это и «Забыли пароль».
 * Тестовым аккаунтам блок не показываем: шлюз отвечает 403, пароль у них общий.
 */
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { MeResponse } from '../../../../contracts/api';
import { setPassword } from '../../api/auth';
import { ApiError } from '../../api/client';
import { Button, ChoiceChip, Field } from '../../ui/Controls';
import { makeStyles, radius, space, useTheme } from '../../ui/theme';
import { passwordHint } from './password';

export function PasswordCard({ auth }: { auth: NonNullable<MeResponse['auth']> }) {
  const { font } = useTheme();
  const styles = useStyles();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const has = !!auth.hasPassword || saved;
  const hint = next || repeat ? passwordHint(next, repeat) : null;

  async function save() {
    const problem = passwordHint(next, repeat);
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    try {
      await setPassword(next, current || undefined);
      setSaved(true);
      setOpen(false);
      setCurrent('');
      setNext('');
      setRepeat('');
      void qc.invalidateQueries({ queryKey: ['me'] });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Не получилось сохранить. Проверьте связь и попробуйте ещё раз.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={styles.card}>
      <Text style={font.h2}>Пароль</Text>
      <Text style={font.small}>
        {has ? 'Входите по телефону и паролю. Забыли пароль — войдите по коду в WhatsApp и задайте новый в течение 15 минут.' : 'Пароль не задан. Сейчас вы входите по коду из WhatsApp.'}
      </Text>
      {saved && !open ? <Text style={styles.ok} accessibilityRole="alert">Пароль сохранён.</Text> : null}
      {!open ? (
        <ChoiceChip label={has ? 'Сменить пароль' : 'Задать пароль'} selected={false} onPress={() => { setOpen(true); setSaved(false); }} />
      ) : (
        <View style={styles.form}>
          {has ? (
            <Field label="Текущий пароль" value={current} onChangeText={setCurrent} secureTextEntry autoComplete="current-password" textContentType="password"
              placeholder={auth.method === 'otp' ? 'Можно не вводить первые 15 минут после входа по коду' : ''} />
          ) : null}
          <Field label="Новый пароль" value={next} onChangeText={setNext} secureTextEntry autoComplete="new-password" textContentType="newPassword" maxLength={64} />
          <Field label="Повторите пароль" value={repeat} onChangeText={setRepeat} secureTextEntry autoComplete="new-password" textContentType="newPassword" maxLength={64}
            error={hint && repeat ? hint : undefined} />
          {!repeat ? <Text style={font.small}>8–64 символа, буквы и цифры. Не номер телефона.</Text> : null}
          {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}
          <Button label="Сохранить пароль" onPress={() => void save()} busy={busy} disabled={!!passwordHint(next, repeat)} />
          <ChoiceChip label="Отмена" selected={false} onPress={() => { setOpen(false); setError(null); }} />
        </View>
      )}
    </View>
  );
}

const useStyles = makeStyles(({ colors, font }) => StyleSheet.create({
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.md },
  form: { gap: space.md },
  ok: { ...font.small, color: colors.success, fontWeight: '600' },
  error: { ...font.small, color: colors.danger },
}));
