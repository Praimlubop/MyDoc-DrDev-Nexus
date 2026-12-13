import { NexusThreads } from '../../ui/CareEditorial';
/**
 * Nexus Intelligence — вход в разбор протокола для врача и экспертов.
 * Обычный путь: приём → протокол → «Подписать» → шаги для пациента. Здесь он объяснён и, при демо-входе,
 * доступен сразу: синтетический подписанный протокол создаётся заново для каждого эксперта и в MyDoc не уходит.
 */
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { Protocol } from '../../../../contracts/api';
import { demoLogin, useMe } from '../../api/auth';
import { ApiError } from '../../api/client';
import { useDemoCase, useDoctorBranches, useProtocolSteps } from '../../api/doctor';
import { RoleGate } from '../../auth/RoleGate';
import { CareStepsReview } from '../../features/doctor/CareStepsReview';
import { Button, ChoiceChip } from '../../ui/Controls';
import { ProtocolView } from '../../ui/ProtocolView';
import { DemoBadge } from '../../ui/SourceBadge';
import { Loading } from '../../ui/States';
import { makeStyles, radius, space, useTheme } from '../../ui/theme';

export default function NexusScreen() {
  return (
    <RoleGate role="doctor">
      <Nexus />
    </RoleGate>
  );
}

const LAYERS: { title: string; text: string }[] = [
  { title: 'Правила', text: 'Сроки, условия, сторона, длительность, нагрузка, контраст, кровоток. Если услуга из прайса не совпадает по параметрам, Nexus её не выбирает и пишет почему.' },
  { title: 'Память выбора', text: 'Вы заменили услугу — в следующий раз Nexus предложит вашу, с пометкой «по вашим прошлым решениям».' },
  { title: 'Поиск по смыслу', text: 'Модель BGE-M3 ищет услугу, когда правила не нашли. Работает только на синтетических данных тестового стенда.' },
  { title: 'Решает врач', text: 'Пациент видит шаг только после кнопки «Отправить». Диагнозы и лекарства Nexus не трогает.' },
];

function Nexus() {
  const { font } = useTheme();
  const styles = useStyles();
  const params = useLocalSearchParams<{ branchId?: string }>();
  const me = useMe();
  const branches = useDoctorBranches();
  const [picked, setPicked] = useState<number | null>(params.branchId ? Number(params.branchId) : null);
  const branchId = picked ?? branches.data?.data[0]?.branchId ?? null;
  const create = useDemoCase();
  const [protocol, setProtocol] = useState<Protocol | null>(null);
  const [text, setText] = useState(DEMO_TEXT);
  const demo = !!me.data?.data.auth?.demo;

  if (me.isPending) return <Loading />;
  const start = () => {
    if (!branchId) return;
    const own = text.trim() && text.trim() !== DEMO_TEXT ? text.trim() : undefined;
    create.mutate({ branchId, recommendations: own }, { onSuccess: (res) => setProtocol(res.data) });
  };
  const error = create.error instanceof ApiError ? create.error.message : create.error ? 'Не удалось создать случай. Проверьте связь и повторите.' : '';

  return (
    <ScrollView contentContainerStyle={styles.page} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled">
      <Stack.Screen options={{ title: 'Nexus' }} />
      <View style={styles.hero}>
        <NexusThreads />
        <Text style={styles.kicker}>NEXUS INTELLIGENCE</Text>
        <Text style={styles.heroTitle}>Рекомендации врача — в шаги пациента</Text>
        <Text style={styles.heroText}>
          Nexus читает раздел «Рекомендации» подписанного протокола и предлагает шаги: цитата из текста, срок, условие и услуга из прайса филиала.
          Пациент видит их в «Маршруте» и записывается в одно касание.
        </Text>
      </View>

      {!protocol ? (
        <View style={styles.layers}>
          {LAYERS.map((l, i) => (
            <View key={l.title} style={[styles.layer, i > 0 && styles.layerLine]}>
              <Text style={styles.layerNum}>{i + 1}</Text>
              <View style={styles.flex}>
                <Text style={font.h2}>{l.title}</Text>
                <Text style={font.small}>{l.text}</Text>
              </View>
            </View>
          ))}
        </View>
      ) : null}

      {demo ? (
        !protocol ? (
          <View style={styles.card}>
            <View style={styles.row}>
              <Text style={[font.h2, styles.flex]}>Демонстрационный приём</Text>
              <DemoBadge />
            </View>
            <Text style={font.body}>
              Синтетический протокол терапевта: семь рекомендаций, из них два условия, одна с параметром, которого нет в прайсе, и одна про лекарства.
            </Text>
            <Text style={font.small}>Создаётся заново для каждого проверяющего и хранится в шлюзе приложения. В MyDoc ничего не записывается.</Text>
            {(branches.data?.data.length ?? 0) > 1 ? (
              <View style={styles.chips}>
                {branches.data!.data.map((b) => (
                  <ChoiceChip key={`${b.tenantId}:${b.branchId}`} label={b.shortName || b.name} selected={b.branchId === branchId} onPress={() => setPicked(b.branchId)} />
                ))}
              </View>
            ) : null}
            <Text style={font.h2}>Рекомендации врача</Text>
            <Text style={font.small}>Можно изменить текст или написать свой: Nexus разберёт его по-настоящему. Только вымышленные данные, без имён и номеров.</Text>
            <TextInput
              value={text}
              onChangeText={setText}
              multiline
              maxLength={2000}
              accessibilityLabel="Текст рекомендаций для демонстрационного приёма"
              style={styles.input}
            />
            {text !== DEMO_TEXT ? <Button label="Вернуть пример" onPress={() => setText(DEMO_TEXT)} /> : null}
            {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}
            <Button label="Начать демонстрационный приём" busy={create.isPending} disabled={!branchId} onPress={start} />
          </View>
        ) : (
          <DemoCase protocol={protocol} again={() => { setProtocol(null); create.reset(); }} />
        )
      ) : (
        <View style={styles.card}>
          <Text style={font.h2}>Как запустить</Text>
          <Text style={font.body}>Откройте приём в расписании → «Протокол» → заполните «Рекомендации» → «Подписать». Nexus разберёт текст сразу после подписи.</Text>
          <Button label="Шаги пациентов и память выбора" onPress={() => router.push({ pathname: '/doctor/care', params: branchId ? { branchId: String(branchId) } : {} })} />
        </View>
      )}
    </ScrollView>
  );
}

