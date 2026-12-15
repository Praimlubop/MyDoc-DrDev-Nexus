import { CareCategories, EditorialTitle, SearchEntry, WelcomePhoto } from '../ui/CareEditorial';
import { todayAlmaty, dayNumber } from '../ui/format';
import { useI18n } from '../i18n';
import { dateYearL, weekdayShortL } from '../i18n/dates';
import { AppearanceLink } from '../ui/AppearanceLink';
import { useHealth } from '../api/auth';
import { Hero, Icon } from '../ui/Identity';
import { useSession } from '../auth/session';
/** Гостевой вход: список клиник без регистрации («пусть заходят все»). */
import { Redirect, router } from 'expo-router';
import { FlatList, Pressable, useWindowDimensions, StyleSheet, Text, View } from 'react-native';
import { useClinics } from '../api/public';
import { SourceBadge } from '../ui/SourceBadge';
import { Empty, ErrorState, Loading } from '../ui/States';
import { radius, space, makeStyles, useTheme } from '../ui/theme';

export default function ClinicsScreen() {
  const { colors, font } = useTheme();
  const { t, locale } = useI18n();
  const styles = useStyles();
  const { width, fontScale } = useWindowDimensions();
  const compact = width / fontScale < 340;
  const today = todayAlmaty();
  const patient = useSession(s => s.session?.activeRole === 'patient');
  const doctor = useSession(s => s.session?.activeRole === 'doctor');
  const manager = useSession(s => s.session?.activeRole === 'manager');
  const ready = useSession(s => s.ready);
  const health = useHealth();
  const q = useClinics();
  if (!ready) return <Loading />;
  if (doctor) return <Redirect href="/doctor" />;
  if (manager) return <Redirect href="/manager" />;
  if (q.isPending) return <Loading />;
  if (q.isError) return <View style={{flex:1,padding:space.lg}}>
    <AppearanceLink />
    <ErrorState error={q.error} onRetry={() => q.refetch()} />
  </View>;
  const clinics = q.data.data;
  return (
    <FlatList
      contentContainerStyle={styles.list}
      data={clinics}
      keyExtractor={(c) => `${c.tenantId}:${c.branchId}`}
      ListFooterComponent={<View style={{marginTop:space.xl}}><AppearanceLink /></View>}
      ListEmptyComponent={<Empty text={t('home.noClinics')} />}
      ListHeaderComponent={
        <View style={{ gap: space.lg, marginBottom:space.md }}>
          {!patient && <WelcomePhoto />}
          <EditorialTitle>{patient ? t('home.healthTitle') : t('home.findNear')}</EditorialTitle>
          <SearchEntry onPress={() => router.push('/search')} />
          <CareCategories onChoose={index => index === 2 ? router.push('/search') : router.push({ pathname: '/search', params: { mode: index === 0 ? 'doctors' : 'services' } })} />
          {health.data?.data.instance === 'backup' && <Text style={font.small}>{t('home.backup')}</Text>}
          {patient ? <Hero>
            <Pressable accessibilityRole="button" onPress={() => router.push('/patient')} style={({ pressed }) => [styles.entry, pressed && { opacity: 0.8 }]}>
              <Text style={{ ...font.body, flex:1, fontWeight:'600' }}>{t('home.toVisits')}</Text><Icon name="Далее" />
            </Pressable>
          </Hero> :
          <View style={styles.intro}>
            <View style={{flex:1,gap:space.sm}}>
              <Text style={{ ...font.h2, color:colors.onJourney }}>{t('home.guestTitle')}</Text>
              <Text style={{ ...font.body, color:colors.onJourney }}>{t('home.guestText')}</Text>
            </View>
            {!compact && <View accessible accessibilityLabel={t('home.todayLabel', { date: dateYearL(today, locale) })} style={styles.calendar}>
              <View style={styles.cap}><Text style={{ ...font.small,color:colors.primaryText,fontWeight:'700' }}>{weekdayShortL(today, locale).toUpperCase()}</Text></View>
              <Text style={{...font.large,color:colors.text}}>{dayNumber(today)}</Text>
            </View>}
          </View>}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm }}>
            <Text style={font.h2}>{t('home.pickBranch')}</Text>
            <SourceBadge source={q.data.meta.source} hideLive={false} />
          </View>
        </View>
      }
      renderItem={({ item, index }) => (
        <Pressable onPress={() => router.push({ pathname: '/clinic/[branchId]', params: { branchId: String(item.branchId) } })} style={({ pressed }) => [styles.card, index === 0 && styles.top, index === clinics.length - 1 && styles.bottom, pressed && { backgroundColor: colors.tint }]} accessibilityRole="button">
            <View style={styles.mark}><Icon name="Плюс" color={item.accentColor} /></View>
            <View style={[styles.cardBody, index > 0 && styles.separator]}>
              <Text style={font.h2}>{item.name}</Text>
              <Text style={font.small}>{item.tenantName}</Text>
              {!!item.address && <Text style={font.body}>{item.address}</Text>}
            </View>
            <Icon name="Далее" color={colors.textMuted} />
          </Pressable>

      )}
    />
  );
}

const useStyles = makeStyles(({ colors }) => StyleSheet.create({
  list: { padding: space.lg, paddingBottom: 55, paddingTop:space.sm },
  intro: { backgroundColor:colors.journey, padding:20, borderRadius:24, gap:16, flexDirection:'row',alignItems:'center' },
  calendar: { width:68, paddingBottom:6, alignItems:'center', gap:3, borderRadius:16,
    transform:[{rotate:'7deg'}], backgroundColor:colors.surface, boxShadow:'0 5px 12px rgba(43,24,52,0.12)' },
  cap:{backgroundColor:colors.primary, width:'100%',paddingVertical:3,alignItems:'center',borderTopLeftRadius:16,borderTopRightRadius:16},
  top:{borderTopLeftRadius:radius.lg,borderTopRightRadius:radius.lg},
  bottom:{borderBottomLeftRadius:radius.lg,borderBottomRightRadius:radius.lg},
  separator:{borderTopColor:colors.border,borderTopWidth:StyleSheet.hairlineWidth},
  mark: { padding: space.sm, backgroundColor: colors.tint, borderRadius: radius.md },
  entry: { flexDirection: 'row', justifyContent: 'space-between', minHeight: 50, alignItems: 'center', backgroundColor: colors.mint, borderRadius: radius.md, paddingHorizontal: space.lg },
  card: {
    alignItems: 'center', paddingHorizontal: space.md,
    flexDirection: 'row',
    backgroundColor: colors.surface,
    overflow: 'hidden',
  },
  cardBody: { marginLeft:space.md, paddingVertical: space.lg, gap: space.xs, flex: 1 },
}));
