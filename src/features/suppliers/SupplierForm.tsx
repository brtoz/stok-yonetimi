import { useState } from 'react';

import { saveSupplier, type Supplier } from '@/services/suppliers';
import { Button, Field, Screen, toast, useAction } from '@/ui';

export function SupplierForm({ supplier, onSaved }: { supplier?: Supplier; onSaved: (id: number) => void }) {
  const [form, setForm] = useState({
    name: supplier?.name ?? '', contactPerson: supplier?.contact_person ?? '', phone: supplier?.phone ?? '', email: supplier?.email ?? '',
    address: supplier?.address ?? '', taxNumber: supplier?.tax_number ?? '', description: supplier?.description ?? '',
  });
  const [submitted, setSubmitted] = useState(false);
  const { busy, run } = useAction();
  const set = (key: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [key]: value }));

  const errors = {
    name: form.name.trim() ? null : 'Firma adını girin.',
    email: !form.email.trim() || /^\S+@\S+\.\S+$/.test(form.email.trim()) ? null : 'Geçerli bir e-posta adresi girin.',
    taxNumber: !form.taxNumber.trim() || /^\d{10,11}$/.test(form.taxNumber.trim()) ? null : 'Vergi numarası 10, T.C. kimlik numarası 11 haneli olmalıdır.',
  };
  const save = async () => {
    setSubmitted(true);
    if (errors.name || errors.email || errors.taxNumber) return toast('İşaretli alanları düzeltin.', 'danger');
    const id = await run((db) => saveSupplier(db, form, supplier?.id));
    if (id === undefined) return;
    toast(supplier ? 'Tedarikçi güncellendi.' : 'Tedarikçi eklendi.');
    onSaved(id);
  };

  return (
    <Screen footer={<Button title="Kaydet" loading={busy} onPress={save} />}>
      <Field label="Firma adı" required value={form.name} onChangeText={set('name')} autoFocus={!supplier} error={submitted ? errors.name : null} />
      <Field label="Yetkili kişi" value={form.contactPerson} onChangeText={set('contactPerson')} autoCapitalize="words" />
      <Field label="Telefon" value={form.phone} onChangeText={set('phone')} keyboardType="phone-pad" autoComplete="off" />
      <Field label="E-posta" value={form.email} onChangeText={set('email')} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} error={submitted ? errors.email : null} />
      <Field label="Vergi numarası" value={form.taxNumber} onChangeText={set('taxNumber')} keyboardType="number-pad" maxLength={11} error={submitted ? errors.taxNumber : null} />
      <Field label="Adres" value={form.address} onChangeText={set('address')} multiline />
      <Field label="Açıklama" value={form.description} onChangeText={set('description')} multiline />
    </Screen>
  );
}
