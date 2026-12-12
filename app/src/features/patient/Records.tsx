import { Plan } from '../care/Plan';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Text, View } from 'react-native';
import type { AppNotification, BonusAccount, PatientDocument, Payment, Protocol } from '../../../../contracts/api';
import { api, ApiError } from '../../api/client';
import { Card, ChoiceChip } from '../../ui/Controls';
import { SourceBadge } from '../../ui/SourceBadge';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { colors, font, radius, space } from '../../ui/theme';
import { belongs, type RecordKey } from './rules';

const sections = {
  protocols: 'Протоколы', documents: 'Документы и исследования', payments: 'Платежи',
  bonuses: 'Бонусы', notifications: 'Уведомления',
};
export type Section = keyof typeof sections;

export function Records({ owner, protocol, clear, active, select }: { active: Section | 'plan'; select: (key: Section | 'plan') => void; owner: RecordKey; protocol?: string; clear: () => void }) {
  const plan = active === 'plan';
  const [expanded, setExpanded] = useState<string>();
  const [linked, setLinked] = useState<string>();
  const id = protocol ?? linked;
  const section = active === 'plan' ? 'protocols' : active;
  const query = useQuery({
    queryKey: ['card', owner, section], enabled: !plan, gcTime: 0, retry: false,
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
  const protocols = result?.section === 'protocols' ? result.data.filter(p => p.final && belongs(p, owner) && (!id || p.id === id)) : [];
  const items = result?.section === 'protocols' ? protocols.map(p =>
    <Card key={p.id}>
      <SourceBadge source={p.source} />
      <Text style={font.h2}>{p.title}</Text>
      <Text style={font.small}>{p.doctorName} · {p.createdAt.slice(0,10)}</Text>
      {p.source === 'local' && !p.syncedToMis && <Text style={font.small}>Хранится отдельно от МИС</Text>}
      {!id && protocols.length > 1 &&
        <ChoiceChip label={expanded === p.id ? 'Свернуть' : 'Читать протокол'} selected={expanded === p.id}
          onPress={() => setExpanded(expanded === p.id ? undefined : p.id)} />}
      {(expanded === p.id || protocols.length === 1) && [...p.sections].sort((a,b) => a.order - b.order).map(s => <View key={s.order} style={{ gap: space.sm, padding: space.md, backgroundColor: colors.tint, borderRadius: radius.md }}>
        <Text style={{ ...font.h2, color: colors.primary }}>{s.title}</Text>
        {s.fields.filter(f => f.value?.trim()).map(f => <View key={f.key}>
          <Text style={font.small}>{f.label}</Text>
          <Text style={font.body}>{f.value}{f.unit ? ' ' + f.unit : ''}</Text>
        </View>)}
      </View>)}
    </Card>) :
    result?.section === 'documents' ? result.data.filter(d => d.branchId === owner.branchId).map(d =>
      <Card key={d.id}><SourceBadge source={d.source} /><Text style={font.h2}>{d.title}</Text>
        <Text style={font.small}>{d.date} · {d.mimeType} · Предпросмотр недоступен</Text></Card>) :
    result?.section === 'payments' ? result.data.filter(p => p.branchId === owner.branchId).map(p =>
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
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
      <ChoiceChip label="Мой план" selected={plan} onPress={() => { clear(); setLinked(undefined); select('plan'); }} />
      {(Object.keys(sections) as Section[]).map(k => <ChoiceChip key={k} label={sections[k]} selected={!plan && section === k} onPress={() => { clear(); setLinked(undefined); select(k); }} />)}
    </View>
    {plan ? <Plan owner={owner} openProtocol={pid => { setLinked(pid); select('protocols'); }} /> : <>
    {!!id && <ChoiceChip label="Все протоколы" selected={false} onPress={() => { clear(); setLinked(undefined); }} />}
    {section === 'notifications' && <Text style={font.small}>По всем филиалам аккаунта</Text>}
    {query.isPending ? <Loading /> : query.isError ?
      query.error instanceof ApiError && query.error.status === 404 ? <Empty text="Раздел пока недоступен. Уточните информацию в клинике." /> :
        <ErrorState error={query.error} onRetry={() => query.refetch()} /> :
      items.length ? <>{section === 'notifications' && result && <SourceBadge source={result.meta.source} />}{items}</> :
        <>{result && <SourceBadge source={result.meta.source} />}<Empty text={id ? 'Этот протокол пока недоступен в выбранном филиале.' : 'Пока нет данных в этом разделе.'} /></>}
    </>}
  </>;
}
