/**
 * Протокол приёма по шаблону клиники (ТЗ 5.7, 5.8, 11.2).
 * Черновик можно сохранять сколько угодно; подписанный видит пациент, изменить его нельзя.
 * Хранится в шлюзе приложения: метода сохранения протоколов в API MyDoc нет.
 */
import { Stack, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { Protocol, ProtocolField, ProtocolTemplate } from '../../../../../contracts/api';
import { ApiError } from '../../../api/client';
import { toSections, useSaveProtocol, useTemplates, useVisitProtocol } from '../../../api/doctor';
import { CareStepsReview } from '../../../features/doctor/CareStepsReview';
import { ProtocolView } from '../../../ui/ProtocolView';
import { Empty, ErrorState, Loading } from '../../../ui/States';
import { RoleGate } from '../../../auth/RoleGate';
import { makeStyles, radius, space, useTheme } from '../../../ui/theme';
import { useI18n } from '../../../i18n';
import { clockHm, pluralForm } from '../../../i18n/dates';

export default function ProtocolScreenScreen() {
  // Ключ по записи: при переходе к другой записи экран создаётся заново.
  // Без ключа роутер может переиспользовать экран, и шаблон с данными прошлого пациента остаётся в форме.
  const { id, branchId } = useLocalSearchParams<{ id: string; branchId: string }>();
  return (
    <RoleGate role="doctor">
      <ProtocolScreen key={`${id}:${branchId}`} />
    </RoleGate>
  );
}

function ProtocolScreen() {
  const styles = useStyles();
  const { t } = useI18n();
  const p = useLocalSearchParams<{ id: string; branchId: string }>();
  const id = Number(p.id);
  const branchId = Number(p.branchId);
  const templates = useTemplates(branchId);
  const existing = useVisitProtocol(id);

  if (templates.isPending || existing.isPending) return <Loading />;
  if (templates.isError) return <ErrorState error={templates.error} onRetry={() => templates.refetch()} />;
  // Черновик не загрузился — пустую форму не показываем: сохранение затёрло бы черновик.
  if (existing.isError) return <ErrorState error={existing.error} onRetry={() => existing.refetch()} />;
  const own = existing.data.data;
  if (own?.final) {
    return (
      <ScrollView contentContainerStyle={styles.page}>
        <Stack.Screen options={{ title: t('doctor.protocol') }} />
        <ProtocolView protocol={own} />
        <CareStepsReview protocol={own} />
      </ScrollView>
    );
  }
  const list = templates.data.data;
  if (list.length === 0) return <Empty text={t('doctor.protocol.noTemplates')} />;
  return <ProtocolEditor id={id} list={list} own={own} />;
}

/** Черновик открываем в том же шаблоне и с теми же значениями — один раз, при открытии экрана. */
function draftOf(list: ProtocolTemplate[], own: Protocol | null) {
  const match = own ? list.find((t) => t.title === own.title) : undefined;
  const values: Record<string, string> = {};
  if (match && own) for (const s of own.sections) for (const f of s.fields) if (f.value) values[f.key] = f.value;
  return { templateId: match?.id ?? null, values };
}

function ProtocolEditor({ id, list, own }: { id: number; list: ProtocolTemplate[]; own: Protocol | null }) {
  const { colors, font } = useTheme();
  const { t } = useI18n();
  const styles = useStyles();
  const save = useSaveProtocol(id);
  const [draft] = useState(() => draftOf(list, own));
  const [templateId, setTemplateId] = useState<string | null>(draft.templateId);
  const [values, setValues] = useState<Record<string, string>>(draft.values);
  const [confirm, setConfirm] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const template = useMemo(() => list.find((t) => t.id === templateId) ?? null, [list, templateId]);

  const filled = Object.values(values).filter((v) => v.trim()).length;
  // R37: обязательные поля (диагноз, заключение, рекомендации) — проверка до подписи; черновик сохраняется без них.
  const missing = template ? template.sections.flatMap((s) => s.fields.filter((f) => f.required && !(values[f.key] ?? '').trim()).map((f) => f.label || s.title)) : [];
  const [hint, setHint] = useState('');
  const askSign = () => {
    if (missing.length) {
      setHint(t('doctor.protocol.mustFill', { fields: [...new Set(missing)].join(', ') }));
      return;
    }
    setHint('');
    setConfirm(true);
  };
  const submit = (final: boolean) => {
    if (!template) return;
    setConfirm(false);
    save.mutate(
      { appointmentId: id, templateId: template.id, sections: toSections(template, values), final },
      { onSuccess: (res) => setSavedAt(res.data.final ? null : clockHm(new Date())) },
    );
  };
  const error = save.error instanceof ApiError ? save.error.message : save.error ? t('doctor.protocol.saveFailed') : '';
  const fieldsCount = (n: number) => t(`doctor.protocol.fields.${pluralForm(n)}`, { n });

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={90}>
      <Stack.Screen options={{ title: template ? t('doctor.protocol') : t('doctor.protocol.chooseTemplate') }} />
      <ScrollView contentContainerStyle={styles.page} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive">
        {!template ? (
          <>
            <Text style={font.small}>{t('doctor.protocol.templatesHint')}</Text>
            {list.map((tpl) => (
              <Pressable key={tpl.id} style={styles.template} onPress={() => setTemplateId(tpl.id)} accessibilityRole="button">
                <Text style={[font.body, styles.bold]}>{tpl.title}</Text>
                <Text style={font.small}>
                  {[tpl.specialty,fieldsCount(tpl.sections.reduce((n, s) => n + s.fields.length, 0))].filter(Boolean).join(' · ')}
                </Text>
              </Pressable>
            ))}
          </>
        ) : (
          <>
            <View style={styles.between}>
              <Text style={[font.h2, styles.flex]}>{template.title}</Text>
              {!own ? (
                <Pressable onPress={() => setTemplateId(null)} accessibilityRole="button" hitSlop={8}>
                  <Text style={styles.link}>{t('doctor.protocol.otherTemplate')}</Text>
                </Pressable>
              ) : null}
            </View>
            {template.sections.map((s) => (
              <View key={s.order} style={styles.section}>
                {s.title ? <Text style={styles.sectionTitle}>{s.title}</Text> : null}
                {s.fields.map((f) => (
                  <FieldInput key={f.key} field={f} value={values[f.key] ?? ''} onChange={(v) => setValues((old) => ({ ...old, [f.key]: v }))} />
                ))}
              </View>
            ))}
            <Text style={font.small}>{t('doctor.protocol.localNote')}</Text>
          </>
        )}
      </ScrollView>
      {template ? (
        <View style={styles.footer}>
          {hint ? <Text style={styles.error} accessibilityRole="alert">{hint}</Text> : null}
          {error ? <Text style={styles.error}>{error}</Text> : null}
          {savedAt && !error ? <Text style={font.small}>{t('doctor.protocol.draftSaved', { time: savedAt })}</Text> : null}
          {confirm ? (
            <View style={styles.confirm}>
              <Text style={font.body}>{t('doctor.protocol.confirmSign')}</Text>
              <View style={styles.row}>
                <Pressable style={[styles.secondary, styles.flex]} onPress={() => setConfirm(false)} accessibilityRole="button">
                  <Text style={styles.secondaryText} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.8}>{t('common.cancel')}</Text>
                </Pressable>
                <Pressable style={[styles.primary, styles.flex]} onPress={() => submit(true)} accessibilityRole="button">
                  <Text style={styles.primaryText} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.8}>{t('doctor.protocol.sign')}</Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <View style={styles.row}>
              <Pressable style={[styles.secondary, styles.flex]} onPress={() => submit(false)} disabled={save.isPending || filled === 0} accessibilityRole="button">
                <Text style={[styles.secondaryText, filled === 0 && styles.disabled]} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.8}>{t('doctor.protocol.toDraft')}</Text>
              </Pressable>
              <Pressable
                style={[styles.primary, styles.flex, (save.isPending || filled === 0) && { opacity: 0.5 }]}
                onPress={askSign}
                disabled={save.isPending || filled === 0}
                accessibilityRole="button"
              >
                {save.isPending ? <ActivityIndicator color={colors.primaryText} /> : <Text style={styles.primaryText} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.8}>{t('doctor.protocol.sign')}</Text>}
              </Pressable>
            </View>
          )}
        </View>
      ) : null}
    </KeyboardAvoidingView>
  );
}

