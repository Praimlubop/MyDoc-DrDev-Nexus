import { type ComponentRef, useCallback, useEffect, useRef, useState } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useReducedMotion } from '../../ui/Identity';
import { Button } from '../../ui/Controls';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { colors, font, radius, space } from '../../ui/theme';
import { Empty } from '../../ui/States';

const weekday = new Intl.DateTimeFormat('ru-RU',{ weekday:'short', timeZone:'UTC' });
const month = new Intl.DateTimeFormat('ru-RU',{ month:'short', timeZone:'UTC' });
const full = new Intl.DateTimeFormat('ru-RU',{ weekday:'long', day:'numeric', month:'long', year:'numeric', timeZone:'UTC' });

type Props = {
  dates: string[]; current: string | null; times: string[]; time?: string;
  pickDay: (day: string) => void; pickTime: (time: string) => void;
};

export function Calendar({ dates, current, times, time, pickDay, pickTime }: Props) {
  const [all, setAll] = useState(false);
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
  if (!days.length) return <Empty text="Нет доступных дат. Попробуйте другого врача или обратитесь в клинику." />;
  const periods = [
    { title: 'Утро', items: times.filter(t => t < '12:00') },
    { title: 'День', items: times.filter(t => t >= '12:00' && t < '17:00') },
    { title: 'Вечер', items: times.filter(t => t >= '17:00') },
  ];
  return <View style={styles.list}>
    {days.length > 4 && <>
      <Pressable accessibilityRole="button" accessibilityLabel="Показать все доступные даты"
        onPress={() => setAll(true)} style={({pressed}) => [styles.allDates, pressed && styles.pressed]}>
        <Text style={{ ...font.body, fontWeight: '600', flexShrink: 1 }}>{current && days.includes(current) ? full.format(new Date(current + 'T00:00:00Z')) : 'Выберите день'}</Text>
        <Text style={{ ...font.small, fontWeight: '700', color: colors.primary }}>Все даты</Text>
      </Pressable>
      <Modal visible={all} animationType={reduced ? 'none' : 'slide'} onRequestClose={() => setAll(false)}>
        <SafeAreaView style={{ flex: 1, padding: space.lg, gap: space.md, backgroundColor: colors.bg }}>
          <Text accessibilityRole="header" style={font.title}>Доступные даты</Text>
          <ScrollView contentContainerStyle={{ gap: space.sm }}>
            {days.map(d => <Pressable key={d} accessibilityRole="button" accessibilityState={{ selected: current === d }}
              onPress={() => { setAll(false); pickDay(d); }}
              style={({pressed}) => [styles.day, current === d && styles.selected, pressed && styles.pressed]}>
              <Text style={{ ...font.body, paddingVertical: space.sm, color: current === d ? colors.surface : colors.text }}>
                {full.format(new Date(d + 'T00:00:00Z'))}
              </Text>
            </Pressable>)}
          </ScrollView>
          <Button label="Закрыть" onPress={() => setAll(false)} />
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
          }} accessibilityRole="button" accessibilityLabel={full.format(d)}
          accessibilityState={{ selected }} onPress={() => pickDay(day)}
          style={({ pressed }) => [styles.day, selected && styles.selected, pressed && styles.pressed]}>
          <Text style={{ ...font.small, color }}>{weekday.format(d)}</Text>
          <Text style={{ ...font.title, color }}>{d.getUTCDate()}</Text>
          <Text style={{ ...font.small, color }}>{month.format(d)}</Text>
        </Pressable>;
      })}
    </ScrollView>
    <Text style={font.small}>Время клиники · Алматы (UTC+5)</Text>
    {!times.length && <Text accessibilityLiveRegion="polite" style={font.body}>На эту дату нет свободных мест. Выберите другой день или врача.</Text>}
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
const styles = StyleSheet.create({
  list: { gap:space.sm },
  allDates: { flexDirection: 'row', alignItems: 'center', minHeight: 44, justifyContent: 'space-between', gap: space.sm },
  row: { flexDirection:'row', gap:space.sm },
  day: { minWidth:64, padding:10, borderRadius:radius.lg, backgroundColor:colors.surface, alignItems:'center',
    borderWidth:1, borderColor:colors.border },
  slot: { minHeight:48, minWidth:72, padding:10, borderRadius:radius.md, backgroundColor:colors.tint,
    justifyContent:'center', alignItems:'center', borderWidth:1, borderColor:colors.tint },
  selected: { backgroundColor: colors.primary, borderColor:colors.primary },
  pressed: { opacity:0.65 },
});
