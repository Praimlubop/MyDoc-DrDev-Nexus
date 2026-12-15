import { EditorialTitle } from '../ui/CareEditorial';
import { BrandMark, BrandPlate } from '../ui/Brand';
import { Press } from '../ui/Press';
/**
 * Вход пациента и врача: телефон + пароль или код в WhatsApp.
 * На демо-стенде — кнопки быстрого входа в тестовые аккаунты стенда MyDoc для жюри.
 */
import { router } from 'expo-router';
import { useI18n } from '../i18n';
import { useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { Role } from '../../../contracts/api';
import { demoLogin, formatPhoneDigits, loginWithPassword, phoneInputDigits, requestCode, useHealth, verifyCode } from '../api/auth';
import { useSession } from '../auth/session';
import { SourceBadge, TestCardBadge } from '../ui/SourceBadge';
import { radius, space, makeStyles, useTheme } from '../ui/theme';

type Mode = 'password' | 'code';

export default function LoginScreen() {
  const { colors, font } = useTheme();
  const { t, errorText } = useI18n();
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
  const [error, setError] = useState<unknown>(null);
  const passwordRef = useRef<ComponentRef<typeof TextInput>>(null);

  const digits = phone;
  const phoneOk = /^7\d{10}$/.test(digits);

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e ?? new Error('login'));
    } finally {
      setBusy(null);
    }
  }

  // Врач попадает сразу в расписание, пациент — в профиль.
  const done = () => {
    const active = useSession.getState().session?.activeRole;
    router.replace(active === 'doctor' ? '/doctor' : active === 'manager' ? '/manager' : '/profile');
  };

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
        <BrandPlate>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.lg }}>
            <BrandMark />
            <Text style={{ ...font.body, color: colors.journeyAccent, fontWeight: '700', letterSpacing: 0.2 }}>MyDoc Care</Text>
          </View>
          <EditorialTitle inverse>{t('login.title')}</EditorialTitle>
          <Text style={{ ...font.body, color: colors.onJourney, opacity: 0.86 }}>{t('login.lead')}</Text>
        </BrandPlate>
        <View style={styles.sheet}>

        <View style={styles.segment} accessibilityRole="tablist">
          {(['patient', 'doctor', 'manager'] as const).map((r) => (
            <Pressable
              key={r}
              onPress={() => { if (r !== role) { setPhone(''); setPassword(''); setCode(''); setOtp(null); setError(null); } setShowPassword(false); setRole(r); if (r === 'manager') { setMode('password'); setOtp(null); } }}
              style={[styles.segmentItem, role === r && styles.segmentActive]}
              accessibilityRole="tab"
              accessibilityState={{ selected: role === r }}
            >
              <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} style={[styles.segmentText, role === r && styles.segmentTextActive]}>{r === 'patient' ? t('login.patient') : r === 'doctor' ? t('login.doctor') : t('login.manager')}</Text>
            </Pressable>
          ))}
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>{t('login.phone')}</Text>
          <TextInput
            value={formatPhoneDigits(phone)}
            onChangeText={(t) => {
              setPhone(phoneInputDigits(t));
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
            accessibilityLabel={t('login.phoneA11y')}
          />
        </View>

        {mode === 'password' || role === 'manager' ? (
          <>
            <View style={styles.field}>
              <Text style={styles.label}>{t('login.password')}</Text>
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
                accessibilityLabel={t('login.password')}
              />
              <Pressable accessibilityRole="button" onPress={() => setShowPassword(value => !value)}
                style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }}>
                <Text style={{ ...font.small, color: colors.primary }}>{showPassword ? t('login.hidePassword') : t('login.showPassword')}</Text>
              </Pressable>
              <Text style={font.small}>
                {role === 'manager' ? t('login.managerHint') : role === 'patient' ? t('login.patientHint') : t('login.doctorHint')}
              </Text>
            </View>
            <PrimaryButton
              title={t('login.submit')}
              busy={busy === 'password'}
              disabled={!phoneOk || !password || !!busy}
              onPress={() => run('password', async () => (await loginWithPassword(role, digits, password), done()))}
            />
          </>
        ) : otp ? (
          <>
            <View style={styles.field}>
              <View style={styles.row}>
                <Text style={styles.label}>{t('login.code')}</Text>
                <SourceBadge source="mock" />
              </View>
              <TextInput
                value={code}
                onChangeText={(t) => setCode(t.replace(/\D/g, '').slice(0, 6))}
                keyboardType="number-pad"
                autoComplete="one-time-code"
                textContentType="oneTimeCode"
                style={[styles.input, styles.code]}
                accessibilityLabel={t('login.codeA11y')}
              />
              {otp.demoCode ? (
                <Text style={styles.demoNote}>{t('login.demoCode', { code: otp.demoCode })}</Text>
              ) : (
                <Text style={font.small}>{t('login.codeTtl')}</Text>
              )}
            </View>
            <PrimaryButton
              title={t('login.confirm')}
              busy={busy === 'verify'}
              disabled={code.length !== 6 || !!busy}
              onPress={() => run('verify', async () => (await verifyCode({ otpId: otp.id, code }), done()))}
            />
          </>
        ) : (
          <PrimaryButton
            title={t('login.getCode')}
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

        {role === 'manager' ? null : <Pressable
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
          <Text style={styles.linkText}>{mode === 'password' ? t('login.forgot') : t('login.byPassword')}</Text>
        </Pressable>}

        {mode === 'code' && <Text style={font.small}>{t('login.afterCode')}</Text>}
        {error ? (
          <Text style={styles.error} accessibilityRole="alert">
            {errorText(error, t('login.failed'))}
          </Text>
        ) : null}
        </View>

        {demo && (demo.patientLogin || demo.doctorLogin) ? (
          <View style={styles.demoCard}>
            <View style={styles.row}>
              <Text style={font.h2}>{t('login.juryTitle')}</Text>
              <TestCardBadge />
            </View>
            <Text style={font.small}>{t('login.juryLead')}</Text>
            {demo.patientLogin ? (
              <SecondaryButton title={t('login.asPatient')} busy={busy === 'demo-patient'} disabled={!!busy} onPress={() => run('demo-patient', async () => (await demoLogin('patient'), done()))} />
            ) : null}
            {demo.doctorLogin ? (
              <SecondaryButton title={t('login.asDoctor')} busy={busy === 'demo-doctor'} disabled={!!busy} onPress={() => run('demo-doctor', async () => (await demoLogin('doctor'), done()))} />
            ) : null}
            {demo.doctorLogin ? <Text style={font.small}>{t('login.juryHint')}</Text> : null}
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
    <Press
      onPress={onPress}
      disabled={disabled}
      style={[styles.primary, disabled && styles.disabled]}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled, busy: !!busy }}
    >
      {busy ? <ActivityIndicator color={colors.primaryText} /> : <Text style={[styles.primaryText, disabled && styles.disabledText]}>{title}</Text>}
    </Press>
  );
}

