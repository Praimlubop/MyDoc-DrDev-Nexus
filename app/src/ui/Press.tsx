/**
 * Нажимаемая поверхность с упругим откликом: при касании слегка «вдавливается» (масштаб 0,97), при отпускании возвращается
 * пружиной. При «Уменьшении движения» масштаб не меняется, остаётся только затемнение. Заменяет Pressable там, где нужен
 * премиальный отклик; доступность (роль, подпись, состояние) задаёт вызывающий код как у обычного Pressable.
 */
import { Pressable, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { useReducedMotion } from './Identity';
import { motion } from './theme';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

export function Press({ style, scale = motion.pressScale, onPressIn, onPressOut, disabled, ...rest }:
  Omit<PressableProps, 'style'> & { style?: StyleProp<ViewStyle>; scale?: number }) {
  const reduced = useReducedMotion();
  const k = useSharedValue(1);
  const animated = useAnimatedStyle(() => ({ transform: [{ scale: k.value }] }));
  return (
    <AnimatedPressable
      {...rest}
      disabled={disabled}
      onPressIn={(e) => { if (!reduced) k.value = withSpring(scale, motion.press); onPressIn?.(e); }}
      onPressOut={(e) => { k.value = reduced ? 1 : withSpring(1, motion.press); onPressOut?.(e); }}
      style={[style, reduced ? null : animated]}
    />
  );
}
