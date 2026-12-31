import { Tabs } from 'expo-router';

import { colors } from '@/theme';
import { Icon } from '@/ui';

const TABS = [
  ['index', 'Ana Sayfa', 'home'],
  ['products', 'Ürünler', 'cube'],
  ['transactions', 'İşlemler', 'swap-horizontal'],
  ['reports', 'Raporlar', 'bar-chart'],
  ['more', 'Diğer', 'grid'],
] as const;

export default function TabsLayout() {
  return (
    <Tabs screenOptions={{
      headerShown: false, tabBarActiveTintColor: colors.primary, tabBarInactiveTintColor: colors.textMuted,
      tabBarStyle: { backgroundColor: colors.card, borderTopColor: colors.border }, tabBarLabelStyle: { fontSize: 11, fontWeight: '600' },
    }}>
      {TABS.map(([name, title, icon]) => (
        <Tabs.Screen key={name} name={name} options={{ title, tabBarIcon: ({ focused, color }) => <Icon name={focused ? icon : `${icon}-outline`} size={23} color={String(color)} /> }} />
      ))}
    </Tabs>
  );
}
