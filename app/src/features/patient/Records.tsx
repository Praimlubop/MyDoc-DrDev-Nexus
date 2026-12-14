import { Icon } from '../../ui/Identity';
import { ownDocument } from './financeRules';
import { Bonuses, FileAction, Finance } from './Finance';
import { Reminders } from './Reminders';
import { ProtocolView } from '../../ui/ProtocolView';
import { dayMonth, dateTimeAlmaty } from '../../ui/format';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { AppNotification, BonusAccount, PatientDocument, Payment, Protocol } from '../../../../contracts/api';
import { api, ApiError } from '../../api/client';
import { Card, ChoiceChip } from '../../ui/Controls';
import { SourceBadge } from '../../ui/SourceBadge';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { space, useTheme } from '../../ui/theme';
import { belongs, type RecordKey } from './rules';
import { usePatientPreferences } from './PatientPreferences';
import type { PatientMessage } from './patientLanguage';

const sections = {
  protocols: 'protocols', documents: 'documents', payments: 'payments',
  bonuses: 'bonuses', notifications: 'notices', results: 'results',
} satisfies Record<string, PatientMessage>;
export type Section = keyof typeof sections;


export function Records({ owner, protocol, clear, active, select, openVisits, openPlan, upcoming }: { openPlan: () => void; upcoming: () => void; openVisits: () => void; active: Section; select: (key: Section) => void; owner: RecordKey; protocol?: string; clear: () => void }) {
  const { colors, font } = useTheme();
  const { t } = usePatientPreferences();

  const [expanded, setExpanded] = useState<string>();
  const id = protocol;
  const section = active;
  const query = useQuery({
    queryKey: ['card', owner, section], gcTime: 0, retry: false,
    enabled: section !== 'results',
    queryFn: async () => {
      const suffix = '?branchId=' + owner.branchId;
      switch (section) {
        case 'protocols': return { section, ...await api.get<Protocol[]>('/patient/protocols' + suffix) };
        case 'documents': return { section, ...await api.get<PatientDocument[]>('/patient/documents' + suffix) };
        case 'payments': return { section, ...await api.get<Payment[]>('/patient/payments' + suffix) };
        case 'bonuses': return { section, ...await api.get<BonusAccount[]>('/patient/bonuses') };
        case 'notifications': return { section, ...await api.get<AppNotification[]>('/patient/notifications') };
        case 'results': return null;
      }
    },
  });
  const result = query.data;

  const protocols = result?.section === 'protocols' ? result.data.filter(p => p.final && belongs(p, owner) && (!id || p.id === id)) : [];
  const items = result?.section === 'protocols' ? protocols.sort((a,b) => b.createdAt.localeCompare(a.createdAt)).map(p =>
    <Card key={p.id}>
      {expanded === p.id || protocols.length === 1 ? <ProtocolView protocol={p} /> : <>
        <Text style={font.h2}>{p.title}</Text>
        <Text style={font.small}>{dateTimeAlmaty(p.createdAt)} · {p.doctorName}</Text>
        <SourceBadge source={p.source} />
      </>}
      {protocols.length > 1 && <ChoiceChip label={t(expanded === p.id ? 'close' : 'selectProtocol')}
        selected={expanded === p.id} onPress={() => setExpanded(expanded === p.id ? undefined : p.id)} />}
    </Card>) :
    result?.section === 'documents' ? result.data.filter(d => ownDocument(d, owner))
      .sort((a,b) => b.date.localeCompare(a.date)).map((d,i,list) =>
      <View key={d.id} style={{gap:space.sm}}>
        {list[i-1]?.date !== d.date && <Text accessibilityRole="header" style={font.h2}>{dayMonth(d.date)} {d.date.slice(0,4)}</Text>}
        <Card>
          <SourceBadge source={d.source} hideLive={false} />
          <Text style={font.h2}>{d.title}</Text>
          <FileAction url={d.url} receipt={d.kind === 'receipt'} updatedAt={query.dataUpdatedAt} refresh={() => query.refetch()} />
        </Card>
      </View>) :
    result?.section === 'payments' ? [<Finance key="finance" owner={owner} data={result.data} />] :
    result?.section === 'bonuses' ? result.data.filter(b => b.tenantId === owner.tenantId && b.branchId === owner.branchId).map(b =>
      <Bonuses key={b.branchId} account={b} />) :
    result?.section === 'notifications' ? [...result.data].sort((a,b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).map(n =>
      <Card key={n.id}>
        <Text style={font.small}>{dateTimeAlmaty(n.createdAt)}</Text>
        <Text style={font.h2}>{n.title}</Text>
        <Text style={font.body}>{n.body}</Text>
        {n.kind === 'care_step' && <ChoiceChip label={t('myRoute')} selected={false} onPress={openPlan} />}
        {n.kind === 'result_ready' && <ChoiceChip label={t('protocols')} selected={false} onPress={() => { clear(); select('protocols'); }} />}
        {(n.kind === 'reminder' || n.kind === 'appointment') && <ChoiceChip label={t('appointments')} selected={false} onPress={upcoming} />}
      </Card>) : [];
  return <>
    {!id && <Text accessibilityRole="header" style={font.h2}>{t('archive')}</Text>}
    {!id && <View>
      {([{ title: t('history'), action: openVisits, icon: 'Записи', active: false },
        ...(Object.keys(sections) as Section[]).map(k => ({ title: t(sections[k]), icon: 'Медкарта' as const, active: section === k,
          action: () => { clear(); setExpanded(undefined); select(k); } }))] as const).map(item =>
        <Pressable key={item.title} accessibilityRole="button" accessibilityState={{ selected: item.active }} onPress={item.action}
          style={({ pressed }) => ({ minHeight: 44, padding: space.sm, gap: space.sm, flexDirection: 'row', alignItems: 'center',
            borderBottomWidth: 1, borderColor: colors.border, backgroundColor: item.active || pressed ? colors.tint : colors.bg })}>
          <Icon name={item.icon} />
          <Text style={{ ...font.body, flex: 1, fontWeight: item.active ? '700' : '400' }}>{item.title}</Text>
          <Icon name="Далее" />
        </Pressable>)}
    </View>}
    {!!id && <ChoiceChip label={t('allProtocols')} selected={false} onPress={() => { clear(); }} />}
    {section === 'notifications' && query.isSuccess && <Text style={font.small}>{t('noticesScope')}</Text>}
    {section !== 'protocols' && query.isSuccess && <ChoiceChip selected={false} label={t(query.isFetching ? 'refreshing' : 'refresh')} onPress={() => { if (!query.isFetching) void query.refetch(); }} />}
    {section === 'results' ? <Card>
      <Text accessibilityRole="header" style={font.h2}>{t('results')}</Text>
      <Text style={font.body}>{t('resultsInfo')}</Text>
      <ChoiceChip label={t('protocols')} selected={false} onPress={() => { clear(); select('protocols'); }} />
      <ChoiceChip label={t('documents')} selected={false} onPress={() => { clear(); select('documents'); }} />
    </Card> : query.isPending ? <Loading /> : query.isError ?
      query.error instanceof ApiError && query.error.status === 404 ? section === 'notifications' ?
        <Reminders owner={owner} openPlan={openPlan} upcoming={upcoming} /> : <Empty text={t('archiveUnavailable')} /> :
        <ErrorState error={query.error} onRetry={() => query.refetch()} /> :
      items.length ? <>{section === 'notifications' && result && <SourceBadge source={result.meta.source} />}{items}</> :
        <>{result && <SourceBadge source={result.meta.source} />}<Empty text={t(id ? 'protocolUnavailable' : 'noArchive')} /></>}
  </>;
}
