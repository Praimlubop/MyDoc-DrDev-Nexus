/**
 * Nexus Liquid Dock — плавающая нижняя панель разделов.
 *
 * Поведение: нажатие на раздел; перетаскивание пальцем по панели — индикатор идёт за пальцем, при смене раздела
 * лёгкий тактильный отклик, после отпускания — упругая доводка до ближайшего раздела и переход. Индикатор
 * растягивается по ходу движения и возвращает форму после остановки.
 *
 * Материал: на iOS 26+ — системное стекло (expo-glass-effect, UIGlassEffect); на остальных — полупрозрачная
 * поверхность темы с бликом по верхней кромке, в вебе — размытие фона (backdrop-filter). Всё уже входит в сборку:
 * reanimated, gesture-handler и expo-glass-effect — зависимости expo-router, новых нативных модулей нет.
 *
 * Доступность: роль tablist/tab, подписи RU/KK, при «Уменьшении движения» — без пружин и растяжения.
 * Упрощённый режим пациента эту панель не использует: там непрозрачная сетка с крупным текстом.
 */
import { selectionAsync } from 'expo-haptics';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View, type LayoutChangeEvent, type ViewStyle } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon, useReducedMotion, type IconName } from './Identity';
import { useTheme } from './theme';

export type DockItem = { key: string; label: string; icon: IconName };

const HEIGHT = 64;
const INSET = 4;
const SPRING = { damping: 18, stiffness: 220, mass: 0.7 };
/** Высота, которую панель занимает над нижним краем: столько отступа нужно прокрутке, чтобы последний блок не прятался. */
export const DOCK_SPACE = HEIGHT + 28;

let glassChecked: boolean | undefined;
function nativeGlass() {
  if (glassChecked === undefined) {
    try {
      glassChecked = Platform.OS === 'ios' && isLiquidGlassAvailable();
    } catch {
      glassChecked = false;
    }
  }
  return glassChecked;
}

/** «#RRGGBB» → rgba с прозрачностью: полупрозрачная поверхность темы. */
function alpha(hex: string, a: number) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

