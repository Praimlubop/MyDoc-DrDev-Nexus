/**
 * Экран только для роли: ждёт восстановления сессии из хранилища, затем пускает или отправляет на вход.
 * Без ожидания перезагрузка страницы или холодный старт выкидывали бы на вход при живой сессии.
 */
import { Redirect } from 'expo-router';
import type { ReactNode } from 'react';
import type { Role } from '../../../contracts/api';
import { Loading } from '../ui/States';
import { useSession } from './session';

export function RoleGate({ role, children }: { role: Role; children: ReactNode }) {
  const ready = useSession((s) => s.ready);
  const session = useSession((s) => s.session);
  if (!ready) return <Loading />;
  if (!session) return <Redirect href="/login" />;
  if (session.activeRole !== role) return <Redirect href="/" />;
  return <>{children}</>;
}
