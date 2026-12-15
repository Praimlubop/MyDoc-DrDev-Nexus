import { useEffect, useState } from 'react';
import { selectionAsync } from 'expo-haptics';
import { useReducedMotion } from './Identity';
import { Animated, Pressable, Text, View } from 'react-native';
import { useI18n } from '../i18n';
import { useAppearance } from './ThemeProvider';
import { themes, useTheme } from './theme';

export function ThemeSwitch() {
  const { t } = useI18n();
  const { choose } = useAppearance();
  const { id, colors } = useTheme();
  const reduced = useReducedMotion();
  const index = themes.findIndex(t => t.id === id);
  const [position] = useState(() => new Animated.Value(index * 44));
  useEffect(() => {
    if (reduced) { position.setValue(index * 44); return; }
    const transition = Animated.spring(position, {
      toValue:index*44, stiffness:440, damping:36, mass:0.65, useNativeDriver:true,
    });
    transition.start();
    return () => transition.stop();
  }, [position,index,reduced]);
  return <View accessibilityRole="radiogroup" accessibilityLabel={t('common.themeA11y')}
    style={{ flexDirection:'row', alignItems:'center', minHeight:44 }}>
    <View pointerEvents="none" style={{position:'absolute',left:0,right:0,top:4,bottom:4,
      borderRadius:22,backgroundColor:colors.segment}} />
    <Animated.View pointerEvents="none" style={{position:'absolute',left:3,width:38,height:30,
      backgroundColor:colors.surface,borderRadius:18,transform:[{translateX:position}],
      boxShadow:'0 1px 4px rgba(20,24,31,0.17), 0 0 1px rgba(20,24,31,0.12)'}} />
    {themes.map(t => {
      const active = id === t.id;
      return <Pressable key={t.id} accessibilityRole="radio" accessibilityLabel={t.name}
        accessibilityState={{checked:active}} onPress={() => { choose(t.id); if (!active && !reduced) void selectionAsync().catch(() => {}); }}
        style={({pressed}) => ({width:44,height:44,alignItems:'center',justifyContent:'center',opacity:pressed ? 0.65 : 1})}>
        <View style={{width:active ? 21 : 16,height:active ? 21 : 16,borderRadius:16,
          alignItems:'center',justifyContent:'center',backgroundColor:t.colors.primary}}>
          {active && <Text allowFontScaling={false} style={{fontSize:14,fontWeight:'700',color:t.colors.primaryText}}>✓</Text>}
        </View>
      </Pressable>;
    })}
  </View>;
}
