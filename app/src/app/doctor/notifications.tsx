/**
 * Уведомления врачу (ТЗ 5.11). Собирает шлюз из своих данных: пациент записался по шагу, шаг просрочен без записи,
 * черновик протокола не подписан. Push и рассылок нет: врач видит список в кабинете. Текст без медицинских сведений.
 */
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import type { AppNotification } from '../../../../contracts/api';
import { useDoctorNotifications } from '../../api/doctor';
import { RoleGate } from '../../auth/RoleGate';
import { useI18n } from '../../i18n';
import { dateTimeAlmatyL } from '../../i18n/dates';
import { SourceBadge } from '../../ui/SourceBadge';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { makeStyles, radius, space, useTheme } from '../../ui/theme';

export default function DoctorNotificationsScreen() {
  const { branchId } = useLocalSearchParams<{ branchId: string }>();
  return (
    <RoleGate role="doctor">
      <Notifications key={branchId} branchId={Number(branchId)} />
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
          data={q.data.data}
          keyExtractor={(n) => n.id}
          contentContainerStyle={styles.list}
          refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} />}
          ListHeaderComponent={
            <View style={styles.header}>
              <Text style={[font.small, styles.flex]}>{t('doctor.notes.hint')}</Text>
              <SourceBadge source="local" />
            </View>
          }
          ListEmptyComponent={<Empty text={t('doctor.notes.empty')} />}
          renderItem={({ item }) => <Row n={item} branchId={branchId} />}
        />
      )}
    </>
  );
}

function Row({ n, branchId }: { n: AppNotification; branchId: number }) {
  const { font } = useTheme();
  const styles = useStyles();
  const { locale } = useI18n();
  const alert = n.id.startsWith('step-overdue:');
  return (
    <Pressable style={({ pressed }) => [styles.card, alert && styles.alert, pressed && styles.pressed]} onPress={() => open(n.link, branchId)} accessibilityRole="button">
      <Text style={styles.title}>{n.title}</Text>
      <Text style={font.body}>{n.body}</Text>
      <Text style={font.small}>{dateTimeAlmatyL(n.createdAt, locale)}</Text>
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
