/** Кабинет руководителя клиники (Nexus Clinic Intelligence). Только роль manager; остальным — на главную. */
import { Stack, router } from 'expo-router';
import { logout } from '../../api/auth';
import { RoleGate } from '../../auth/RoleGate';
import { Dashboard } from '../../features/manager/Dashboard';
import { useI18n } from '../../i18n';

export default function ManagerScreen() {
  const { t } = useI18n();
  return (
    <RoleGate role="manager">
      <Stack.Screen options={{ title: t('mgr.title'), headerBackVisible: false }} />
      <Dashboard onLogout={() => void logout().then(() => router.replace('/login'))} />
    </RoleGate>
  );
}
