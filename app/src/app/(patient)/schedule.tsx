import { Redirect, Stack, useLocalSearchParams } from 'expo-router';
import { ThemeContext, useTheme } from '../../ui/theme';
import { Empty, Loading } from '../../ui/States';
import { useSession } from '../../auth/session';
import { ScheduleScreen } from '../../features/care/ScheduleScreen';
import { PatientPreferencesProvider, usePatientPreferences } from '../../features/patient/PatientPreferences';

/** Nexus Smart Schedule: подбор времени для всех шагов маршрута. Только предложение, записывает пациент. */
export default function Schedule() {
  return <PatientPreferencesProvider><ScheduleRoute /></PatientPreferencesProvider>;
}

function ScheduleRoute() {
  const theme = useTheme();
  const { simple, t } = usePatientPreferences();
  const session = useSession(s => s.session);
  const ready = useSession(s => s.ready);
  const { branchId } = useLocalSearchParams<{ branchId?: string }>();
  const id = Number(branchId);
  if (!ready) return <Loading />;
  if (!session) return <Redirect href="/login" />;
  if (session.activeRole !== 'patient') return <Redirect href="/profile" />;
  // Упрощённый вид пациента: те же размеры шрифта, что и в кабинете.
  const { large, title, h2, body, small } = theme.font;
  const scaled = simple ? { ...theme, font: {
    large: { ...large, fontSize: 36 }, title: { ...title, fontSize: 30 },
    h2: { ...h2, fontSize: 23 }, body: { ...body, fontSize: 20 }, small: { ...small, fontSize: 17 },
  } } : theme;
  return <ThemeContext.Provider value={scaled}>
    <Stack.Screen options={{ title: t('schedTitle') }} />
    {Number.isInteger(id) && id > 0 ? <ScheduleScreen branchId={id} /> : <Empty text={t('notLinked')} />}
  </ThemeContext.Provider>;
}
