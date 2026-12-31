import { formatDay, maskDay, parseDayText, toDay } from '@/lib/dates';
import { listBranches, type Branch } from '@/services/branches';
import { getSettings } from '@/services/settings';

import { Chip, ChipRow } from './base';
import { Field, SelectField, type FieldProps } from './form';
import { useQuery } from './hooks';

export interface BranchState { branches: Branch[]; activeId: number; active: Branch | undefined; /** Tek şube varken ekranlar şubeden söz etmez */ multi: boolean }
export function useBranches(): BranchState | undefined {
  return useQuery(async (db) => {
    const branches = await listBranches(db);
    const { activeBranchId } = await getSettings(db);
    return { branches, activeId: activeBranchId, active: branches.find((b) => b.id === activeBranchId), multi: branches.length > 1 };
  }).data;
}

/** Listelerde şube süzgeci; null: bütün şubeler. Tek şube varken görünmez. */
export function BranchFilter({ value, onChange }: { value: number | null; onChange: (id: number | null) => void }) {
  const state = useBranches();
  if (!state?.multi) return null;
  return (
    <ChipRow>
      <Chip label="Tüm şubeler" selected={value === null} onPress={() => onChange(null)} />
      {state.branches.map((b) => <Chip key={b.id} label={b.name} selected={value === b.id} onPress={() => onChange(b.id)} />)}
    </ChipRow>
  );
}

/** Formda işlem yapılacak şube. Tek şube varken görünmez. */
export function BranchField({ label = 'Şube', value, onChange, exclude, error }: { label?: string; value: number | null; onChange: (id: number) => void; exclude?: number | null; error?: string | null }) {
  const state = useBranches();
  if (!state?.multi) return null;
  return (
    <SelectField label={label} error={error} value={value ?? undefined} onChange={onChange}
      options={state.branches.filter((b) => b.id !== exclude).map((b) => ({ value: b.id, label: b.name, icon: b.kind === 'warehouse' ? 'cube-outline' : 'storefront-outline' }))} />
  );
}

/** SKT girişi. Metni üst bileşen tutar; değeri `parseDayText` ile okuyun. Geçersiz metinde hata kendiliğinden görünür. */
export function ExpiryField({ value, onChangeText, error, label = 'Son kullanma tarihi', ...props }: FieldProps) {
  const day = parseDayText(value);
  const invalid = value.length >= 6 && !day ? 'Tarihi gün.ay.yıl olarak yazın.' : null;
  return (
    <Field {...props} label={label} value={value} onChangeText={(text) => onChangeText(maskDay(text))} keyboardType="decimal-pad" placeholder="GG.AA.YYYY" selectTextOnFocus maxLength={10}
      error={error ?? invalid} hint={day ? `${formatDay(day)}${day < toDay() ? ' · tarihi geçmiş' : ''}` : props.hint ?? 'Ambalajda yalnız ay ve yıl varsa 12.27 gibi yazın.'} />
  );
}
