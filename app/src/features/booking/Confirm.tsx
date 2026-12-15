import { useReducedMotion } from '../../ui/Identity';
import { findExisting, sameSlot, waitForResponse } from './recovery';
import { uuid } from 'expo';
import { router } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Modal, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { Appointment, CreateAppointmentRequest, GuestBookingRequest, GuestBookingResponse, OtpRequestResponse } from '../../../../contracts/api';
import { normalizePhone, requestCode, useHealth } from '../../api/auth';
import { api, ApiError } from '../../api/client';
import { useClinics } from '../../api/public';
import { useSession } from '../../auth/session';
import { Button, Card, ChoiceChip, Field } from '../../ui/Controls';
import { SourceBadge, TestCardBadge } from '../../ui/SourceBadge';
import { space, useTheme } from '../../ui/theme';
import { useI18n } from '../../i18n';

type Props = { slot: Omit<CreateAppointmentRequest, 'idempotencyKey'>; summary: string; close: () => void; demo: boolean };

export function Confirm({ slot, summary, close, demo }: Props) {
  const { colors, font } = useTheme();
  const { t } = useI18n();
  const reduced = useReducedMotion();
  const session = useSession(s => s.session);
  const ready = useSession(s => s.ready);
  const health = useHealth();
  const training = health.data?.data.demoMode ?? demo;
  const clinic = useClinics().data?.data.find(c => c.branchId === slot.branchId);
  const cache = useQueryClient();
  const [phone, setPhone] = useState('');
  const [otp, setOtp] = useState<OtpRequestResponse>();
  const [code, setCode] = useState('');
  const [ticket, setTicket] = useState('');
  const [name, setName] = useState('');
  const [birth, setBirth] = useState('');
  const [sex, setSex] = useState<'male' | 'female'>();
  const [resident, setResident] = useState(true);
  const [document, setDocument] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Appointment>();
  const [found, setFound] = useState(false);
  const [taken, setTaken] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const lock = useRef(false);
  const [idempotencyKey] = useState(() => uuid.v4());
  const [issued, setIssued] = useState(false);
  const [temporary, setTemporary] = useState('');
  const [revealed, setRevealed] = useState(false);
  const guest = !session;
  const demoPhone = health.data?.data.demo?.guestPhone;
  const digits = normalizePhone(phone);
  const form = guest && !!ticket;
  const valid = !guest || (!otp ? /^7\d{10}$/.test(digits) : !ticket ? /^\d{4,8}$/.test(code) :
    !!sex && name.trim().split(/\s+/).length >= 2 && /^\d{2}\.\d{2}\.\d{4}$/.test(birth)
      && (resident ? /^\d{12}$/.test(document) : /^[A-Z0-9]{5,20}$/i.test(document)));

  async function checkExisting() {
    if (lock.current || session?.activeRole !== 'patient') return;
    lock.current = true;
    setBusy(true);
    try {
      const response = await waitForResponse(api.get<Appointment[]>('/patient/appointments?scope=upcoming&branchId=' + slot.branchId));
      const visit = findExisting(response.data, slot);
      if (visit) {
        setFound(true);
        setResult(visit);
      } else setError(t('booking.noMatch'));
    } catch {
      setError(t('booking.loadVisitsFailed'));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  async function submit() {
    if (lock.current || !valid || session?.activeRole === 'doctor' || taken || unknown || result) return;
    lock.current = true;
    setBusy(true);
    setError('');
    let writing = false;
    try {
      if (guest && !otp) {
        setOtp(await waitForResponse(requestCode('patient', digits, 'booking')));
        return;
      }
      if (guest && otp && !ticket) {
        const verified = await waitForResponse(api.post<{ bookingTicket: string }>('/auth/otp/verify', { otpId: otp.otpId, code }));
        if (!verified.data.bookingTicket) throw new Error();
        setTicket(verified.data.bookingTicket);
        setCode('');
        return;
      }
      const request = { ...slot, idempotencyKey };
      let visit: Appointment;
      writing = true;
      if (guest && sex) {
        const body: GuestBookingRequest = { ...request, bookingTicket: ticket, fullName: name.trim(), birthDate: birth,
          sex, resident, ...(resident ? { iin: document } : { passport: document }) };
        const response = await waitForResponse(api.post<GuestBookingResponse>('/booking/guest', body));
        visit = response.data.appointment;
        setIssued(!!response.data.passwordIssued);
        if (training && response.data.demoPassword) setTemporary(response.data.demoPassword);
        await useSession.getState().setSession(response.data.session);
      } else if (session) {
        visit = (await waitForResponse(api.post<Appointment>('/patient/appointments', request))).data;
      } else return;
      if (!sameSlot(visit, slot)) throw new Error();
      setResult(visit);
      void cache.invalidateQueries({ queryKey: ['slots', slot.branchId], refetchType: 'none' });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'SLOT_TAKEN') {
        setTaken(true);
        setError(t('booking.slotTaken'));
        void cache.invalidateQueries({ queryKey: ['slots', slot.branchId], refetchType: 'none' });
      } else if (writing && (!(e instanceof ApiError) || !e.status || e.status >= 500 || e.code === 'CONFLICT' || e.code === 'INTERNAL')) {
        setUnknown(true);
        setError(t('booking.unknownResult'));
      } else setError(e instanceof ApiError ? e.message : t('booking.continueFailed'));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  const done = () => {
    close();
    for (const k of ['visits', 'plan']) void cache.invalidateQueries({ queryKey: [k] });
    router.replace({ pathname: '/patient', params: { branchId: slot.branchId } });
  };
  const back = () => { if (!lock.current) { if (result) done(); else { close(); if (taken) void cache.invalidateQueries({ queryKey: ['slots', slot.branchId] }); } } };
  return <Modal visible animationType={reduced ? 'none' : 'fade'} onRequestClose={back}>
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScrollView automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: space.lg, gap: space.lg }}>
        <Text style={font.title}>{found ? t('booking.found') : result ? t('booking.created') : t('booking.confirmTitle')}</Text>
        <Card>
          {training && <TestCardBadge />}
          {result && <SourceBadge source={result.source} />}
          <View style={{ borderLeftWidth: 4, borderLeftColor: clinic?.accentColor ?? colors.primary, paddingLeft: space.sm }}>
            <Text style={font.small}>{clinic ? clinic.tenantName + ' · ' + clinic.name : t('booking.branchFallback', { id: slot.branchId })}</Text>
            <Text style={font.h2}>{summary}</Text>
          </View>
          <Text style={font.small}>{training ? t('booking.trainingNote') :
            result ? result.source === 'live' ? t('booking.registered') : t('booking.savedLocal') : t('booking.willReach')}</Text>
        </Card>
        {result && issued && <Card>
          <Text style={font.h2}>{training ? t('booking.tempPassword') : t('booking.setPassword')}</Text>
          <Text style={font.body}>{training ? t('booking.tempPasswordText') : t('booking.setPasswordText')}</Text>
          {!!temporary && <ChoiceChip label={revealed ? t('booking.hideDemoPassword') : t('booking.showDemoPassword')} selected={revealed} onPress={() => setRevealed(!revealed)} />}
          {!!temporary && revealed && <Text style={font.body}>{temporary}</Text>}
          {!training && <ChoiceChip label={t('booking.setPasswordInProfile')} selected={false} onPress={() => { close(); router.replace('/profile'); }} />}
        </Card>}
        {result ? <Button label={t('booking.myVisits')} onPress={done} /> : <>
          {session?.activeRole === 'doctor' ? <Text style={font.body}>{t('booking.switchRole')}</Text> : <>
            {guest && !otp && <>
              <Field label={t('booking.phone')} keyboardType="phone-pad" value={phone} onChangeText={setPhone} placeholder="+7" />
              {!!demoPhone && <ChoiceChip label={t('booking.useTestPhone')} selected={digits === demoPhone} onPress={() => setPhone(demoPhone)} />}
            </>}
            {guest && otp && !ticket && <>
              <Text style={font.body}>{otp.demoCode ? t('booking.mockCode', { code: otp.demoCode }) : t('booking.enterCode')}</Text>
              <Field label={t('booking.code')} keyboardType="number-pad" value={code} onChangeText={setCode} maxLength={8} />
              {!busy && <ChoiceChip label={t('booking.changePhone')} selected={false} onPress={() => { setOtp(undefined); setCode(''); setError(''); }} />}
            </>}
            {form && !unknown && !taken && <>
              <Field label={t('booking.fullName')} value={name} onChangeText={setName} autoComplete="off" />
              <Field label={t('booking.birthDate')} placeholder={t('booking.birthPlaceholder')} keyboardType="number-pad" value={birth}
                onChangeText={v => setBirth(v.replace(/\D/g, '').slice(0,8).replace(/^(\d{2})(\d)/,'$1.$2').replace(/^(\d{2}\.\d{2})(\d)/,'$1.$2'))} />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
                <ChoiceChip label={t('booking.female')} selected={sex === 'female'} onPress={() => setSex('female')} />
                <ChoiceChip label={t('booking.male')} selected={sex === 'male'} onPress={() => setSex('male')} />
              </View>
              <ChoiceChip label={resident ? t('booking.resident') : t('booking.nonResident')} selected={false}
                onPress={() => { setResident(!resident); setDocument(''); }} />
              <Field label={resident ? t('booking.iinField') : t('booking.passportField')} keyboardType={resident ? 'number-pad' : 'default'}
                value={document} secureTextEntry autoComplete="off" maxLength={resident ? 12 : 20} onChangeText={setDocument} />
            </>}
            {!!error && <Text accessibilityRole="alert" style={{ ...font.body, color: colors.danger }}>{error}</Text>}
            {unknown && !guest && <Button label={t('booking.checkMine')} busy={busy} onPress={checkExisting} />}
            {unknown && guest && <Text style={font.body}>{t('booking.unknownGuest')}</Text>}
            {!unknown && !taken && <Button busy={busy} disabled={!ready || !valid} onPress={submit}
              label={!guest || form ? t('booking.confirm') : otp ? t('booking.verifyCode') : t('booking.getCode')} />}
            {guest && !busy && <ChoiceChip label={t('booking.haveProfile')} selected={false} onPress={() => { close(); router.push('/login'); }} />}
          </>}
          {!busy && <ChoiceChip label={t('booking.backToSchedule')} selected={false} onPress={back} />}
        </>}
      </ScrollView>
    </SafeAreaView>
  </Modal>;
}
