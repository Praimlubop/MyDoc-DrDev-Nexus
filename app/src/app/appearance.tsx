import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from '../ui/Identity';
import { useAppearance } from '../ui/ThemeProvider';
import { themes, useTheme, type Theme } from '../ui/theme';

function Preview({ theme }: { theme: Theme }) {
  const { colors: c, font } = theme;
  const selected = useTheme().id === theme.id;
  const { choose } = useAppearance();
  return <Pressable accessibilityRole="radio" accessibilityLabel={theme.name + '. ' + theme.description}
    accessibilityState={{checked:selected}} onPress={() => choose(theme.id)}
    style={({pressed}) => ({
      backgroundColor:c.surface,borderColor:selected ? c.primary : c.border,borderWidth:2,
      borderRadius:24, padding:16,gap:12, opacity:pressed ? 0.8 : 1,
    })}>
    <View style={{flexDirection:'row',alignItems:'center',gap:12}}>
      <View style={{flex:1,gap:3}}>
        <Text style={font.h2}>{theme.name}</Text>
        <Text style={font.small}>{theme.description}</Text>
      </View>
      <View style={{width:26,height:26,borderRadius:13,borderColor:selected ? c.primary : c.textMuted,
        borderWidth:2,backgroundColor:selected ? c.primary : c.surface,alignItems:'center',justifyContent:'center'}}>
        {selected && <Text allowFontScaling={false} style={{color:c.primaryText,fontWeight:'700'}}>✓</Text>}
      </View>
    </View>
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{backgroundColor:c.bg,borderRadius:18,padding:10,gap:8}}>
      <View style={{backgroundColor:c.journey,borderRadius:14,padding:14,gap:10}}>
        <View style={{flexDirection:'row',gap:8,alignItems:'center'}}>
          <Icon name="Маршрут" color={c.journeyAccent} />
          <Text style={{...font.body,color:c.onJourney,fontWeight:'600',flex:1}}>Мой маршрут</Text>
        </View>
        <View style={{backgroundColor:c.journeyTrack,height:5,borderRadius:4}}>
          <View style={{backgroundColor:c.journeyAccent,borderRadius:4,height:5,width:'45%'}} />
        </View>
      </View>
      <View style={{flexDirection:'row',gap:10,alignItems:'center',paddingHorizontal:4}}>
        <Icon name="Записи" color={c.primary} />
        <Text style={{...font.small,color:c.primary,flex:1}}>Мои визиты</Text>
        {[c.tint,c.journey,c.primary].map((color,i) => <View key={i} style={{width:18,height:18,borderRadius:9,backgroundColor:color}} />)}
      </View>
    </View>
  </Pressable>;
}

export default function Appearance() {
  const { font, colors, name } = useTheme();
  const { failed } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  return <ScrollView contentContainerStyle={{padding:16,paddingBottom:bottom+28,gap:14,maxWidth:600,width:'100%',alignSelf:'center'}}>
    <Text accessibilityRole="header" style={font.title}>Выберите тему</Text>
    <Text accessibilityLiveRegion="polite" style={font.body}>Сейчас выбрана {name}</Text>
    {failed && <Text accessibilityRole="alert" style={{...font.body,color:colors.danger}}>Настройка доступна только до закрытия приложения. Нажмите на тему ещё раз, чтобы повторить сохранение.</Text>}
    <View accessibilityRole="radiogroup" style={{gap:14}}>
      {themes.map(theme => <Preview key={theme.id} theme={theme} />)}
    </View>
    <Text style={font.small}>Выбор действует на этом устройстве. Цвета филиалов и предупреждений сохраняются.</Text>
  </ScrollView>;
}
