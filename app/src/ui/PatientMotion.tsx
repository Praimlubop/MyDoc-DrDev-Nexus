import { useEffect, useState, type ReactNode } from 'react';
import { Animated, View } from 'react-native';
import { useReducedMotion } from './Identity';
import { space, useTheme } from './theme';

function useTransition(target: number, native: boolean) {
  const reduced = useReducedMotion();
  const [value] = useState(() => new Animated.Value(target));
  useEffect(() => {
    if (reduced) { value.setValue(target); return; }
    const anim = Animated.timing(value, { toValue: target, duration: 190, useNativeDriver: native });
    anim.start();
    return () => anim.stop();
  }, [value, target, reduced, native]);
  return value;
}

export function Progress({ completed, total }: { completed: number; total: number }) {
  const { colors } = useTheme();
  const fraction = useTransition(total ? completed / total : 0, false);
  return <View accessible accessibilityRole="progressbar" accessibilityLabel="Выполненные шаги"
    accessibilityValue={{ min: 0, max: total, now: completed }}
    style={{ height: 6, backgroundColor: colors.journeyTrack, borderRadius: 4, overflow: 'hidden' }}>
    <Animated.View style={{ height: 6, backgroundColor: colors.journeyAccent,
      width: fraction.interpolate({inputRange:[0,1], outputRange:['0%','100%']}) }} />
  </View>;
}

export function Reveal({ children }: { children: ReactNode }) {
  const reduced = useReducedMotion();
  const [opacity] = useState(() => new Animated.Value(1));
  useEffect(() => {
    if (reduced) { opacity.setValue(1); return; }
    opacity.setValue(0.75);
    const anim = Animated.timing(opacity, {toValue:1, duration:170, useNativeDriver:true});
    anim.start();
    return () => anim.stop();
  }, [opacity, reduced]);
  return <Animated.View style={{ opacity, gap: space.md }}>{children}</Animated.View>;
}

export function Placeholder() {
  const { colors } = useTheme();
  return <View accessible accessibilityLabel="Загрузка данных" accessibilityState={{busy:true}}
    style={{backgroundColor:colors.surface,padding:space.lg,gap:space.md,borderRadius:20}}>
    {([48,88,65] as const).map(w => <View key={w} style={{width: `${w}%`, height:16, borderRadius:8, backgroundColor:colors.border}} />)}
  </View>;
}
