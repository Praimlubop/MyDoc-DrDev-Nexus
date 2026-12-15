import { ThemeSwitch } from '../ui/ThemeSwitch';
import { ThemeProvider } from '../ui/ThemeProvider';
import { LocaleProvider, useI18n } from '../i18n';
import { LanguageSwitch } from '../i18n/LanguageSwitch';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { Link, Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useSession } from '../auth/session';
import { space, useTheme } from '../ui/theme';

export default function RootLayout() {
  // Корень жестов: перетаскивание по Liquid Dock и другие нативные жесты.
  return <GestureHandlerRootView style={{ flex: 1 }}><ThemeProvider><LocaleProvider><Navigation /></LocaleProvider></ThemeProvider></GestureHandlerRootView>;
}
function Navigation() {
  const { colors } = useTheme();
  const { t } = useI18n();
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
      }),
  );
  const hydrate = useSession((s) => s.hydrate);
  useEffect(() => {
    // Ключи расписания врача общие для разных сессий. Удаляем закрытые
    // запросы до входа следующего пользователя, не сбрасывая публичный каталог.
    const unsubscribe = useSession.subscribe(({ session }, previous) => {
      const prior = previous.session;
      if (prior && (!session || prior.activeRole !== session.activeRole ||
          prior.refreshToken.split('.')[0] !== session.refreshToken.split('.')[0])) {
        client.removeQueries({ predicate: q =>
          ['me', 'doctor', 'visits', 'plan', 'card'].includes(String(q.queryKey[0])) });
        client.getMutationCache().clear();
      }
    });
    void hydrate();
    return unsubscribe;
  }, [hydrate, client]);
  return (
    <QueryClientProvider client={client}>
      <StatusBar style="dark" />
      <Stack
        screenOptions={{
          headerTintColor: colors.primary,
          headerShadowVisible: false,
          headerTitleStyle: { fontSize: 17, fontWeight:'600', color:colors.text },
          headerStyle: { backgroundColor: colors.bg },
          contentStyle: { backgroundColor: colors.bg },
          headerBackTitle: t('common.back'),
        }}
      >
        <Stack.Screen name="index" options={{ title: 'MyDoc Care', headerBackVisible: false, headerRight: () => <AccountButton /> }} />
        <Stack.Screen name="login" options={{ title: t('login.header'), headerRight: () => <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}><LanguageSwitch /><ThemeSwitch /></View> }} />
        <Stack.Screen name="appearance" options={{ title: t('appearance.title') }} />
        <Stack.Screen name="integration" options={{ title: t('integration.title') }} />
        <Stack.Screen name="profile" options={{ title: t('profile.title') }} />
        <Stack.Screen name="clinic/[branchId]" options={{ title: t('booking.title') }} />
        <Stack.Screen name="doctor/index" options={{ title: t('doctor.visitsTitle'), headerRight: () => <AccountButton quiet /> }} />
        <Stack.Screen name="doctor/visit/[id]" options={{ title: t('doctor.visit') }} />
        <Stack.Screen name="doctor/protocol/[id]" options={{ title: t('doctor.protocol') }} />
      </Stack>
    </QueryClientProvider>
  );
}

/** Кнопка в шапке: «Войти» для гостя, «Профиль» после входа. */
function AccountButton({ quiet = false }: { quiet?: boolean }) {
  const { colors } = useTheme();
  const session = useSession((s) => s.session);
  const { t } = useI18n();
  return (
    <View style={{flexDirection:'row',alignItems:'center',gap:4,marginRight:space.lg}}>
      <View style={quiet ? { opacity: 0.5 } : undefined}><ThemeSwitch /></View>
      <Link href={session ? '/profile' : '/login'} asChild>
        <Pressable accessibilityRole="button" hitSlop={{top:4,bottom:4}} style={{ paddingHorizontal: 8, minHeight:44, justifyContent: 'center' }}>
          <Text style={{ color: colors.primary, fontSize: 16, fontWeight: '600' }}>{session ? t('profile.title') : t('profile.login')}</Text>
        </Pressable>
      </Link>
    </View>
  );
}