function DemoCase({ protocol, again }: { protocol: Protocol; again: () => void }) {
  const { font } = useTheme();
  const styles = useStyles();
  const steps = useProtocolSteps(protocol.id);
  const sent = (steps.data?.data ?? []).some((s) => s.status === 'confirmed');
  const pending = (steps.data?.data ?? []).some((s) => s.status === 'suggested');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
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
      setFailed(e instanceof ApiError ? e.message : 'Не удалось войти. Повторите.');
      setBusy(false);
    }
  };
  return (
    <View style={styles.flow}>
      <View style={styles.card}>
        <View style={styles.row}>
          <Text style={[font.h2, styles.flex]}>Протокол подписан</Text>
          <DemoBadge />
        </View>
        <ProtocolView protocol={protocol} showHeader={false} />
      </View>
      <CareStepsReview protocol={protocol} />
      {pending ? <View style={styles.card}>
        <Text style={font.h2}>Что попробовать</Text>
        <Text style={font.body}>• Снимите отметку с шага или поменяйте срок — пациент получит только отмеченное.</Text>
        <Text style={font.body}>• В шаге «УЗИ почек» Nexus не выбрал услугу: в рекомендации допплер, в прайсе его нет. Нажмите «Другая услуга» и начните вводить название — поиск по смыслу покажет варианты и пометит несовместимые.</Text>
        <Text style={font.body}>• Замените услугу у любого шага и отправьте. Затем откройте новый случай: Nexus предложит вашу замену «по вашим прошлым решениям».</Text>
      </View> : null}
      {sent ? (
        <View style={styles.card}>
          <Text style={font.h2}>Шаги у пациента</Text>
          <Text style={font.body}>Войдите как демо-пациент: на главной — «Мой маршрут» с вашими шагами, цитатой врача и кнопкой записи. Условные шаги стоят отдельно.</Text>
          {failed ? <Text style={styles.error} accessibilityRole="alert">{failed}</Text> : null}
          <Button label="Посмотреть как пациент" busy={busy} onPress={() => void asPatient()} />
        </View>
      ) : null}
      <ChoiceChip label="Новый демонстрационный случай" selected={false} onPress={again} />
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
  layers: { backgroundColor: colors.surface, borderRadius: radius.lg, paddingHorizontal: space.lg },
  layer: { flexDirection: 'row', gap: space.md, paddingVertical: space.md, alignItems: 'flex-start' },
  layerLine: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  layerNum: { ...font.h2, color: colors.primary, width: 22 },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg, gap: space.md },
  error: { ...font.small, color: colors.danger },
  input: { ...font.body, minHeight: 160, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, borderRadius: radius.md, padding: space.md, textAlignVertical: 'top' },
}));
