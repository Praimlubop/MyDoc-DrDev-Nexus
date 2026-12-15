import { NexusThreads } from '../../ui/CareEditorial';
/**
 * Nexus Intelligence — вход в разбор протокола для врача и экспертов.
 * Обычный путь: приём → протокол → «Подписать» → шаги для пациента. Здесь он объяснён и, при демо-входе,
 * доступен сразу: синтетический подписанный протокол создаётся заново для каждого эксперта и в MyDoc не уходит.
 */
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { Protocol } from '../../../../contracts/api';
import { demoLogin, useMe, useHealth } from '../../api/auth';
import { useDemoCase, useDoctorBranches, useProtocolSteps } from '../../api/doctor';
import { RoleGate } from '../../auth/RoleGate';
import { useI18n } from '../../i18n';
import { DoctorShell } from '../../features/doctor/DoctorDock';
import { CareStepsReview } from '../../features/doctor/CareStepsReview';
import { Button, ChoiceChip } from '../../ui/Controls';
import { ProtocolView } from '../../ui/ProtocolView';
import { SyntheticBadge } from '../../ui/SourceBadge';
import { Loading } from '../../ui/States';
import { makeStyles, radius, space, useTheme } from '../../ui/theme';

export default function NexusScreen() {
  const { branchId } = useLocalSearchParams<{ branchId?: string }>();
  return (
    <RoleGate role="doctor">
      <DoctorShell active="nexus" branchId={Number(branchId) || null}>
        <Nexus />
      </DoctorShell>
    </RoleGate>
  );
}

const LAYERS = ['rules', 'memory', 'meaning', 'doctor'] as const;

