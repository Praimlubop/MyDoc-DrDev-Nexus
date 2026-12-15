import { type ComponentRef, useCallback, useEffect, useRef, useState } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useReducedMotion } from '../../ui/Identity';
import { Button } from '../../ui/Controls';
import { useWindowDimensions, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { radius, space, makeStyles, useTheme } from '../../ui/theme';
import { Empty } from '../../ui/States';

import { useI18n } from '../../i18n';
import { dateYearL, fullDateL, monthShortL, monthYearL, weekdayHeads, weekdayShortL } from '../../i18n/dates';

type Props = {
  dates: string[]; current: string | null; times: string[]; time?: string;
  kind?: 'visits';
  pickDay: (day: string) => void; pickTime: (time: string) => void;
};

export function Calendar({ dates, current, times, time, pickDay, pickTime, kind }: Props) {
  const { colors, font } = useTheme();
  const { t, locale } = useI18n();
  const styles = useStyles();
  const full = (d: Date) => fullDateL(d.toISOString().slice(0, 10), locale);
  const [all, setAll] = useState(false);
  const { width, fontScale } = useWindowDimensions();
  const reduced = useReducedMotion();
  const strip = useRef<ComponentRef<typeof ScrollView>>(null);
  const positions = useRef(new Map<string, number>());
  const showSelection = useCallback(() => {
    if (!current) return;
    const x = positions.current.get(current);
    if (x !== undefined) strip.current?.scrollTo({ x: Math.max(0, x - 80), animated: !reduced });
  }, [current, reduced]);
  useEffect(showSelection, [showSelection]);
  const days = [...new Set(dates)].sort();
  if (!days.length) return <Empty text={t('booking.noDates')} />;
  const periods = [
    { title: t('booking.morning'), items: times.filter(x => x < '12:00') },
    { title: t('booking.afternoon'), items: times.filter(x => x >= '12:00' && x < '17:00') },
    { title: t('booking.evening'), items: times.filter(x => x >= '17:00') },
  ];
  return <View style={styles.list}>
    {days.length > 0 && <>
      <Pressable accessibilityRole="button" accessibilityLabel={current && days.includes(current) ? full(new Date(current + 'T00:00:00Z')) + '. ' + t('booking.showCalendar') : t('booking.showCalendar')}
        onPress={() => setAll(true)} style={({pressed}) => [styles.allDates, pressed && styles.pressed]}>
        <Text style={{ ...font.body, fontWeight: '600', flexShrink: 1 }}>{current && days.includes(current) ? dateYearL(current, locale) : kind === 'visits' ? t('booking.allVisits') : t('booking.pickDay')}</Text>
        <Text style={{ ...font.small, fontWeight: '700', color: colors.primary }}>{t('booking.allDates')}</Text>
      </Pressable>
      <Modal visible={all} animationType={reduced ? 'none' : 'slide'} onRequestClose={() => setAll(false)}>
        <SafeAreaView style={{ flex: 1, padding: space.lg, gap: space.md, backgroundColor: colors.bg }}>
          <Text accessibilityRole="header" style={font.title}>{kind === 'visits' ? t('booking.visitsCalendar') : t('booking.availableDates')}</Text>
          <ScrollView contentContainerStyle={{ gap: space.sm }}>
            {width >= 340 && fontScale <= 1.35 ? [...new Set(days.map(d => d.slice(0,7)))].map(key =>
              <Month key={key} monthKey={key} days={days} current={current} select={d => { setAll(false); pickDay(d); }} />)
              : days.map(d => <Pressable key={d} accessibilityRole="button" accessibilityState={{ selected: current === d }}
              onPress={() => { setAll(false); pickDay(d); }}
              style={({pressed}) => [styles.day, current === d && styles.selected, pressed && styles.pressed]}>
              <Text style={{ ...font.body, paddingVertical: space.sm, color: current === d ? colors.surface : colors.text }}>
                {full(new Date(d + 'T00:00:00Z'))}
              </Text>
            </Pressable>)}
          </ScrollView>
          <Button label={t('common.close')} onPress={() => setAll(false)} />
        </SafeAreaView>
      </Modal>
    </>}
    <ScrollView ref={strip} onContentSizeChange={showSelection} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
      {days.map(day => {
        const selected = day === current;
        const d = new Date(day + 'T00:00:00Z');
        const color = selected ? colors.surface : colors.text;
        return <Pressable key={day} onLayout={event => {
            positions.current.set(day, event.nativeEvent.layout.x);
            if (selected) showSelection();
          }} accessibilityRole="button" accessibilityLabel={full(d)}
          accessibilityState={{ selected }} onPress={() => pickDay(day)}
          style={({ pressed }) => [styles.day, selected && styles.selected, pressed && styles.pressed]}>
          <Text style={{ ...font.small, color }}>{weekdayShortL(day, locale)}</Text>
          <Text style={{ ...font.title, color }}>{d.getUTCDate()}</Text>
          <Text style={{ ...font.small, color }}>{monthShortL(day, locale)}</Text>
        </Pressable>;
      })}
    </ScrollView>
    {kind !== 'visits' && <Text style={font.small}>{t('booking.clinicTime')}</Text>}
    {kind !== 'visits' && !times.length && <Text accessibilityLiveRegion="polite" style={font.body}>{t('booking.noSlots')}</Text>}
    {periods.map(({title,items}) => items.length ? <View style={{ gap: space.sm }} key={title}>
      <Text style={font.h2}>{title}</Text>
      <View style={[styles.row, { flexWrap: 'wrap' }]}>
        {items.map(t => <Pressable key={t} accessibilityRole="button" accessibilityLabel={t}
          accessibilityState={{ selected: t === time }} onPress={() => pickTime(t)}
          style={({pressed}) => [styles.slot, time === t && styles.selected, pressed && styles.pressed]}>
          <Text style={{ ...font.body, fontWeight:'600', color: t === time ? colors.surface : colors.primary }}>{t}</Text>
        </Pressable>)}
      </View>
    </View> : null)}
  </View>;
}
function Month({ monthKey, days, current, select }: {
  monthKey: string; days: string[]; current: string | null; select: (day: string) => void;
}) {
  const { colors, font } = useTheme();
  const styles = useStyles();
  const { locale } = useI18n();
  const first = new Date(monthKey + '-01T00:00:00Z');
  const offset = (first.getUTCDay() + 6) % 7;
  const count = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth()+1, 0)).getUTCDate();
  const heading = monthYearL(monthKey, locale);
  const full = (d: Date) => fullDateL(d.toISOString().slice(0, 10), locale);
  return <View style={{gap:space.sm}}>
    <Text accessibilityRole="header" style={font.h2}>{heading}</Text>
    <View style={{flexDirection:'row'}}>
      {weekdayHeads(locale).map(d => <Text key={d} style={{...font.small,flex:1,textAlign:'center'}}>{d}</Text>)}
    </View>
    {Array.from({length:Math.ceil((offset + count)/7)},(_,week) => <View key={week} style={{flexDirection:'row'}}>
      {Array.from({length:7},(_,i) => {
        const n = week*7 + i - offset + 1;
        const day = monthKey + '-' + String(n).padStart(2,'0');
        const selected = current === day;
        if (n < 1 || n > count) return <View key={i} style={{flex:1}} />;
        return days.includes(day) ?
          <Pressable key={day} accessibilityRole="button" accessibilityLabel={full(new Date(day+'T00:00:00Z'))}
            accessibilityState={{selected}} onPress={() => select(day)}
            style={({pressed}) => [styles.cell, {backgroundColor:colors.tint},selected && styles.selected,pressed && styles.pressed]}>
            <Text style={{...font.body,fontWeight:'700',color:selected ? colors.surface : colors.primary}}>{n}</Text>
          </Pressable> :
          <View key={day} style={styles.cell} accessible={false} importantForAccessibility="no-hide-descendants">
            <Text style={{...font.small,color:colors.textMuted}}>{n}</Text>
          </View>;
      })}
    </View>)}
  </View>;
}

const useStyles = makeStyles(({ colors, elevation }) => StyleSheet.create({
  cell: {flex:1,minHeight:46,alignItems:'center',justifyContent:'center',borderRadius:14},
  list: { gap:space.sm },
  allDates: { flexDirection: 'row', alignItems: 'center', minHeight: 44, justifyContent: 'space-between', gap: space.sm },
  row: { flexDirection:'row', gap:space.sm },
  day: { minWidth:68, paddingHorizontal:10, paddingVertical:12, borderRadius:radius.lg, backgroundColor:colors.surface, alignItems:'center',
    boxShadow: elevation.raised },
  slot: { minHeight:48, minWidth:76, padding:10, borderRadius:radius.pill, backgroundColor:colors.tint,
    justifyContent:'center', alignItems:'center', borderWidth:1, borderColor:colors.tint },
  selected: { backgroundColor: colors.primary, borderColor:colors.primary, boxShadow: 'none' },
  pressed: { opacity:0.65 },
}));
