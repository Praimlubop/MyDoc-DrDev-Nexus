import { CareCategories, EditorialTitle, SearchEntry } from '../ui/CareEditorial';
import { BrandMark, BrandPlate, Monogram } from '../ui/Brand';
import { ListRow } from '../ui/Controls';
import { Press } from '../ui/Press';
import { SkeletonList } from '../ui/Skeleton';
import { todayAlmaty } from '../ui/format';
import { useI18n } from '../i18n';
import { dateYearL, dayMonthL, relativeDayL } from '../i18n/dates';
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
  if (q.isPending) return <View style={{ flex: 1, padding: space.lg, gap: space.xl }}><SkeletonList rows={4} /></View>;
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
          {!patient && <BrandPlate>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: space.lg }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
                <BrandMark />
                <Text style={{ ...font.body, color: colors.journeyAccent, fontWeight: '700', letterSpacing: 0.2 }}>MyDoc Care</Text>
              </View>
              {!compact && <View accessible accessibilityLabel={t('home.todayLabel', { date: dateYearL(today, locale) })} style={styles.datePill}>
                <Text style={{ ...font.small, color: colors.onJourney, fontWeight: '700' }}>{relativeDayL(today, today, locale)} · {dayMonthL(today, locale)}</Text>
              </View>}
            </View>
            <EditorialTitle inverse>{t('home.findNear')}</EditorialTitle>
            <Text style={{ ...font.body, color: colors.onJourney, opacity: 0.86 }}>{t('home.guestText')}</Text>
            <View style={styles.guestTag}><Text style={{ ...font.small, color: colors.ink, fontWeight: '700' }}>{t('home.guestTitle')}</Text></View>
          </BrandPlate>}
          {patient && <EditorialTitle>{t('home.healthTitle')}</EditorialTitle>}
          <SearchEntry onPress={() => router.push('/search')} />
          <CareCategories onChoose={index => index === 2 ? router.push('/search') : router.push({ pathname: '/search', params: { mode: index === 0 ? 'doctors' : 'services' } })} />
          {health.data?.data.instance === 'backup' && <Text style={font.small}>{t('home.backup')}</Text>}
          {patient ? <Hero>
            <Press accessibilityRole="button" onPress={() => router.push('/patient')} style={styles.entry}>
              <Text style={{ ...font.body, flex:1, fontWeight:'600', color: colors.ink }}>{t('home.toVisits')}</Text><Icon name="Далее" color={colors.ink} />
            </Press>
          </Hero> : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm }}>
            <Text style={font.h2}>{t('home.pickBranch')}</Text>
            <SourceBadge source={q.data.meta.source} hideLive={false} />
          </View>
        </View>
      }
      ItemSeparatorComponent={() => <View style={{ height: space.md }} />}
      renderItem={({ item }) => (
        <ListRow
          title={item.name}
          overline={item.tenantName}
          caption={item.address || undefined}
          lead={<Monogram name={item.tenantName} size={52} accent={item.accentColor} />}
          onPress={() => router.push({ pathname: '/clinic/[branchId]', params: { branchId: String(item.branchId) } })}
        />
      )}
    />
  );
}

const useStyles = makeStyles(({ colors }) => StyleSheet.create({
  list: { padding: space.lg, paddingBottom: 55, paddingTop:space.sm },
  datePill: { backgroundColor: 'rgba(255,255,255,0.14)', borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: space.xs },
  guestTag: { alignSelf: 'flex-start', backgroundColor: colors.mint, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: space.xs, marginTop: space.sm },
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
