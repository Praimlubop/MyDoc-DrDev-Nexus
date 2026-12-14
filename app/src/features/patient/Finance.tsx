import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Linking, Text, View } from 'react-native';
import type { Appointment, BonusAccount, CheckoutRequest, CheckoutResponse, Payment } from '../../../../contracts/api';
import { useMe } from '../../api/auth';
import { api, ApiError, GATEWAY_URL } from '../../api/client';
import { Button, Card, ChoiceChip } from '../../ui/Controls';
import { SourceBadge } from '../../ui/SourceBadge';
import { ErrorState, Loading } from '../../ui/States';
import { dateTimeAlmaty } from '../../ui/format';
import { usePatientPreferences } from './PatientPreferences';
import { patientDate } from './patientLanguage';
import { radius, space, useTheme } from '../../ui/theme';
import { waitForResponse } from '../booking/recovery';
import { estimate, ownPayment, safeFile, validCheckout } from './financeRules';
import { belongs, canMove, type RecordKey } from './rules';

const money = (value: number, locale: string) => value.toLocaleString(locale) + ' ₸';

export function FileAction({ url, receipt, updatedAt, refresh }: {
  url?: string | null; receipt: boolean; updatedAt?: number; refresh?: () => Promise<unknown>;
}) {
  const { font } = useTheme();
  const { t } = usePatientPreferences();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const href = safeFile(url, receipt, GATEWAY_URL);
  if (!href) return <Text style={font.small}>{t(receipt ? 'receiptMissing' : 'protectedLinkMissing')}</Text>;
  async function open() {
    if (!href || busy) return;
    setError('');
    setBusy(true);
    try {
      if (updatedAt && refresh && Date.now() - updatedAt >= 14 * 60_000) {
        await refresh();
        setError(t('linkExpired'));
      } else {
        await Linking.openURL(href);
      }
    } catch {
      setError(t('fileFailed'));
    } finally { setBusy(false); }
  }
  return <>
    <Text style={font.small}>{t(receipt ? 'receiptHint' : 'sampleHint')}</Text>
    <Button label={t(receipt ? 'openReceipt' : 'openSample')} busy={busy} onPress={open} />
    {!!error && <Text accessibilityRole="alert" style={font.small}>{error}</Text>}
  </>;
}

export function Bonuses({ account }: { account: BonusAccount }) {
  const { colors, font } = useTheme();
  const { t, locale } = usePatientPreferences();
  return <Card>
    <SourceBadge source={account.source} hideLive={false} />
    <View style={{ gap: space.xs, padding: space.lg, backgroundColor: colors.tint, borderRadius: radius.md }}>
      <Text style={font.body}>{t('bonusBalance')}</Text>
      <Text style={{ ...font.large, color: colors.primary }}>{account.balance.toLocaleString(locale)}</Text>
      {account.expiresAt && <Text style={font.small}>{t('bonusExpires')} · {patientDate(account.expiresAt, locale)}</Text>}
    </View>
    {account.source === 'mock' && <Text style={font.small}>{t('bonusTerms')}</Text>}
    <Text style={font.h2}>{t('bonusHistory')}</Text>
    {!account.history.length && <Text style={font.small}>{t('bonusEmpty')}</Text>}
    {account.history.map((h, i) => <View key={i} style={{ gap: space.xs, borderTopWidth: 1, borderColor: colors.border, paddingTop: space.md }}>
      <Text style={{ ...font.h2, color: h.amount > 0 ? colors.success : colors.text }}>{h.amount > 0 ? '+' : ''}{h.amount.toLocaleString(locale)}</Text>
      <Text style={font.body}>{h.reason}</Text>
      <Text style={font.small}>{patientDate(h.date, locale)}</Text>
    </View>)}
  </Card>;
}

