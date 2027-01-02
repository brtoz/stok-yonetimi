import { router, usePreventRemove } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { formatDay, toDay } from '@/lib/dates';
import { moneyToInput, parseMoney } from '@/lib/numbers';
import { addOpeningDebt, findSimilarCustomers, saveCustomer, type Customer } from '@/services/customers';
import { spacing } from '@/theme';
import { Button, Card, confirm, DateField, Field, MoneyField, Notice, Screen, toast, Txt, useAction, useDebounced, useQuery } from '@/ui';

const EMPTY = { name: '', phone: '', limit: '', address: '', note: '', opening: '' };

/** `opening`: kâğıt defterden art arda aktarım; kayıttan sonra sıradaki müşteriye geçilebilir. */
export function CustomerForm({ customer, opening, onSaved }: { customer?: Customer; opening?: boolean; onSaved: (id: number) => void }) {
  const [initial] = useState(customer ? {
    ...EMPTY, name: customer.name, phone: customer.phone ?? '', limit: moneyToInput(customer.credit_limit), address: customer.address ?? '', note: customer.note ?? '',
  } : EMPTY);
  const [form, setForm] = useState(initial);
  const [saved, setSaved] = useState(false);
  const [day, setDay] = useState(toDay());
  const [submitted, setSubmitted] = useState(false);
  const [added, setAdded] = useState(0);
  const { busy, run } = useAction();
  const set = (key: keyof typeof EMPTY) => (value: string) => setForm((f) => ({ ...f, [key]: value }));

  const allowLeave = usePreventRemove(!saved && JSON.stringify(form) !== JSON.stringify(initial), ({ repeat }) => {
    void confirm({ title: 'Değişiklikler kaydedilmedi', message: 'Çıkarsanız girdiğiniz bilgiler silinir.', confirmLabel: 'Çık', destructive: true })
      .then((ok) => { if (ok) { setSaved(true); repeat(); } });
  });

  const lookup = useDebounced(`${form.name.trim()}\n${form.phone.trim()}`);
  const similar = useQuery((db) => {
    const [name, phone] = lookup.split('\n');
    return name || phone ? findSimilarCustomers(db, { name, phone }, customer?.id) : Promise.resolve([]);
  }, [lookup, customer?.id]).data;

  const limit = form.limit.trim() ? parseMoney(form.limit) : null;
  const debt = form.opening.trim() ? parseMoney(form.opening) : null;
  const errors = {
    name: form.name.trim() ? null : 'Müşteri adını yazın.',
    limit: form.limit.trim() && (limit === null || limit < 0) ? 'Geçerli bir tutar yazın.' : null,
    opening: form.opening.trim() ? (debt === null || debt < 0 ? 'Geçerli bir tutar yazın.' : null) : opening ? 'Defterdeki borcu yazın.' : null,
  };
  // Son müşteriden sonra açılan boş form kaydedilmez, aktarım biter.
  const done = added > 0 && Object.values(form).every((v) => !v.trim());
  const save = async (next: boolean) => {
    if (done && !next) return router.replace('/customers');
    setSubmitted(true);
    if (errors.name || errors.limit || errors.opening) return toast('İşaretli alanları düzeltin.', 'danger');
    const { name, phone, address, note } = form;
    const same = await run((db) => findSimilarCustomers(db, { name, phone }, customer?.id));
    if (!same) return;
    if (same.length && !(await confirm({
      title: 'Benzer bir müşteri var', confirmLabel: 'Yine de kaydet', cancelLabel: 'Geri dön',
      message: `${same.map((c) => `${c.name}${c.phone ? ` (${c.phone})` : ''}`).join(', ')} kayıtlı. Aynı kişiyse yeni kayıt açmayın; borç ikiye bölünür.`,
    }))) return;
    const id = await run((db) => db.tx(async (tx) => {
      const saved = await saveCustomer(tx, { name, phone, address, note, creditLimit: limit, promisedDay: customer?.promised_day }, customer?.id);
      if (debt) await addOpeningDebt(tx, { customerId: saved, amount: debt, day, note: 'Defterden aktarıldı' });
      return saved;
    }));
    if (id === undefined) return;
    toast(customer ? 'Müşteri güncellendi.' : debt ? `${name.trim()} borcuyla birlikte eklendi.` : 'Müşteri eklendi.');
    if (!next) {
      setSaved(true);
      allowLeave();
      return onSaved(id);
    }
    setForm(EMPTY);
    setSubmitted(false);
    setAdded(added + 1);
  };

  return (
    <Screen footer={(
      <>
        {opening ? <Button title="Kaydet ve sıradakine geç" icon="arrow-forward" loading={busy} onPress={() => void save(true)} /> : null}
        <Button kind={opening ? 'secondary' : 'primary'} title={done ? 'Aktarımı bitir' : opening ? 'Kaydet ve bitir' : 'Kaydet'} loading={busy} onPress={() => void save(false)} />
      </>
    )}>
      {opening ? <Notice icon="book-outline" text={added ? `${added} müşteri aktarıldı. Sıradakini yazın.` : 'Her müşterinin defterde kalan borcunu tek tutar olarak yazın. Bu borç ciroya ve kasaya girmez.'} /> : null}
      <Field key={`name${added}`} label="Müşteri adı" required value={form.name} onChangeText={set('name')} autoFocus={!customer} autoCapitalize="words" autoComplete="off" maxLength={80} error={submitted ? errors.name : null} />
      {similar?.length ? <Notice tone="warning" text={`${similar.map((c) => `${c.name}${c.phone ? ` (${c.phone})` : ''}`).join(', ')} zaten kayıtlı. Farklı kişiyse adına ayırt edici bir ek yazın.`} /> : null}
      {customer ? null : (
        <Card>
          <MoneyField label={opening ? 'Defterdeki borç' : 'Defterdeki borç (isteğe bağlı)'} required={opening} value={form.opening} onChangeText={set('opening')} error={submitted || form.opening.trim() ? errors.opening : null}
            hint={opening ? undefined : 'Kâğıt defterden devreden borç varsa yazın.'} />
          {opening || form.opening.trim() ? (
            <>
              <DateField label="Borcun tarihi" value={day} max={toDay()} min="2000-01-01" onChange={setDay} />
              <Txt variant="small">{day === toDay() ? 'Borcun ne kadar eski olduğunu görmek için defterdeki tarihi seçin.' : `Borç ${formatDay(day)} tarihinden beri açık sayılır.`}</Txt>
            </>
          ) : null}
        </Card>
      )}
      <Field label="Telefon (isteğe bağlı)" value={form.phone} onChangeText={set('phone')} keyboardType="phone-pad" autoComplete="off" maxLength={24} hint="Arama ve hatırlatma mesajı için kullanılır." />
      <MoneyField label="Veresiye sınırı (isteğe bağlı)" value={form.limit} onChangeText={set('limit')} error={errors.limit} hint="Borç bu tutarı aşınca satışta uyarı gösterilir, satış engellenmez." />
      <Field label="Adres (isteğe bağlı)" value={form.address} onChangeText={set('address')} multiline autoComplete="off" />
      <Field label="Not (isteğe bağlı)" value={form.note} onChangeText={set('note')} multiline hint="Yalnızca siz görürsünüz." />
      <View style={{ height: spacing.sm }} />
    </Screen>
  );
}
