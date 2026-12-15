/**
 * Уведомления врачу (ТЗ 5.11). Собирает шлюз из своих данных: пациент записался по шагу, шаг просрочен без записи,
 * черновик протокола не подписан. Push и рассылок нет: врач видит список в кабинете. Текст без медицинских сведений.
 */
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import type { AppNotification } from '../../../../contracts/api';
import { useDoctorNotifications } from '../../api/doctor';
import { DoctorShell } from '../../features/doctor/DoctorDock';
import { RoleGate } from '../../auth/RoleGate';
import { useI18n } from '../../i18n';
import type { Locale } from '../../i18n';
import { stampAlmatyL } from '../../i18n/dates';
import { SourceBadge } from '../../ui/SourceBadge';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { makeStyles, radius, space, useTheme } from '../../ui/theme';

export default function DoctorNotificationsScreen() {
  const { branchId } = useLocalSearchParams<{ branchId: string }>();
  return (
    <RoleGate role="doctor">
      <DoctorShell active="notes" branchId={Number(branchId) || null}>
        <Notifications key={branchId} branchId={Number(branchId)} />
      </DoctorShell>
    </RoleGate>
  );
}

/** Переход по внутренней ссылке шлюза. Неизвестные ссылки игнорируем. */
function open(link: string | undefined, branchId: number) {
  if (link === 'mydoc://doctor/care') return router.push({ pathname: '/doctor/care', params: { branchId: String(branchId) } });
  const protocol = link?.match(/^mydoc:\/\/doctor\/protocol\/(\d+)$/);
  if (protocol) return router.push({ pathname: '/doctor/protocol/[id]', params: { id: protocol[1], branchId: String(branchId) } });
}

function Notifications({ branchId }: { branchId: number }) {
  const { font } = useTheme();
  const { t } = useI18n();
  const styles = useStyles();
  const q = useDoctorNotifications(branchId);
  return (
    <>
      <Stack.Screen options={{ title: t('doctor.notifications') }} />
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <FlatList
          data={groupNotes(q.data.data)}
          keyExtractor={(n) => n.n.id}
          contentContainerStyle={styles.list}
          refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} />}
          ListHeaderComponent={
            <View style={styles.header}>
              <Text style={[font.small, styles.flex]}>{t('doctor.notes.hint')}</Text>
              <SourceBadge source="local" />
            </View>
          }
          ListEmptyComponent={<Empty text={t('doctor.notes.empty')} />}
          renderItem={({ item }) => <Row item={item} branchId={branchId} />}
        />
      )}
    </>
  );
}

/** Карточка списка: одно уведомление или свёрнутая группа однотипных по одному пациенту. */
interface Item { n: AppNotification; count: number; dates: string[]; name: string }

type Kind = 'lost' | 'noshow' | 'condition' | 'booked' | 'overdue' | 'draft';

const EVENT_KIND: Record<NonNullable<AppNotification['event']>['type'], Kind> = {
  step_cancelled: 'lost', step_no_show: 'noshow', step_condition: 'condition',
  step_booked: 'booked', step_overdue: 'overdue', draft_unsigned: 'draft',
};

/**
 * Вид уведомления: по структуре события от шлюза. Запасной путь для старого шлюза без event — префикс id
 * (у «не пришёл» и «отменена» общий префикс, тогда различаем по заголовку шлюза).
 */
function kindOf(n: AppNotification): Kind | null {
  if (n.event) return EVENT_KIND[n.event.type] ?? null;
  if (n.id.startsWith('step-lost:')) return /не пришёл/.test(n.title) ? 'noshow' : 'lost';
  if (n.id.startsWith('step-condition:')) return 'condition';
  if (n.id.startsWith('step-booked:')) return 'booked';
  if (n.id.startsWith('step-overdue:')) return 'overdue';
  if (n.id.startsWith('draft:')) return 'draft';
  return null;
}

const nameOf = (n: AppNotification) => n.event?.patientName ?? n.body.split(' · ')[0] ?? '';
const dateOf = (n: AppNotification) => n.event?.date ?? n.body.match(/(\d{2}\.\d{2})/)?.[1] ?? '';
const timeOf = (n: AppNotification) => n.event?.time ?? n.body.match(/(\d{2}:\d{2})/)?.[1] ?? '';
const lateOf = (n: AppNotification) => n.event ? !!n.event.late : /срок прошёл/.test(n.body);

