import { Reminders } from './Reminders';
import { ProtocolView } from '../../ui/ProtocolView';
import { dayMonth, dateTimeAlmaty } from '../../ui/format';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Linking, Text, View } from 'react-native';
import type { AppNotification, BonusAccount, PatientDocument, Payment, Protocol } from '../../../../contracts/api';
import { api, ApiError } from '../../api/client';
import { Card, ChoiceChip } from '../../ui/Controls';
import { SourceBadge } from '../../ui/SourceBadge';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { space, useTheme } from '../../ui/theme';
import { belongs, ofCard, type RecordKey } from './rules';

const sections = {
  protocols: 'Протоколы', documents: 'Результаты и документы', payments: 'Платежи',
  bonuses: 'Бонусы', notifications: 'Уведомления',
};
export type Section = keyof typeof sections;

/** Открываем только http(s): ссылку на чек даёт ОФД через MyDoc, на образец документа — шлюз (подписана, 15 минут). */
const openable = (url: string | null): url is string => !!url && /^https?:\/\//i.test(url);
const olderThan10min = (updatedAt: number) => Date.now() - updatedAt > 10 * 60_000;

export function Records({ owner, protocol, clear, active, select, openVisits, openPlan, upcoming }: { openPlan: () => void; upcoming: () => void; openVisits: () => void; active: Section; select: (key: Section) => void; owner: RecordKey; protocol?: string; clear: () => void }) {
  const { colors, font } = useTheme();
  const [openError, setOpenError] = useState('');
  const [expanded, setExpanded] = useState<string>();
  const id = protocol;
  const section = active;
  const query = useQuery({
    queryKey: ['card', owner, section], gcTime: 0, retry: false,
    queryFn: async () => {
      const suffix = '?branchId=' + owner.branchId;
      switch (section) {
        case 'protocols': return { section, ...await api.get<Protocol[]>('/patient/protocols' + suffix) };
        case 'documents': return { section, ...await api.get<PatientDocument[]>('/patient/documents' + suffix) };
        case 'payments': return { section, ...await api.get<Payment[]>('/patient/payments' + suffix) };
        case 'bonuses': return { section, ...await api.get<BonusAccount[]>('/patient/bonuses') };
        case 'notifications': return { section, ...await api.get<AppNotification[]>('/patient/notifications') };
      }
    },
  });
  const result = query.data;
  // Ссылка шлюза живёт 15 минут: если список старше 10 минут, сначала берём свежую.
  async function openDocument(doc: PatientDocument) {
    setOpenError('');
    let url = doc.url;
    if (olderThan10min(query.dataUpdatedAt)) {
      const fresh = await query.refetch();
      const list = fresh.data?.section === 'documents' ? fresh.data.data : [];
      url = list.find(d => d.id === doc.id)?.url ?? null;
    }
    if (!openable(url)) return setOpenError('Документ сейчас недоступен. Обновите раздел или уточните в клинике.');
    await Linking.openURL(url).catch(() => setOpenError('Не удалось открыть документ на этом устройстве.'));
  }
  const protocols = result?.section === 'protocols' ? result.data.filter(p => p.final && belongs(p, owner) && (!id || p.id === id)) : [];
  const items = result?.section === 'protocols' ? protocols.sort((a,b) => b.createdAt.localeCompare(a.createdAt)).map(p =>
    <Card key={p.id}>
      {expanded === p.id || protocols.length === 1 ? <ProtocolView protocol={p} /> : <>
        <Text style={font.h2}>{p.title}</Text>
        <Text style={font.small}>{dateTimeAlmaty(p.createdAt)} · {p.doctorName}</Text>
        <SourceBadge source={p.source} />
      </>}
      {protocols.length > 1 && <ChoiceChip label={expanded === p.id ? 'Свернуть' : 'Читать протокол'}
        selected={expanded === p.id} onPress={() => setExpanded(expanded === p.id ? undefined : p.id)} />}
    </Card>) :
    result?.section === 'documents' ? result.data.filter(d => ofCard(d, owner))
      .sort((a,b) => b.date.localeCompare(a.date)).map((d,i,list) =>
      <View key={d.id} style={{gap:space.sm}}>
        {list[i-1]?.date !== d.date && <Text accessibilityRole="header" style={font.h2}>{dayMonth(d.date)} {d.date.slice(0,4)}</Text>}
        <Card><SourceBadge source={d.source} /><Text style={font.h2}>{d.title}</Text>
          <Text style={font.small}>{d.kind === 'study_media' ? 'Исследование' : d.kind === 'receipt' ? 'Чек на сайте ОФД' : 'Документ'}{openable(d.url) ? '' : ' · Просмотр файла пока недоступен'}</Text>
          {openable(d.url) && <ChoiceChip label="Открыть" selected={false} onPress={() => void openDocument(d)} />}
        </Card>
      </View>) :
    result?.section === 'payments' ? result.data.filter(p => ofCard(p, owner)).map(p =>
      <Card key={p.id}><SourceBadge source={p.source} /><Text style={font.h2}>
        {({ income: 'Оплата', refund: 'Возврат', expense: 'Расход' })[p.kind]} · {p.amount.toLocaleString('ru-RU')} ₸</Text>
        <Text style={font.small}>{p.date} · {p.hasReceipt ? 'Чек зарегистрирован' : 'Без чека'}</Text></Card>) :
    result?.section === 'bonuses' ? result.data.filter(b => b.tenantId === owner.tenantId && b.branchId === owner.branchId).map(b =>
      <Card key={b.branchId}><SourceBadge source={b.source} /><Text style={font.h2}>Баланс · {b.balance}</Text>
        {b.history.map((h,i) => <Text key={i} style={font.body}>{h.date} · {h.reason} · {h.amount}</Text>)}</Card>) :
    result?.section === 'notifications' ? result.data.map(n =>
      <Card key={n.id}><Text style={font.h2}>{n.title}</Text><Text style={font.body}>{n.body}</Text>
        <Text style={font.small}>{n.createdAt.slice(0,10)}</Text></Card>) : [];
  return <>
    {!id && <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
      <ChoiceChip label="История визитов" selected={false} onPress={openVisits} />
      {(Object.keys(sections) as Section[]).map(k => <ChoiceChip key={k} label={sections[k]} selected={section === k} onPress={() => { clear(); setExpanded(undefined); select(k); }} />)}
    </View>}
    {!!id && <ChoiceChip label="Все протоколы" selected={false} onPress={() => { clear(); }} />}
    {section === 'notifications' && query.isSuccess && <Text style={font.small}>По всем филиалам аккаунта</Text>}
    {section === 'documents' && !!openError && <Text accessibilityRole="alert" style={{ ...font.small, color: colors.danger }}>{openError}</Text>}
    {query.isPending ? <Loading /> : query.isError ?
      query.error instanceof ApiError && query.error.status === 404 ? section === 'notifications' ?
        <Reminders owner={owner} openPlan={openPlan} upcoming={upcoming} /> : <Empty text="Раздел пока недоступен. Уточните информацию в клинике." /> :
        <ErrorState error={query.error} onRetry={() => query.refetch()} /> :
      items.length ? <>{section === 'notifications' && result && <SourceBadge source={result.meta.source} />}{items}</> :
        <>{result && <SourceBadge source={result.meta.source} />}<Empty text={id ? 'Этот протокол пока недоступен в выбранном филиале.' : 'Пока нет данных в этом разделе.'} /></>}
  </>;
}
