import { confirm } from '@/ui';

import { auth } from './index';

export async function confirmSignOut(): Promise<void> {
  const ok = await confirm({
    title: 'Çıkış yapılsın mı?', confirmLabel: 'Çıkış yap', destructive: true,
    message: 'Ürünler, satışlar, müşteriler, yarım kalan işler ve yedekler bu telefonda kalır. Yeniden giriş için internet gerekir.',
  });
  if (ok) await auth.signOut();
}