function SecondaryButton({ title, onPress, disabled, busy }: { title: string; onPress: () => void; disabled?: boolean; busy?: boolean }) {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
    <Press
      onPress={onPress}
      disabled={disabled}
      style={styles.secondary}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled, busy: !!busy }}
    >
      {busy ? <ActivityIndicator color={colors.primary} /> : <Text style={styles.secondaryText}>{title}</Text>}
    </Press>
  );
}

const useStyles = makeStyles(({ colors, elevation }) => StyleSheet.create({
  flex: { flex: 1 },
  sheet: { backgroundColor: colors.surface, borderRadius: radius.xl, padding: space.xl, gap: space.lg, boxShadow: elevation.raised, marginTop: -space.sm },
  page: { padding: space.xl, gap: space.lg, maxWidth: 480, width: '100%', alignSelf: 'center' },
  segment: { flexDirection: 'row', backgroundColor: colors.sunken, borderRadius: radius.md, padding: 3 },
  segmentItem: { flex: 1, paddingVertical: space.sm + 2, borderRadius: radius.sm + 2, alignItems: 'center' },
  segmentActive: { backgroundColor: colors.surface, boxShadow: elevation.raised },
  segmentText: { fontSize: 14, fontWeight: '600', color: colors.textMuted },
  segmentTextActive: { color: colors.text },
  field: { gap: space.xs + 2 },
  label: { fontSize: 14, fontWeight: '600', color: colors.text },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  input: {
    backgroundColor: colors.bg,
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
  primary: { backgroundColor: colors.primary, borderRadius: 27, paddingVertical: space.lg, alignItems: 'center', minHeight: 54, boxShadow: elevation.raised, justifyContent: 'center' },
  primaryText: { color: colors.primaryText, fontSize: 17, fontWeight: '600' },
  secondary: { borderWidth: 1, borderColor: colors.primary, borderRadius: 24, paddingVertical: space.md, alignItems: 'center', minHeight: 48, justifyContent: 'center' },
  secondaryText: { color: colors.primary, fontSize: 16, fontWeight: '600' },
  // Неактивная: приглушённая поверхность и серый текст (AA), не похожая на активную кнопку.
  disabled: { backgroundColor: colors.sunken, borderWidth: 1, borderColor: colors.border, boxShadow: 'none' },
  disabledText: { color: colors.textMuted },
  pressed: { opacity: 0.8 },
  link: { alignSelf: 'center', padding: space.sm },
  linkText: { color: colors.primary, fontSize: 15, fontWeight: '500' },
  error: { color: colors.danger, fontSize: 15, textAlign: 'center' },
  demoCard: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.md, marginTop: space.sm },
}));
