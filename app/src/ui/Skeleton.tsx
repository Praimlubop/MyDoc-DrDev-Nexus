/** Скелетоны загрузки: мягкая «дыхательная» пульсация вместо бегущего блика (дешевле для слабых телефонов). При «Уменьшении движения» — статичны. */
import { useEffect } from 'react';
import { View, type DimensionValue, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import { useI18n } from '../i18n';
import { useReducedMotion } from './Identity';
import { radius, space, useTheme } from './theme';

export function SkeletonBlock({ width = '100%', height = 16, round = 8, style }:
  { width?: DimensionValue; height?: number; round?: number; style?: StyleProp<ViewStyle> }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const k = useSharedValue(0);
  useEffect(() => {
    if (reduced) { k.value = 0; return; }
    k.value = withRepeat(withTiming(1, { duration: 900, easing: Easing.inOut(Easing.quad) }), -1, true);
  }, [reduced, k]);
  const pulse = useAnimatedStyle(() => ({ opacity: 1 - k.value * 0.45 }));
  return <Animated.View style={[{ width, height, borderRadius: round, backgroundColor: colors.border }, style, pulse]} />;
}

/** Каркас карточки списка: монограмма, две строки и пилюля. Используется вместо спиннера на главной и в каталоге. */
export function SkeletonCard() {
  const { colors, elevation } = useTheme();
  return (
    <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'center', padding: space.lg, borderRadius: radius.lg, backgroundColor: colors.surface, boxShadow: elevation.raised }}>
      <SkeletonBlock width={48} height={48} round={16} />
      <View style={{ flex: 1, gap: space.sm }}>
        <SkeletonBlock width="60%" height={16} />
        <SkeletonBlock width="85%" height={12} />
      </View>
    </View>
  );
}

export function SkeletonList({ rows = 3 }: { rows?: number }) {
  const { t } = useI18n();
  return (
    <View accessible accessibilityLabel={t('common.loadingA11y')} accessibilityState={{ busy: true }} style={{ gap: space.md }}>
      {Array.from({ length: rows }, (_, i) => <SkeletonCard key={i} />)}
    </View>
  );
}
