/**
 * Панель разделов врача: непрозрачная, закреплена внизу, без стекла, растяжения и перетаскивания.
 * Врач работает одной рукой и листает списки: цель нажатия не меньше 56 pt, подписи всегда видны.
 *
 * Счётчики берутся только из кэша запросов (enabled: false): панель сама ничего не запрашивает у шлюза и MyDoc.
 * Кэш наполняют сами экраны: главная врача загружает расписание на сегодня, шаги и уведомления.
 *  - Приёмы: неотменённые приёмы сегодня, которые ещё не завершены;
 *  - Шаги: пациенты, которым нужно внимание (care-gaps);
 *  - Уведомления: все уведомления шлюза (отметки «прочитано» в шлюзе нет, поэтому это не «непрочитанные»);
 *  - Nexus: счётчика нет, раздел — вход в разбор протокола.
 */
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { AppNotification, Appointment, CareGapRow } from '../../../../contracts/api';
import { api } from '../../api/client';
import { dk, useDoctorBranches } from '../../api/doctor';
import { useI18n } from '../../i18n';
import type { Key } from '../../i18n/ru';
import { todayAlmaty } from '../../ui/format';
import { Icon } from '../../ui/Identity';
import { makeStyles, radius, space, useTheme } from '../../ui/theme';

export type DoctorSection = 'visits' | 'nexus' | 'steps' | 'notes';

const SECTIONS: { key: DoctorSection; label: Key; path: '/doctor' | '/doctor/nexus' | '/doctor/care' | '/doctor/notifications' }[] = [
  { key: 'visits', label: 'dd.tab.visits', path: '/doctor' },
  { key: 'nexus', label: 'dd.tab.nexus', path: '/doctor/nexus' },
  { key: 'steps', label: 'dd.tab.steps', path: '/doctor/care' },
  { key: 'notes', label: 'dd.tab.notes', path: '/doctor/notifications' },
];

/**
 * Счётчики из кэша. Ничего не запрашивает сама: enabled=false.
 * queryFn указана намеренно: TanStack Query берёт опции запроса у последнего подключённого наблюдателя,
 * и без неё следующий refetch этих ключей на экранах врача падал бы с «No queryFn was passed».
 */
function useDockCounts(branchId: number | null) {
  const id = branchId ?? 0;
  const date = todayAlmaty();
  const today = useQuery({ queryKey: dk.schedule(id, date), enabled: false,
    queryFn: () => api.get<Appointment[]>(`/doctor/schedule?branchId=${id}&date=${date}`) });
  const gaps = useQuery({ queryKey: dk.gaps(id), enabled: false,
    queryFn: () => api.get<CareGapRow[]>(`/doctor/care-gaps?branchId=${id}`) });
  const notes = useQuery({ queryKey: dk.notifications(id), enabled: false,
    queryFn: () => api.get<AppNotification[]>(`/doctor/notifications?branchId=${id}`) });
  const left = today.data?.data.filter((a) => a.status !== 'cancelled' && a.visitState !== 'completed').length;
  return {
    visits: left,
    steps: gaps.isError ? ('error' as const) : gaps.data?.data.length,
    notes: notes.isError ? ('error' as const) : notes.data?.data.length,
  };
}

function go(from: DoctorSection, to: DoctorSection, branchId: number | null) {
  if (from === to) return;
  const target = SECTIONS.find((s) => s.key === to)!;
  const params = branchId ? { branchId: String(branchId) } : undefined;
  // Глубина стека не больше двух: «Назад» всегда ведёт к расписанию.
  if (to === 'visits') return router.dismissTo({ pathname: target.path, params });
  if (from === 'visits') return router.push({ pathname: target.path, params });
  return router.replace({ pathname: target.path, params });
}

