/**
 * Просмотр протокола приёма — для врача и пациента. Пустые поля не показываем;
 * разделы без полей — подзаголовки. Диагноз (МКБ) выделен, числа — с единицами.
 */
import { StyleSheet, Text, View } from 'react-native';
import type { Protocol } from '../../../contracts/api';
import { SourceBadge } from './SourceBadge';
import { dateTimeAlmaty } from './format';
import { radius, space, makeStyles, useTheme } from './theme';

export function ProtocolView({ protocol, showHeader = true }: { protocol: Protocol; showHeader?: boolean }) {
  const { font } = useTheme();
  const styles = useStyles();
  const sections = protocol.sections.filter((s) => s.fields.length === 0 || s.fields.some((f) => f.value));
  return (
    <View style={styles.wrap}>
      {showHeader ? (
        <View style={styles.header}>
          <Text style={font.h2}>{protocol.title}</Text>
          <Text style={font.small}>
            {protocol.doctorName} · {dateTimeAlmaty(protocol.createdAt)}
          </Text>
          <View style={styles.badges}>
            {!protocol.final ? <Text style={styles.draft}>Черновик — пациент не видит</Text> : null}
            <SourceBadge source={protocol.source} />
            {protocol.source === 'local' && !protocol.syncedToMis ? <Text style={styles.unsynced}>Не синхронизирован с MyDoc</Text> : null}
            {protocol.appointmentLink === 'inferred' ? <Text style={font.small}>Приём определён по дате и врачу</Text> : null}
          </View>
        </View>
      ) : null}
      {sections.map((s) => (
        <View key={s.order} style={styles.section}>
          {s.title ? <Text style={styles.sectionTitle}>{s.title}</Text> : null}
          {s.fields
            .filter((f) => f.value)
            .map((f) => (
              <View key={f.key} style={styles.field}>
                {f.label ? <Text style={font.small}>{f.label}</Text> : null}
                <Text style={[font.body, f.type === 'mkb' && styles.diagnosis]} selectable>
                  {f.value}
                  {f.unit ? ` ${f.unit}` : ''}
                </Text>
              </View>
            ))}
        </View>
      ))}
      {protocol.source === 'local' ? (
        <Text style={[font.small, styles.note]}>
          Протокол сохранён в приложении. В МИС MyDoc он не передаётся: метода сохранения протоколов в API пока нет.
        </Text>
      ) : null}
    </View>
  );
}

const useStyles = makeStyles(({ colors }) => StyleSheet.create({
  unsynced: { fontSize: 12, fontWeight: '600', color: colors.warning },
  wrap: { gap: space.md },
  header: { gap: space.xs },
  badges: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm, marginTop: space.xs },
  draft: { fontSize: 12, fontWeight: '600', color: colors.warning },
  section: { backgroundColor: colors.surface, borderRadius: radius.md, padding: space.lg, gap: space.sm, borderWidth: 1, borderColor: colors.border },
  sectionTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  field: { gap: 2 },
  diagnosis: { fontWeight: '600', color: colors.primary },
  note: { fontStyle: 'italic' },
}));
