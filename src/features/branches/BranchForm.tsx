import { useState, type ReactNode } from 'react';

import { BRANCH_KIND_LABELS, saveBranch, type Branch, type BranchKind } from '@/services/branches';
import { Button, Card, Field, FieldShell, Screen, Segmented, useAction } from '@/ui';

const KINDS = (['branch', 'warehouse'] as const).map((value) => ({ value, label: BRANCH_KIND_LABELS[value] }));

export function BranchForm({ branch, onSaved, children }: { branch?: Branch; onSaved: (id: number) => void; children?: ReactNode }) {
  const [name, setName] = useState(branch?.name ?? '');
  const [kind, setKind] = useState<BranchKind>(branch?.kind ?? 'branch');
  const [address, setAddress] = useState(branch?.address ?? '');
  const [tried, setTried] = useState(false);
  const { busy, run } = useAction();
  const changed = !branch || name.trim() !== branch.name || kind !== branch.kind || address.trim() !== (branch.address ?? '');

  const save = async () => {
    setTried(true);
    if (!name.trim()) return;
    const id = await run((db) => saveBranch(db, { name, kind, address }, branch?.id));
    if (id !== undefined) onSaved(id);
  };
  return (
    <Screen footer={<Button title={branch ? 'Değişiklikleri kaydet' : 'Kaydet'} icon="checkmark" loading={busy} disabled={!changed} onPress={() => void save()} />}>
      <Card style={{ gap: 14 }}>
        <Field label="Ad" required value={name} onChangeText={setName} maxLength={60} placeholder={kind === 'warehouse' ? 'Örneğin: Arka depo' : 'Örneğin: Çarşı şubesi'} error={tried && !name.trim() ? 'Bir ad yazın.' : null} />
        <FieldShell label="Tür" hint="Tür yalnızca ayırt etmek içindir; depodan da satış yapılabilir."><Segmented options={KINDS} value={kind} onChange={setKind} /></FieldShell>
        <Field label="Adres" value={address} onChangeText={setAddress} multiline placeholder="İsteğe bağlı" />
      </Card>
      {children}
    </Screen>
  );
}
