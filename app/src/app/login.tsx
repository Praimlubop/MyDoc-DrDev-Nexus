import { EditorialTitle, NexusThreads } from '../ui/CareEditorial';
/**
 * Вход пациента и врача: телефон + пароль или код в WhatsApp.
 * На демо-стенде — кнопки быстрого входа в тестовые аккаунты стенда MyDoc для жюри.
 */
import { router } from 'expo-router';
import { useI18n } from '../i18n';
import { useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { Role } from '../../../contracts/api';
import { demoLogin, formatPhone, loginWithPassword, normalizePhone, requestCode, useHealth, verifyCode } from '../api/auth';
import { ApiError } from '../api/client';
import { useSession } from '../auth/session';
import { SourceBadge, TestCardBadge } from '../ui/SourceBadge';
import { radius, space, makeStyles, useTheme } from '../ui/theme';

type Mode = 'password' | 'code';

export default function LoginScreen() {
  const { colors, font } = useTheme();
  const { t } = useI18n();
  const styles = useStyles();
  const health = useHealth();
  const demo = health.data?.data.demo;
  const [role, setRole] = useState<Role>('patient');
  const [mode, setMode] = useState<Mode>('password');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [code, setCode] = useState('');
  const [otp, setOtp] = useState<{ id: string; demoCode?: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const passwordRef = useRef<ComponentRef<typeof TextInput>>(null);

  const digits = normalizePhone(phone);
  const phoneOk = /^7\d{10}$/.test(digits);

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Не получилось. Попробуйте ещё раз.');
    } finally {
      setBusy(null);
    }
  }

  // Врач попадает сразу в расписание, пациент — в профиль.
  const done = () => router.replace(useSession.getState().session?.activeRole === 'doctor' ? '/doctor' : '/profile');

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
        <View style={{ backgroundColor: colors.journey, borderRadius: 16, padding: space.lg, gap: space.xs }}>
          <NexusThreads />
          <Text style={{ ...font.small, color: colors.journeyAccent }}>MyDoc Care</Text>
          <EditorialTitle inverse>Личный кабинет</EditorialTitle>
        </View>
        <Text style={font.small}>Записаться на приём можно и без входа. Вход нужен для личных данных и кабинета врача.</Text>

        <View style={styles.segment} accessibilityRole="tablist">
          {(['patient', 'doctor'] as const).map((r) => (
            <Pressable
              key={r}
              onPress={() => { setShowPassword(false); setRole(r); }}
              style={[styles.segmentItem, role === r && styles.segmentActive]}
              accessibilityRole="tab"
              accessibilityState={{ selected: role === r }}
            >
              <Text style={[styles.segmentText, role === r && styles.segmentTextActive]}>{r === 'patient' ? 'Пациент' : 'Врач'}</Text>
            </Pressable>
          ))}
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>Телефон</Text>
          <TextInput
            value={formatPhone(phone)}
            onChangeText={(t) => {
              setPhone(t);
              setOtp(null);
            }}
            placeholder="+7 777 123 45 67"
            placeholderTextColor={colors.textMuted}
            keyboardType="phone-pad"
            autoComplete="tel"
            textContentType="telephoneNumber"
            returnKeyType="next"
            onSubmitEditing={() => passwordRef.current?.focus()}
            style={styles.input}
            accessibilityLabel="Номер телефона"
          />
        </View>

        {mode === 'password' ? (
          <>
            <View style={styles.field}>
              <Text style={styles.label}>Пароль</Text>
              <TextInput
                ref={passwordRef}
                value={password}
                onChangeText={setPassword}
                secureTextEntry={!showPassword}
                autoComplete="current-password"
                textContentType="password"
                returnKeyType="go"
                onSubmitEditing={() => phoneOk && password && run('password', async () => (await loginWithPassword(role, digits, password), done()))}
                style={styles.input}
                accessibilityLabel="Пароль"
              />
              <Pressable accessibilityRole="button" onPress={() => setShowPassword(value => !value)}
                style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }}>
                <Text style={{ ...font.small, color: colors.primary }}>{showPassword ? 'Скрыть пароль' : 'Показать пароль'}</Text>
              </Pressable>
              <Text style={font.small}>
                {role === 'patient' ? 'Пароль задаётся в профиле после входа по коду или после первой записи.' : 'Пароль, который вы задали в этом приложении. Первый вход — по коду в WhatsApp.'}
              </Text>
            </View>
            <PrimaryButton
              title="Войти"
              busy={busy === 'password'}
              disabled={!phoneOk || !password || !!busy}
              onPress={() => run('password', async () => (await loginWithPassword(role, digits, password), done()))}
            />
          </>
        ) : otp ? (
          <>
            <View style={styles.field}>
              <View style={styles.row}>
                <Text style={styles.label}>Код из WhatsApp</Text>
                <SourceBadge source="mock" />
              </View>
              <TextInput
                value={code}
                onChangeText={(t) => setCode(t.replace(/\D/g, '').slice(0, 6))}
                keyboardType="number-pad"
                autoComplete="one-time-code"
                textContentType="oneTimeCode"
                style={[styles.input, styles.code]}
                accessibilityLabel="Код подтверждения"
              />
              {otp.demoCode ? (
                <Text style={styles.demoNote}>Демо-стенд: WhatsApp не подключён, код — {otp.demoCode}</Text>
              ) : (
                <Text style={font.small}>Код действует 5 минут.</Text>
              )}
            </View>
            <PrimaryButton
              title="Подтвердить"
              busy={busy === 'verify'}
              disabled={code.length !== 6 || !!busy}
              onPress={() => run('verify', async () => (await verifyCode({ otpId: otp.id, code }), done()))}
            />
          </>
        ) : (
          <PrimaryButton
            title="Получить код в WhatsApp"
            busy={busy === 'otp'}
            disabled={!phoneOk || !!busy}
            onPress={() =>
              run('otp', async () => {
                const r = await requestCode(role, digits);
                setOtp({ id: r.otpId, demoCode: r.demoCode });
                setCode('');
              })
            }
          />
        )}

        <Pressable
          onPress={() => {
            if (busy) return;
            setShowPassword(false);
            setPassword(''); setCode('');
            setMode(mode === 'password' ? 'code' : 'password');
            setOtp(null);
            setError(null);
          }}
          accessibilityRole="button"
          style={styles.link}
        >
          <Text style={styles.linkText}>{mode === 'password' ? 'Забыли пароль? Войти по коду в WhatsApp' : 'Войти по паролю'}</Text>
        </Pressable>

        {mode === 'code' && <Text style={font.small}>После входа откройте «Профиль» → «Безопасность». У тестовых аккаунтов пароль не меняется.</Text>}
        {error ? (
          <Text style={styles.error} accessibilityRole="alert">
            {error}
          </Text>
        ) : null}

        {demo && (demo.patientLogin || demo.doctorLogin) ? (
          <View style={styles.demoCard}>
            <View style={styles.row}>
              <Text style={font.h2}>Проверка для жюри</Text>
              <TestCardBadge />
            </View>
            <Text style={font.small}>Вход без пароля в тестовые аккаунты стенда MyDoc: существующие карточки и график клиники, данные приходят из MyDoc. Это не пациенты производственной системы.</Text>
            {demo.patientLogin ? (
              <SecondaryButton title="Войти как пациент" busy={busy === 'demo-patient'} disabled={!!busy} onPress={() => run('demo-patient', async () => (await demoLogin('patient'), done()))} />
            ) : null}
            {demo.doctorLogin ? (
              <SecondaryButton title="Войти как врач" busy={busy === 'demo-doctor'} disabled={!!busy} onPress={() => run('demo-doctor', async () => (await demoLogin('doctor'), done()))} />
            ) : null}
            {demo.doctorLogin ? <Text style={font.small}>Главное — Nexus Intelligence: у врача карточка «Nexus» вверху расписания → «Начать демонстрационный приём».</Text> : null}
            <Pressable onPress={() => router.push('/integration')} accessibilityRole="link" hitSlop={8}>
              <Text style={[font.small, { color: colors.primary, fontWeight: '600' }]}>{t('integration.link')}</Text>
            </Pressable>
          </View>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function PrimaryButton({ title, onPress, disabled, busy }: { title: string; onPress: () => void; disabled?: boolean; busy?: boolean }) {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [styles.primary, disabled && styles.disabled, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled, busy: !!busy }}
    >
      {busy ? <ActivityIndicator color={colors.primaryText} /> : <Text style={styles.primaryText}>{title}</Text>}
    </Pressable>
  );
}