/** Несколько отмен или неявок одного пациента сворачиваем в одну карточку со списком дат. */
function groupNotes(list: AppNotification[]): Item[] {
  const out: Item[] = [];
  const open = new Map<string, Item>();
  for (const n of list) {
    const k = kindOf(n);
    if (k === 'lost' || k === 'noshow') {
      const key = k + '|' + nameOf(n);
      const g = open.get(key);
      if (g) { g.count += 1; g.dates.push(dateOf(n)); continue; }
      const item: Item = { n, count: 1, dates: [dateOf(n)], name: nameOf(n) };
      open.set(key, item);
      out.push(item);
    } else out.push({ n, count: 1, dates: [], name: '' });
  }
  return out;
}

/** ДД.ММ по возрастанию, без повторов (две отмены на один день — одна дата). Год шлюз не передаёт: в пределах окна шагов его хватает. */
const sortedDates = (list: string[]) =>
  [...new Set(list.filter(Boolean))].sort((a, b) => a.split('.').reverse().join('').localeCompare(b.split('.').reverse().join('')));

const titleKey = { lost: 'dd.n.lost', noshow: 'dd.n.noshow', condition: 'dd.n.condition', booked: 'dd.n.booked', overdue: 'dd.n.overdue', draft: 'dd.n.draft' } as const;

/** Время по Алматы: «Сегодня, 08:51», «Вчера, 22:25», «14 декабря, 22:25». */
function stamp(iso: string, lang: Locale): string {
  return stampAlmatyL(iso, lang);
}

function Row({ item, branchId }: { item: Item; branchId: number }) {
  const { font, colors } = useTheme();
  const styles = useStyles();
  const { locale, t } = useI18n();
  const { n } = item;
  const kind = kindOf(n);
  const alert = n.id.startsWith('step-overdue:');
  // Заголовок и текст на языке интерфейса; неизвестный вид показываем как прислал шлюз.
  let title = n.title;
  let body = n.body;
  if (kind) {
    const name = nameOf(n);
    const date = dateOf(n);
    if (item.count > 1 && (kind === 'lost' || kind === 'noshow')) {
      title = t(kind === 'lost' ? 'dd.n.lostMany' : 'dd.n.noshowMany', { n: item.count });
      body = item.name;
    } else if (locale === 'kk') {
      title = t(titleKey[kind]);
      if (kind === 'lost' || kind === 'noshow') body = t('dd.n.bodyLost', { name, date, late: lateOf(n) ? t('dd.n.late') : '' });
      else if (kind === 'condition') body = t('dd.n.bodyCondition', { name });
      else if (kind === 'booked') body = t('dd.n.bodyBooked', { name, date, time: timeOf(n) });
      else if (kind === 'overdue') body = t('dd.n.bodyOverdue', { name, date });
      else body = t('dd.n.bodyDraft', { name, date });
    } else title = t(titleKey[kind]);
  }
  const stripe = kind === "lost" || kind === "noshow" || kind === "overdue" ? colors.warning : kind === "booked" ? colors.success : kind === "condition" ? colors.primary : colors.textMuted;
  return (
    <Pressable style={({ pressed }) => [styles.card, { borderLeftWidth: 4, borderLeftColor: stripe }, alert && styles.alert, pressed && styles.pressed]} onPress={() => open(n.link, branchId)} accessibilityRole="button">
      <Text style={styles.title}>{title}</Text>
      <Text style={font.body}>{body}</Text>
      {item.count > 1 ? <Text style={font.small}>{t('dd.n.dates', { list: sortedDates(item.dates).join(', ') })}</Text> : null}
      <Text style={font.small}>{stamp(n.createdAt, locale)}</Text>
    </Pressable>
  );
}

const useStyles = makeStyles(({ colors }) => StyleSheet.create({
  flex: { flex: 1 },
  list: { padding: space.lg, gap: space.md, flexGrow: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.xs },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg, gap: 4, borderWidth: 1, borderColor: colors.border },
  alert: { borderColor: colors.warning },
  title: { fontSize: 16, fontWeight: '600', color: colors.text },
  pressed: { opacity: 0.8 },
}));