function Checkout({ visit, payments, owner }: { visit: Appointment; payments: Payment[]; owner: RecordKey }) {
  const { colors, font } = useTheme();
  const { t, locale } = usePatientPreferences();
  const cache = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [result, setResult] = useState<CheckoutResponse>();
  const [error, setError] = useState('');
  const { simulated, due } = estimate(visit, payments);
  const available = !simulated && due > 0 && visit.status !== 'prepaid';
  async function pay() {
    if (locked.current || !confirm || !available || result) return;
    if (!canMove(visit, Date.now())) {
      setError(t('oldVisit'));
      return;
    }
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      const body: CheckoutRequest = { appointmentId: visit.id };
      const response = await waitForResponse(api.post<CheckoutResponse>('/patient/payments/checkout', body));
      if (response.meta.source !== 'mock' || !validCheckout(response.data, visit.id)) throw new Error();
      setResult(response.data);
    } catch (e) {
      setError(e instanceof ApiError && [404, 409].includes(e.status) ? e.message :
        t('unknownCheckout'));
    } finally {
      setConfirm(false);
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['card', owner, 'payments'] }),
        cache.invalidateQueries({ queryKey: ['visits', owner, 'upcoming'] }),
      ]);
      locked.current = false;
      setBusy(false);
    }
  }
  return <Card>
    <SourceBadge source="mock" />
    <Text style={{ ...font.h2, color: colors.primary }}>{patientDate(visit.day, locale)} · {visit.timeFrom}</Text>
    <Text style={font.body}>{visit.services.map(s => s.name).join(', ') || visit.doctorName}</Text>
    {result ? <View accessibilityLiveRegion="polite" style={{ gap: space.sm }}>
      <Text style={font.h2}>{t(result.status === 'already_paid' ? 'alreadyPaid' : 'simulated')} · {money(result.amount, locale)}</Text>
      <Text style={font.body}>{result.note}</Text>
      {result.paidAt && <Text style={font.small}>{dateTimeAlmaty(result.paidAt)}</Text>}
    </View> : simulated ? <Text style={font.body}>{t('simulatedNoCharge')}</Text> :
      !available ? <Text style={font.body}>{t(visit.totalPrice <= 0 ? 'noPrice' : 'prepaidDemoBlock')}</Text> : <>
        <Text style={font.h2}>{t('remaining')} · {money(due, locale)}</Text>
        <Text style={font.small}>{t('demoCash')}</Text>
        {confirm ? <>
          <Text style={font.body}>{t('demoConfirmation')}</Text>
          <Button label={t('confirmDemo')} onPress={pay} busy={busy} />
          {!busy && <ChoiceChip selected={false} label={t('notNow')} onPress={() => setConfirm(false)} />}
        </> : <Button label={t('demoPay')} busy={busy} onPress={() => setConfirm(true)} />}
      </>}
    {!!error && <Text accessibilityRole="alert" style={font.body}>{error}</Text>}
  </Card>;
}

export function Finance({ owner, data }: { owner: RecordKey; data: Payment[] }) {
  const { font } = useTheme();
  const { t, locale } = usePatientPreferences();
  const records = useMe().data?.data.patient?.records;
  // CheckoutRequest несёт только номер записи. Номера записей уникальны внутри клиники, а карточку шлюз находит сам
  // среди карточек сессии. Неоднозначность возможна только между клиниками — тогда не отправляем запрос.
  const allowed = !!records?.length && records.every(r => r.tenantId === owner.tenantId);
  const visits = useQuery({
    queryKey: ['visits', owner, 'upcoming'], gcTime: 0, retry: false, enabled: allowed,
    queryFn: () => waitForResponse(api.get<Appointment[]>('/patient/appointments?scope=upcoming&branchId=' + owner.branchId)),
  });
  const payments = data.filter(p => ownPayment(p, owner));
  const upcoming = visits.data?.data.filter(v => belongs(v, owner) && canMove(v, visits.dataUpdatedAt)) ?? [];
  return <>
    <Text accessibilityRole="header" style={font.h2}>{t('upcoming')}</Text>
    {!allowed ? <Text style={font.small}>{t('demoOnlyOneClinic')}</Text> :
      visits.isPending ? <Loading /> : visits.isError ? <ErrorState error={visits.error} onRetry={() => visits.refetch()} /> :
      upcoming.length ? upcoming.map(v => <Checkout key={v.id} owner={owner} visit={v} payments={payments} />) :
      <Text style={font.small}>{t('noPayable')}</Text>}
    <Text accessibilityRole="header" style={font.h2}>{t('paymentHistory')}</Text>
    {!payments.length && <Text style={font.small}>{t('noPayments')}</Text>}
    {payments.map(p => <Card key={p.id}>
      <SourceBadge source={p.source} hideLive={false} />
      <Text style={font.h2}>{t(p.kind)} · {money(p.amount, locale)}</Text>
      <Text style={font.small}>{patientDate(p.date, locale)}{p.appointmentId ? ' · ' + t('visitNumber') + ' ' + p.appointmentId : ''}</Text>
      {p.hasReceipt ? <FileAction url={p.receiptUrl} receipt /> :
        <Text style={font.small}>{t(p.source === 'mock' ? 'receiptMock' : 'noReceipt')}</Text>}
    </Card>)}
  </>;
}
