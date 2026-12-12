import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { Pressable, Text } from 'react-native';
import { useSession } from '../auth/session';
import { colors } from '../ui/theme';

export default function RootLayout() {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
      }),
  );
  const hydrate = useSession((s) => s.hydrate);
  useEffect(() => {
    void hydrate();
  }, [hydrate]);
  return (
    <QueryClientProvider client={client}>
      <StatusBar style="dark" />
      <Stack
        screenOptions={{
          headerTintColor: colors.primary,
          headerStyle: { backgroundColor: colors.bg },
          contentStyle: { backgroundColor: colors.bg },
          headerBackTitle: 'Назад',
        }}
      >
        <Stack.Screen name="index" options={{ title: 'Клиники', headerRight: () => <AccountButton /> }} />
        <Stack.Screen name="login" options={{ title: 'Вход' }} />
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
  const session = useSession((s) => s.session);
  return (
    <Link href={session ? '/profile' : '/login'} asChild>
      <Pressable accessibilityRole="button" hitSlop={8} style={{ paddingHorizontal: 8 }}>
        <Text style={{ color: colors.primary, fontSize: 16, fontWeight: '600' }}>{session ? 'Профиль' : 'Войти'}</Text>
      </Pressable>
    </Link>
  );
}