function Nexus() {
  const { font } = useTheme();
  const { t, errorText } = useI18n();
  const styles = useStyles();
  const params = useLocalSearchParams<{ branchId?: string }>();
  const me = useMe();
  const branches = useDoctorBranches();
  const [picked, setPicked] = useState<number | null>(params.branchId ? Number(params.branchId) : null);
  const branchId = picked ?? branches.data?.data[0]?.branchId ?? null;
  const create = useDemoCase();
  const [protocol, setProtocol] = useState<Protocol | null>(null);
  const [text, setText] = useState(DEMO_TEXT);
  const [editing, setEditing] = useState(false);
  const demo = !!me.data?.data.auth?.demo;

  if (me.isPending) return <Loading />;
  const start = () => {
    if (!branchId) return;
    const own = text.trim() && text.trim() !== DEMO_TEXT ? text.trim() : undefined;
    create.mutate({ branchId, recommendations: own }, { onSuccess: (res) => setProtocol(res.data) });
  };
  const error = create.error ? errorText(create.error, t('nx.createFailed')) : '';

  return (
    <ScrollView contentContainerStyle={styles.page} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled">
      <Stack.Screen options={{ title: 'Nexus' }} />
      <View style={styles.hero}>
        <NexusThreads />
        <Text style={styles.kicker}>NEXUS INTELLIGENCE</Text>
        <Text style={styles.heroTitle}>{t('nx.heroTitle')}</Text>
        <Text style={styles.heroText}>{t('nx.heroText')}</Text>
        {demo && !protocol ? (
          <>
            {(branches.data?.data.length ?? 0) > 1 ? (
              <View style={styles.chips}>
                {branches.data!.data.map((b) => {
                  const on = b.branchId === branchId;
                  return (
                    <Pressable key={`${b.tenantId}:${b.branchId}`} onPress={() => setPicked(b.branchId)} style={[styles.heroChip, on && styles.heroChipOn]} accessibilityRole="radio" accessibilityState={{ checked: on }}>
                      <Text style={[styles.heroChipText, on && styles.heroChipTextOn]}>{b.shortName || b.name}</Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}
            <Pressable onPress={start} disabled={!branchId || create.isPending} style={({ pressed }) => [styles.heroButton, pressed && styles.pressed]} accessibilityRole="button" accessibilityState={{ busy: create.isPending }}>
              {create.isPending ? <ActivityIndicator color={styles.heroButtonText.color} /> : <Text style={styles.heroButtonText}>{t('nx.start')}</Text>}
            </Pressable>
            {error ? <Text style={styles.heroError} accessibilityRole="alert">{error}</Text> : null}
          </>
        ) : null}
      </View>

      {!protocol ? (
        <View style={styles.grid}>
          {LAYERS.map((l, i) => (
            <View key={l} style={styles.tile}>
              <Text style={styles.layerNum}>{i + 1}</Text>
              <Text style={styles.tileTitle}>{t(`nx.layer.${l}`)}</Text>
              <Text style={font.small}>{t(`nx.layer.${l}Text`)}</Text>
            </View>
          ))}
          {/* Оркестратор агентов: трасса их фактической работы появляется над шагами после разбора. */}
          <Text style={[font.small, styles.caption]}>{t('nexus.trace.caption')}</Text>
        </View>
      ) : null}

      {demo ? (
        !protocol ? (
          <View style={styles.card}>
            <Pressable onPress={() => setEditing((v) => !v)} style={styles.row} accessibilityRole="button" accessibilityState={{ expanded: editing }}>
              <View style={styles.flex}>
                <Text style={font.h2}>{t('nx.recs')}</Text>
                <Text style={font.small}>{text === DEMO_TEXT ? t('nx.example') : t('nx.yourText')} · {editing ? t('nx.collapse') : t('nx.edit')}</Text>
              </View>
              <SyntheticBadge />
            </Pressable>
            {editing ? (
              <>
                <Text style={font.small}>{t('nx.anyText')}</Text>
                <TextInput value={text} onChangeText={setText} multiline maxLength={2000} accessibilityLabel={t('nx.inputA11y')} style={styles.input} />
                {text !== DEMO_TEXT ? <Button label={t('nx.restore')} onPress={() => setText(DEMO_TEXT)} /> : null}
              </>
            ) : (
              <Text style={styles.preview} numberOfLines={3}>{text}</Text>
            )}
            <Text style={font.small}>{t('nx.synthetic')}</Text>
          </View>
        ) : (
          <DemoCase protocol={protocol} again={() => { setProtocol(null); create.reset(); }} />
        )
      ) : (
        <View style={styles.card}>
          <Text style={font.h2}>{t('nx.howTitle')}</Text>
          <Text style={font.body}>{t('nx.howText')}</Text>
          <Button label={t('nx.stepsMemory')} onPress={() => router.push({ pathname: '/doctor/care', params: branchId ? { branchId: String(branchId) } : {} })} />
        </View>
      )}
    </ScrollView>
  );
}

function DemoCase({ protocol, again }: { protocol: Protocol; again: () => void }) {
  const { font } = useTheme();
  const { t, errorText } = useI18n();
  const styles = useStyles();
  const steps = useProtocolSteps(protocol.id);
  const sent = (steps.data?.data ?? []).some((s) => s.status === 'confirmed');
  const pending = (steps.data?.data ?? []).some((s) => s.status === 'suggested');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  const [showProtocol, setShowProtocol] = useState(false);
  // Шлюз сообщает, открыт ли вход без пароля (DEMO_QUICK_LOGIN). Закрыт — кнопки нет.
  const patientLogin = useHealth().data?.data.demo?.patientLogin === true;
  const asPatient = async () => {
    setBusy(true);
    setFailed('');
    try {
      await demoLogin('patient', protocol.id);
      // Экраны врача в стеке сами уводят на главную при смене роли (RoleGate). Ждём этого перехода,
      // затем открываем кабинет пациента поверх главной: иначе наш переход теряется.
      router.replace('/');
      setTimeout(() => router.push('/patient'), 400);
    } catch (e) {
      setFailed(errorText(e, t('nx.loginFailed')));
      setBusy(false);
    }
  };
  return (
    <View style={styles.flow}>
      <View style={styles.card}>
        <Pressable onPress={() => setShowProtocol((v) => !v)} style={styles.row} accessibilityRole="button" accessibilityState={{ expanded: showProtocol }}>
          <View style={styles.flex}>
            <Text style={font.h2}>{t('nx.signed')}</Text>
            <Text style={font.small}>{showProtocol ? t('nx.hideText') : t('nx.showText')}</Text>
          </View>
          <SyntheticBadge />
        </Pressable>
        {showProtocol ? <ProtocolView protocol={protocol} showHeader={false} /> : null}
      </View>
      <CareStepsReview protocol={protocol} />
      {pending ? <View style={styles.card}>
        <Text style={font.h2}>{t('nx.tryTitle')}</Text>
        <Text style={font.body}>{t('nx.try1')}</Text>
        <Text style={font.body}>{t('nx.try2')}</Text>
      </View> : null}
      {sent ? (
        <View style={styles.card}>
          <Text style={font.h2}>{t('nx.patientTitle')}</Text>
          <Text style={font.body}>{t('nx.patientText')}</Text>
          {failed ? <Text style={styles.error} accessibilityRole="alert">{failed}</Text> : null}
          {patientLogin ? <Button label={t('nx.asPatient')} busy={busy} onPress={() => void asPatient()} /> : null}
        </View>
      ) : null}
      <ChoiceChip label={t('nx.again')} selected={false} onPress={again} />
    </View>
  );
}

/** Тот же пример, что в шлюзе (gateway/src/care/demo-case.ts → DEMO_RECOMMENDATIONS). */
const DEMO_TEXT = 'Повторный приём терапевта через 2 недели с результатами анализов. Сдать общий анализ крови и общий анализ мочи в течение 5 дней. УЗИ органов брюшной полости натощак в течение 10 дней. Если боли в правом подреберье сохранятся, консультация хирурга. Консультация кардиолога при повышении давления выше 140/90. УЗИ почек с допплерографией сосудов почек. Соблюдать диету, продолжить ранее назначенную терапию.';

const useStyles = makeStyles(({ colors, font }) => StyleSheet.create({
  page: { padding: space.lg, gap: space.lg, paddingBottom: 60 },
  flow: { gap: space.lg },
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  chips: { flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' },
  hero: { backgroundColor: colors.journey, borderRadius: 24, padding: 20, gap: space.sm },
  kicker: { ...font.small, color: colors.journeyAccent, fontWeight: '700', letterSpacing: 1 },
  heroTitle: { ...font.title, color: colors.onJourney },
  heroText: { ...font.body, color: colors.onJourney },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  tile: { width: '48.5%', flexGrow: 1, backgroundColor: colors.surface, borderRadius: radius.md, padding: space.md, gap: 2 },
  tileTitle: { ...font.body, fontWeight: '700', color: colors.text },
  layerNum: { ...font.small, color: colors.primary, fontWeight: '700' },
  caption: { width: '100%' },
  heroChip: { borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 6, borderWidth: 1, borderColor: colors.journeyTrack },
  heroChipOn: { backgroundColor: colors.journeyAccent, borderColor: colors.journeyAccent },
  heroChipText: { ...font.small, color: colors.onJourney, fontWeight: '600' },
  heroChipTextOn: { color: colors.journey },
  heroButton: { marginTop: space.sm, backgroundColor: colors.onJourney, borderRadius: radius.md, paddingVertical: 14, alignItems: 'center' },
  heroButtonText: { ...font.body, fontWeight: '700', color: colors.journey },
  heroError: { ...font.small, color: colors.journeyAccent },
  pressed: { opacity: 0.85 },
  preview: { ...font.small, color: colors.textMuted, fontStyle: 'italic' },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg, gap: space.md },
  error: { ...font.small, color: colors.danger },
  input: { ...font.body, minHeight: 160, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, borderRadius: radius.md, padding: space.md, textAlignVertical: 'top' },
}));
