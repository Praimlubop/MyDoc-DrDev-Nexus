import { router } from 'expo-router';
import { Pressable, Text, View } from 'react-native';
import { Icon } from './Identity';
import { useTheme } from './theme';
import { useI18n } from '../i18n';

export function AppearanceLink() {
  const { colors, font, name } = useTheme();
  const { t } = useI18n();
  return <Pressable accessibilityRole="button" accessibilityLabel={t('appearance.title') + ', ' + name}
    onPress={() => router.push('/appearance')} style={({pressed}) => ({
      backgroundColor: pressed ? colors.tint : colors.surface, minHeight:56, padding:16, gap:10,
      flexDirection:'row', alignItems:'center', borderRadius:20, boxShadow:'0 1px 6px rgba(28,30,44,0.04)',
    })}>
    <View style={{width:28,height:28,borderRadius:14,backgroundColor:colors.primary,borderWidth:6,borderColor:colors.tint}} />
    <View style={{flex:1,flexDirection:'row',justifyContent:'space-between',flexWrap:'wrap',gap:6}}>
      <Text style={font.body}>{t('appearance.title')}</Text><Text style={font.small}>{name}</Text>
    </View>
    <Icon name="Далее" color={colors.textMuted} />
  </Pressable>;
}