export function LiquidDock({ items, active, onSelect }: { items: DockItem[]; active: string; onSelect: (key: string) => void }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const { bottom } = useSafeAreaInsets();
  const [width, setWidth] = useState(0);
  const cell = width > 0 ? (width - INSET * 2) / items.length : 0;
  const index = Math.max(0, items.findIndex((i) => i.key === active));
  const x = useSharedValue(0);
  const stretch = useSharedValue(1);
  const lift = useSharedValue(1);
  const [hover, setHover] = useState<number | null>(null);
  const last = useRef({ x: 0, t: 0, idx: index });

  // Индикатор едет к активному разделу при смене раздела извне (кнопки на экране, «Назад»).
  useEffect(() => {
    if (!cell || hover !== null) return;
    x.value = reduced ? withTiming(index * cell, { duration: 0 }) : withSpring(index * cell, SPRING);
  }, [index, cell, reduced, hover, x]);

  const indexAt = (px: number) => Math.max(0, Math.min(items.length - 1, Math.floor((px - INSET) / (cell || 1))));
  const tick = () => {
    if (!reduced) void selectionAsync().catch(() => {});
  };

  const pan = usePanGesture({
    // Только горизонтальное движение: вертикальный свайп по панели не перехватываем.
    activeOffsetX: [-8, 8],
    failOffsetY: [-14, 14],
    runOnJS: true,
    onActivate: (e) => {
      last.current = { x: e.x, t: Date.now(), idx: indexAt(e.x) };
      if (!reduced) lift.value = withSpring(1.06, SPRING);
    },
    onUpdate: (e) => {
      if (!cell) return;
      const target = Math.max(0, Math.min(width - INSET * 2 - cell, e.x - INSET - cell / 2));
      x.value = target;
      if (!reduced) {
        const now = Date.now();
        const v = Math.abs(e.x - last.current.x) / Math.max(1, now - last.current.t); // точек в мс
        stretch.value = withTiming(1 + Math.min(0.28, v * 0.22), { duration: 60 });
        last.current.x = e.x;
        last.current.t = now;
      }
      const idx = indexAt(e.x);
      if (idx !== last.current.idx) {
        last.current.idx = idx;
        tick();
      }
      setHover(idx);
    },
    onFinalize: () => {
      const idx = last.current.idx;
      stretch.value = reduced ? 1 : withSpring(1, SPRING);
      lift.value = reduced ? 1 : withSpring(1, SPRING);
      if (cell) x.value = reduced ? idx * cell : withSpring(idx * cell, SPRING);
      setHover(null);
      if (items[idx] && items[idx].key !== active) onSelect(items[idx].key);
    },
  });

  const indicator = useAnimatedStyle(() => ({
    // Растяжение по ходу движения с сохранением «объёма»: шире — значит чуть ниже.
    transform: [{ translateX: x.value }, { scaleX: stretch.value * lift.value }, { scaleY: lift.value / Math.sqrt(stretch.value) }],
  }));

  const onLayout = (e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width);
  const glass = nativeGlass();
  const shell: ViewStyle = {
    position: 'absolute', left: 16, right: 16, bottom: Math.max(bottom, 10) + 6, height: HEIGHT, borderRadius: HEIGHT / 2,
    overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: alpha('#FFFFFF', 0.75),
    boxShadow: `0 10px 30px ${alpha(colors.ink, 0.16)}, 0 2px 6px ${alpha(colors.ink, 0.08)}`,
    ...(glass ? {} : { backgroundColor: alpha(colors.surface, Platform.OS === 'web' ? 0.72 : 0.9) }),
    ...(Platform.OS === 'web' ? ({ backdropFilter: 'blur(22px) saturate(170%)', WebkitBackdropFilter: 'blur(22px) saturate(170%)' } as object) : {}),
  };
  const shown = hover ?? index;

  const content = (
    <View style={styles.row} onLayout={onLayout} role="tablist">
      {/* Блик по верхней кромке — признак материала, не декоративный градиент. */}
      {!glass && <View pointerEvents="none" style={[styles.sheen, { backgroundColor: alpha('#FFFFFF', 0.55) }]} />}
      {cell > 0 && (
        <Animated.View pointerEvents="none" style={[styles.indicator, { width: cell, backgroundColor: alpha(colors.tint, glass ? 0.7 : 0.95) }, indicator]}>
          <View style={[styles.indicatorEdge, { borderColor: alpha('#FFFFFF', 0.8) }]} />
        </Animated.View>
      )}
      {items.map((item, i) => {
        const selected = i === shown;
        const color = selected ? colors.primary : colors.textMuted;
        return (
          <Pressable
            key={item.key}
            role="tab"
            aria-label={item.label}
            aria-selected={item.key === active}
            onPress={() => {
              if (item.key === active) return;
              tick();
              onSelect(item.key);
            }}
            style={styles.cell}
          >
            <Icon name={item.icon} color={color} />
            <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={[styles.label, { color, fontWeight: selected ? '700' : '500' }]}>
              {item.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );

  return (
    <GestureDetector gesture={pan}>
      {glass ? (
        <GlassView style={shell} glassEffectStyle="regular" tintColor={alpha(colors.surface, 0.35)} isInteractive>
          {content}
        </GlassView>
      ) : (
        <View style={shell}>{content}</View>
      )}
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  row: { flex: 1, flexDirection: 'row', paddingHorizontal: INSET, alignItems: 'center' },
  sheen: { position: 'absolute', top: 0, left: 24, right: 24, height: 1 },
  indicator: { position: 'absolute', left: INSET, top: INSET, bottom: INSET, borderRadius: (HEIGHT - INSET * 2) / 2 },
  indicatorEdge: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, borderRadius: (HEIGHT - INSET * 2) / 2, borderTopWidth: StyleSheet.hairlineWidth },
  cell: { flex: 1, height: HEIGHT - INSET * 2, alignItems: 'center', justifyContent: 'center', gap: 2, paddingHorizontal: 2 },
  label: { fontSize: 11, letterSpacing: -0.1, textAlign: 'center' },
});
