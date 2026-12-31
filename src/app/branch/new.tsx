import { router, Stack } from 'expo-router';

import { BranchForm } from '@/features/branches/BranchForm';
import { toast } from '@/ui';

export default function NewBranch() {
  return (
    <>
      <Stack.Screen options={{ title: 'Yeni şube veya depo' }} />
      <BranchForm onSaved={(id) => { toast('Kaydedildi'); router.replace({ pathname: '/branch/[id]', params: { id: String(id) } }); }} />
    </>
  );
}