function FieldInput({ field, value, onChange }: { field: ProtocolField; value: string; onChange: (v: string) => void }) {
  const { colors, font } = useTheme();
  const { t } = useI18n();
  const styles = useStyles();
  const label = (field.label || t('doctor.protocol.conclusion')) + (field.required ? ' *' : '');
  if (field.type === 'select2' && field.options?.length) {
    return (
      <View style={styles.field}>
        <Text style={font.small}>{label}</Text>
        <View style={styles.chips}>
          {field.options.map((o) => {
            // Старые черновики хранят вариант с точкой на конце, шаблон — без неё.
            const on = value.replace(/\.+$/, '').trim() === o;
            return (
              <Pressable key={o} onPress={() => onChange(on ? '' : o)} style={[styles.chip, on && styles.chipOn]} accessibilityRole="radio" accessibilityState={{ checked: on }}>
                <Text style={[styles.chipText, on && styles.chipTextOn]}>{o}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>
    );
  }
  const multiline = field.type === 'textarea';
  return (
    <View style={styles.field}>
      <Text style={font.small}>
        {label}
        {field.type === 'mkb' ? t('common.mkb') : ''}
      </Text>
      <View style={styles.inputRow}>
        <TextInput
          value={value}
          onChangeText={onChange}
          multiline={multiline}
          style={[styles.input, multiline && styles.textarea, styles.flex]}
          keyboardType={field.type === 'numbers' ? 'decimal-pad' : 'default'}
          placeholder={field.type === 'mkb' ? t('doctor.protocol.mkbExample') : field.type === 'numbers' ? '0' : ''}
          placeholderTextColor={colors.textMuted}
          accessibilityLabel={label}
          maxLength={4000}
        />
        {field.unit ? <Text style={[font.small, styles.unit]}>{field.unit}</Text> : null}
      </View>
    </View>
  );
}

const useStyles = makeStyles(({ colors }) => StyleSheet.create({
  flex: { flex: 1 },
  page: { padding: space.lg, gap: space.md, paddingBottom: space.xxl },
  bold: { fontWeight: '600' },
  between: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  link: { color: colors.primary, fontWeight: '600', fontSize: 15 },
  template: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg, gap: 2, borderWidth: 1, borderColor: colors.border },
  section: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg, gap: space.md, borderWidth: 1, borderColor: colors.border },
  sectionTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  field: { gap: 6 },
  inputRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 10, fontSize: 16, color: colors.text, backgroundColor: colors.bg },
  textarea: { minHeight: 88, textAlignVertical: 'top' },
  unit: { minWidth: 40 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 6, backgroundColor: colors.bg },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { fontSize: 14, color: colors.text },
  chipTextOn: { color: colors.primaryText, fontWeight: '600' },
  footer: { padding: space.lg, gap: space.sm, backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border },
  row: { flexDirection: 'row', gap: space.md },
  confirm: { gap: space.md },
  primary: { backgroundColor: colors.primary, borderRadius: radius.md, paddingVertical: 14, alignItems: 'center' },
  primaryText: { color: colors.primaryText, fontWeight: '700', fontSize: 16, textAlign: 'center' },
  secondary: { borderWidth: 1, borderColor: colors.primary, borderRadius: radius.md, paddingVertical: 13, alignItems: 'center' },
  secondaryText: { color: colors.primary, fontWeight: '600', fontSize: 16, textAlign: 'center' },
  disabled: { opacity: 0.5 },
  error: { color: colors.danger, fontSize: 14 },
}));

