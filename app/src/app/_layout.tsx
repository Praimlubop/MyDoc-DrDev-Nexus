import { ThemeSwitch } from '../ui/ThemeSwitch';
import { ThemeProvider } from '../ui/ThemeProvider';
import { LocaleProvider } from '../i18n';
import { LanguageSwitch } from '../i18n/LanguageSwitch';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { Link, Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useSession } from '../auth/session';
import { useTheme } from '../ui/theme';

export default function RootLayout() {
  // Корень жестов: перетаскивание по Liquid Dock и другие нативные жесты.
  return <GestureHandlerRootView style={{ flex: 1 }}><ThemeProvider><LocaleProvider><Navigation /></LocaleProvider></ThemeProvider></GestureHandlerRootView>;
}
function Navigation() {
  const { colors } = useTheme();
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
          headerBackTitle: 'Назад',
        }}
      >
        <Stack.Screen name="index" options={{ title: 'MyDoc Care', headerBackVisible: false, headerRight: () => <AccountButton /> }} />
        <Stack.Screen name="login" options={{ title: 'Вход', headerRight: () => <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}><LanguageSwitch /><ThemeSwitch /></View> }} />
        <Stack.Screen name="appearance" options={{ title: 'Оформление' }} />
        <Stack.Screen name="integration" options={{ title: 'Интеграция MyDoc' }} />
        <Stack.Screen name="profile" options={{ title: 'Профиль' }} />
        <Stack.Screen name="clinic/[branchId]" options={{ title: 'Услуги' }} />
        <Stack.Screen name="doctor/index" options={{ title: 'Приёмы', headerRight: () => <AccountButton /> }} />
        <Stack.Screen name="doctor/visit/[id]" options={{ title: 'Приём' }} />
        <Stack.Screen name="doctor/protocol/[id]" options={{ title: 'Протокол' }} />
      </Stack>
    </QueryClientProvider>
  );
}

/** Кнопка в шапке: «Войти» для гостя, «Профиль» после входа. */
function AccountButton() {
  const { colors } = useTheme();
  const session = useSession((s) => s.session);
  return (
    <View style={{flexDirection:'row',alignItems:'center',gap:4}}>
      <ThemeSwitch />
      <Link href={session ? '/profile' : '/login'} asChild>
        <Pressable accessibilityRole="button" hitSlop={{top:4,bottom:4}} style={{ paddingHorizontal: 8, minHeight:44, justifyContent: 'center' }}>
          <Text style={{ color: colors.primary, fontSize: 16, fontWeight: '600' }}>{session ? 'Профиль' : 'Войти'}</Text>
        </Pressable>
      </Link>
    </View>
  );
}
