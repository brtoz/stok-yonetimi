import { StyleSheet } from 'react-native';

/** GDD 15.2 renk paleti */
export const colors = {
  primary: '#315CEB',
  primaryLight: '#5277F5',
  primarySoft: '#EAF0FF',
  background: '#F5F7FB',
  card: '#FFFFFF',
  text: '#111827',
  textMuted: '#6B7280',
  success: '#16A34A',
  successSoft: '#E7F6EC',
  warning: '#E58A16',
  warningSoft: '#FDF3E3',
  /** Açık zeminde okunabilir uyarı metni */
  warningText: '#9A5B0B',
  danger: '#DC2626',
  dangerSoft: '#FDECEC',
  border: '#E5E7EB',
} as const;

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 } as const;
export const radius = { sm: 10, md: 14, lg: 18, full: 999 } as const;
export const TOUCH = 48;

export type Tone = 'primary' | 'success' | 'warning' | 'danger' | 'neutral';
export const toneColors: Record<Tone, { fg: string; bg: string }> = {
  primary: { fg: colors.primary, bg: colors.primarySoft },
  success: { fg: '#12803B', bg: colors.successSoft },
  warning: { fg: colors.warningText, bg: colors.warningSoft },
  danger: { fg: colors.danger, bg: colors.dangerSoft },
  neutral: { fg: '#4B5563', bg: '#EEF0F4' },
};

export const typography = StyleSheet.create({
  title: { fontSize: 24, fontWeight: '700', color: colors.text },
  heading: { fontSize: 17, fontWeight: '700', color: colors.text },
  body: { fontSize: 15, color: colors.text },
  strong: { fontSize: 15, fontWeight: '600', color: colors.text },
  small: { fontSize: 13, color: colors.textMuted },
  value: { fontSize: 20, fontWeight: '700', color: colors.text, fontVariant: ['tabular-nums'] },
});