export function DoctorDock({ active, branchId }: { active: DoctorSection; branchId: number | null }) {
  const { colors } = useTheme();
  const styles = useStyles();
  const { t } = useI18n();
  const { bottom } = useSafeAreaInsets();
  const counts = useDockCounts(branchId);

  return (
    <View style={[styles.bar, { paddingBottom: Math.max(bottom, space.sm) }]} role="tablist" accessibilityLabel={t('dd.nav')}>
      {SECTIONS.map((s) => {
        const selected = s.key === active;
        const color = selected ? colors.primary : colors.textMuted;
        const count = counts[s.key as 'visits' | 'steps' | 'notes'] as number | 'error' | undefined;
        const label = t(s.label);
        const hint =
          count === 'error'
            ? t('dd.badge.error')
            : typeof count === 'number' && count > 0
              ? t(s.key === 'visits' ? 'dd.badge.visits' : s.key === 'steps' ? 'dd.badge.steps' : 'dd.badge.notes', { n: count })
              : '';
        return (
          <Pressable
            key={s.key}
            role="tab"
            aria-selected={selected}
            accessibilityLabel={hint ? `${label}, ${hint}` : label}
            onPress={() => go(active, s.key, branchId)}
            style={({ pressed }) => [styles.cell, pressed && styles.pressed]}
          >
            <View style={[styles.mark, selected && styles.markOn]} />
            <View style={styles.iconBox}>
              <SectionIcon section={s.key} color={color} />
              {count === 'error' ? (
                <Text style={[styles.badge, styles.badgeAlert]}>!</Text>
              ) : typeof count === 'number' && count > 0 ? (
                <Text style={[styles.badge, s.key === 'steps' && styles.badgeAlert]}>{count > 99 ? '99+' : count}</Text>
              ) : null}
            </View>
            <Text numberOfLines={1} style={[styles.label, { color, fontWeight: selected ? '700' : '600' }]}>
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Экран врача с панелью: содержимое занимает остаток высоты, панель не перекрывает список. */
export function DoctorShell({ active, branchId, children }: { active: DoctorSection; branchId?: number | null; children: ReactNode }) {
  const branches = useDoctorBranches();
  const id = branchId ?? branches.data?.data[0]?.branchId ?? null;
  return (
    <View style={shell.root}>
      <View style={shell.body}>{children}</View>
      <DoctorDock active={active} branchId={id} />
    </View>
  );
}

const shell = StyleSheet.create({ root: { flex: 1 }, body: { flex: 1 } });

/** Значки раздела: календарь и маршрут — общие, «Nexus» (искра) и колокольчик нарисованы здесь. */
function SectionIcon({ section, color }: { section: DoctorSection; color: string }) {
  if (section === 'visits') return <Icon name="Записи" color={color} />;
  if (section === 'steps') return <Icon name="Маршрут" color={color} />;
  const bar = (left: number, top: number, width: number, height: number, r: number, angle = 0) => (
    <View style={{ position: 'absolute', left, top, width, height, borderRadius: r, backgroundColor: color, transform: [{ rotate: `${angle}deg` }] }} />
  );
  return (
    <View accessible={false} importantForAccessibility="no-hide-descendants" style={{ width: 24, height: 24 }}>
      {section === 'nexus' ? (
        <>
          {bar(11, 1, 2, 22, 1)}
          {bar(1, 11, 22, 2, 1)}
          {bar(11, 4, 2, 16, 1, 45)}
          {bar(11, 4, 2, 16, 1, -45)}
        </>
      ) : (
        <>
          <View style={{ position: 'absolute', left: 4, top: 3, width: 16, height: 14, borderTopLeftRadius: 8, borderTopRightRadius: 8, borderBottomLeftRadius: 2, borderBottomRightRadius: 2, borderWidth: 2, borderColor: color }} />
          {bar(2, 17, 20, 2, 1)}
          {bar(9, 20, 6, 3, 2)}
        </>
      )}
    </View>
  );
}

const useStyles = makeStyles(({ colors }) =>
  StyleSheet.create({
    bar: { flexDirection: 'row', backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border, paddingHorizontal: space.sm, paddingTop: 0 },
    cell: { flex: 1, minHeight: 56, alignItems: 'center', justifyContent: 'center', gap: 2, paddingTop: space.xs, borderRadius: radius.sm },
    pressed: { backgroundColor: colors.tint },
    mark: { position: 'absolute', top: 0, width: 28, height: 3, borderBottomLeftRadius: 3, borderBottomRightRadius: 3, backgroundColor: 'transparent' },
    markOn: { backgroundColor: colors.primary },
    iconBox: { width: 24, height: 24 },
    label: { fontSize: 12, letterSpacing: 0 },
    badge: {
      position: 'absolute', top: -7, right: -14, minWidth: 18, height: 18, lineHeight: 18, paddingHorizontal: 4, textAlign: 'center', fontSize: 11, fontWeight: '700',
      color: colors.primaryText, backgroundColor: colors.primary, borderRadius: radius.pill, overflow: 'hidden',
    },
    badgeAlert: { backgroundColor: colors.warning },
  }),
);