function SecondaryButton({ title, onPress, disabled, busy }: { title: string; onPress: () => void; disabled?: boolean; busy?: boolean }) {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [styles.secondary, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled, busy: !!busy }}
    >
      {busy ? <ActivityIndicator color={colors.primary} /> : <Text style={styles.secondaryText}>{title}</Text>}
    </Pressable>
  );
}

const useStyles = makeStyles(({ colors }) => StyleSheet.create({
  flex: { flex: 1 },
  page: { padding: space.xl, gap: space.lg, maxWidth: 480, width: '100%', alignSelf: 'center' },
  segment: { flexDirection: 'row', backgroundColor: colors.border, borderRadius: radius.md, padding: 3 },
  segmentItem: { flex: 1, paddingVertical: space.sm + 2, borderRadius: radius.sm + 2, alignItems: 'center' },
  segmentActive: { backgroundColor: colors.surface, shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 4, shadowOffset: { width: 0, height: 1 }, elevation: 1 },
  segmentText: { fontSize: 15, fontWeight: '600', color: colors.textMuted },
  segmentTextActive: { color: colors.text },
  field: { gap: space.xs + 2 },
  label: { fontSize: 14, fontWeight: '600', color: colors.text },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  input: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    fontSize: 17,
    color: colors.text,
  },
  code: { letterSpacing: 8, fontSize: 22, textAlign: 'center' },
  demoNote: { fontSize: 13, color: colors.mock, fontWeight: '600' },
  primary: { backgroundColor: colors.primary, borderRadius: radius.md, paddingVertical: space.lg, alignItems: 'center', minHeight: 52, justifyContent: 'center' },
  primaryText: { color: colors.primaryText, fontSize: 17, fontWeight: '600' },
  secondary: { borderWidth: 1, borderColor: colors.primary, borderRadius: radius.md, paddingVertical: space.md, alignItems: 'center', minHeight: 48, justifyContent: 'center' },
  secondaryText: { color: colors.primary, fontSize: 16, fontWeight: '600' },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.8 },
  link: { alignSelf: 'center', padding: space.sm },
  linkText: { color: colors.primary, fontSize: 15, fontWeight: '500' },
  error: { color: colors.danger, fontSize: 15, textAlign: 'center' },
  demoCard: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.md, marginTop: space.sm },
}));
