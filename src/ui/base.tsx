import Ionicons from '@expo/vector-icons/Ionicons';
import { HeaderHeightContext } from 'expo-router/react-navigation';
import { use, type ComponentProps, type ReactNode } from 'react';
import {
  ActivityIndicator, KeyboardAvoidingView, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View,
  type StyleProp, type TextProps, type TextStyle, type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors, radius, spacing, toneColors, TOUCH, typography, type Tone } from '@/theme';

export type IconName = ComponentProps<typeof Ionicons>['name'];
export const Icon = ({ name, size = 22, color = colors.text }: { name: string; size?: number; color?: string }) => (
  <Ionicons name={(name in Ionicons.glyphMap ? name : 'cube-outline') as IconName} size={size} color={color} />
);

export function Txt({ variant = 'body', color, style, ...props }: TextProps & { variant?: keyof typeof typography; color?: string }) {
  return <Text {...props} style={[typography[variant], color ? { color } : null, style]} />;
}

/** Tutar kesilmesin diye yazı boyutunu metin uzunluğuna göre küçültür (`adjustsFontSizeToFit` web'de çalışmaz). */
export const fitFont = (text: string, base: number, width: number) => ({ fontSize: Math.max(10, Math.min(base, Math.floor(width / (text.length * 0.58)))) });

interface ScreenProps {
  children: ReactNode;
  /** Alta sabitlenen eylem alanı (Kaydet düğmesi vb.) */
  footer?: ReactNode;
  /** false: içerik kaydırılmaz (FlatList içeren ekranlar) */
  scroll?: boolean;
  /** Başlıksız sekme ekranlarında üst güvenli alan */
  topInset?: boolean;
  onRefresh?: () => void;
  refreshing?: boolean;
  contentStyle?: StyleProp<ViewStyle>;
}
export function Screen({ children, footer, scroll = true, topInset, onRefresh, refreshing = false, contentStyle }: ScreenProps) {
  const insets = useSafeAreaInsets();
  // Klavye konumu pencereye göre gelir; ekran ise başlığın altından başlar. Fark verilmezse başlık kadar alan klavyenin altında kalır.
  const headerHeight = use(HeaderHeightContext) ?? 0;
  const top = topInset ? { paddingTop: insets.top + spacing.sm } : null;
  // Sekmelerde alt boşluğu sekme çubuğu, alt alanı olan ekranda o alan karşılar.
  const bottom = !footer && !topInset ? { paddingBottom: insets.bottom } : null;
  return (
    <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={headerHeight} style={styles.screen}>
      {scroll ? (
        <ScrollView
          contentContainerStyle={[styles.content, top, { paddingBottom: spacing.xl + (footer ? 0 : insets.bottom) }, contentStyle]}
          keyboardShouldPersistTaps="handled"
          refreshControl={onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} /> : undefined}>
          {children}
        </ScrollView>
      ) : (
        <View style={[styles.fill, top, bottom, contentStyle]}>{children}</View>
      )}
      {footer ? <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, spacing.md) }]}>{footer}</View> : null}
    </KeyboardAvoidingView>
  );
}

export function Card({ children, style, onPress, accessibilityLabel }: {
  children: ReactNode; style?: StyleProp<ViewStyle>; onPress?: () => void; accessibilityLabel?: string;
}) {
  if (!onPress) return <View style={[styles.card, style]}>{children}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress}
      style={({ pressed }) => [styles.card, style, pressed && styles.pressed]}>
      {children}
    </Pressable>
  );
}

export function Section({ title, action, children }: { title: string; action?: { label: string; onPress: () => void }; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <Txt variant="heading" accessibilityRole="header" style={styles.flex}>{title}</Txt>
        {action ? (
          <Pressable accessibilityRole="button" onPress={action.onPress} hitSlop={12}>
            <Txt variant="strong" color={colors.primary}>{action.label}</Txt>
          </Pressable>
        ) : null}
      </View>
      {children}
    </View>
  );
}

export type ButtonKind = 'primary' | 'secondary' | 'danger' | 'ghost';
export function Button({ title, onPress, icon, kind = 'primary', loading, disabled, style }: {
  title: string; onPress: () => void; icon?: IconName; kind?: ButtonKind; loading?: boolean; disabled?: boolean; style?: StyleProp<ViewStyle>;
}) {
  const fg = kind === 'primary' ? '#FFFFFF' : kind === 'danger' ? colors.danger : colors.primary;
  const off = disabled || loading;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ disabled: !!off, busy: !!loading }} disabled={off} onPress={onPress}
      style={({ pressed }) => [styles.button, styles[kind], pressed && styles.pressed, off && styles.disabled, style]}>
      {loading ? <ActivityIndicator color={fg} /> : (
        <>
          {icon ? <Icon name={icon} size={20} color={fg} /> : null}
          <Text style={[styles.buttonText, { color: fg }]} numberOfLines={2}>{title}</Text>
        </>
      )}
    </Pressable>
  );
}

export function IconButton({ name, label, onPress, color = colors.text, style }: {
  name: IconName; label: string; onPress: () => void; color?: string; style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={4}
      style={({ pressed }) => [styles.iconButton, pressed && styles.pressed, style]}>
      <Icon name={name} color={color} />
    </Pressable>
  );
}

export function Badge({ label, tone = 'neutral' }: { label: string; tone?: Tone }) {
  return (
    <View style={[styles.badge, { backgroundColor: toneColors[tone].bg }]}>
      <Text style={[styles.badgeText, { color: toneColors[tone].fg }]} numberOfLines={1}>{label}</Text>
    </View>
  );
}

export function Chip({ label, selected, onPress, icon }: { label: string; selected?: boolean; onPress: () => void; icon?: string }) {
  const fg = selected ? '#FFFFFF' : colors.text;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: !!selected }} onPress={onPress} hitSlop={{ top: 4, bottom: 4 }}
      style={[styles.chip, selected && styles.chipSelected]}>
      {icon ? <Icon name={icon} size={16} color={fg} /> : null}
      <Text style={[styles.chipText, { color: fg }]}>{label}</Text>
    </Pressable>
  );
}
export const ChipRow = ({ children }: { children: ReactNode }) => (
  <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipScroll} contentContainerStyle={styles.chipRow} keyboardShouldPersistTaps="handled">
    {children}
  </ScrollView>
);

export function Segmented<T extends string>({ options, value, onChange }: { options: { value: T; label: string }[]; value: T; onChange: (value: T) => void }) {
  return (
    <View style={styles.segmented} accessibilityRole="tablist">
      {options.map((o) => (
        <Pressable key={o.value} accessibilityRole="tab" accessibilityState={{ selected: o.value === value }} onPress={() => onChange(o.value)}
          style={[styles.segment, o.value === value && styles.segmentActive]}>
          <Text style={[styles.chipText, { color: o.value === value ? colors.primary : colors.textMuted }]} numberOfLines={1}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function StatCard({ label, value, icon, tone = 'primary', hint, onPress }: {
  label: string; value: string; icon: IconName; tone?: Tone; hint?: string; onPress?: () => void;
}) {
  return (
    <Card style={styles.stat} onPress={onPress} accessibilityLabel={`${label}: ${value}`}>
      <View style={[styles.statIcon, { backgroundColor: toneColors[tone].bg }]}><Icon name={icon} size={20} color={toneColors[tone].fg} /></View>
      <Txt variant="value" numberOfLines={1} adjustsFontSizeToFit style={fitFont(value, 20, 126)}>{value}</Txt>
      <Txt variant="small">{label}</Txt>
      {hint ? <Txt variant="small">{hint}</Txt> : null}
    </Card>
  );
}
/** İki sütunlu istatistik ızgarası */
export const StatGrid = ({ children }: { children: ReactNode }) => <View style={styles.statGrid}>{children}</View>;

/** Etiket — değer satırı (özetler, detaylar) */
export function InfoRow({ label, value, strong, color, valueStyle }: { label: string; value: string; strong?: boolean; color?: string; valueStyle?: StyleProp<TextStyle> }) {
  return (
    <View style={styles.infoRow}>
      <Txt variant={strong ? 'strong' : 'body'} color={strong ? undefined : colors.textMuted} style={styles.flex}>{label}</Txt>
      <Txt variant="strong" color={color} style={[styles.infoValue, valueStyle]}>{value}</Txt>
    </View>
  );
}

/** Liste satırı: sol ikon/görsel, başlık, alt metin, sağ içerik */
export function ListRow({ title, subtitle, left, icon, iconTone = 'primary', iconColor, right, value, onPress, chevron }: {
  title: string; subtitle?: string; left?: ReactNode; icon?: string; iconTone?: Tone; iconColor?: string; right?: ReactNode; value?: string; onPress?: () => void; chevron?: boolean;
}) {
  const body = (
    <>
      {left ?? (icon ? (
        <View style={[styles.rowIcon, { backgroundColor: iconColor ? `${iconColor}1F` : toneColors[iconTone].bg }]}>
          <Icon name={icon} size={20} color={iconColor ?? toneColors[iconTone].fg} />
        </View>
      ) : null)}
      <View style={styles.flex}>
        <Txt variant="strong" numberOfLines={2}>{title}</Txt>
        {subtitle ? <Txt variant="small" numberOfLines={2}>{subtitle}</Txt> : null}
      </View>
      {value ? <Txt variant="strong" style={styles.tabular}>{value}</Txt> : null}
      {right}
      {chevron ? <Icon name="chevron-forward" size={18} color={colors.textMuted} /> : null}
    </>
  );
  return onPress ? (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>{body}</Pressable>
  ) : <View style={styles.row}>{body}</View>;
}
export const Divider = () => <View style={styles.divider} />;

export function EmptyState({ icon = 'file-tray-outline', title, message, action }: {
  icon?: IconName; title: string; message?: string; action?: { label: string; onPress: () => void };
}) {
  return (
    <View style={styles.empty}>
      <View style={styles.emptyIcon}><Icon name={icon} size={30} color={colors.primary} /></View>
      <Txt variant="heading" style={styles.center}>{title}</Txt>
      {message ? <Txt color={colors.textMuted} style={styles.center}>{message}</Txt> : null}
      {action ? <Button title={action.label} onPress={action.onPress} style={styles.emptyButton} /> : null}
    </View>
  );
}
export const Loading = () => <View style={styles.empty}><ActivityIndicator color={colors.primary} size="large" /></View>;
export const ErrorState = ({ message, onRetry }: { message: string; onRetry?: () => void }) => (
  <EmptyState icon="alert-circle-outline" title="Bir sorun oluştu" message={message} action={onRetry ? { label: 'Tekrar dene', onPress: onRetry } : undefined} />
);
/** Bilgi / uyarı kutusu */
export function Notice({ text, tone = 'primary', icon = 'information-circle-outline' }: { text: string; tone?: Tone; icon?: IconName }) {
  return (
    <View style={[styles.notice, { backgroundColor: toneColors[tone].bg }]}>
      <Icon name={icon} size={20} color={toneColors[tone].fg} />
      <Text style={[styles.noticeText, { color: toneColors[tone].fg }]}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  flex: { flex: 1 },
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.lg, gap: spacing.lg },
  footer: { padding: spacing.lg, paddingTop: spacing.md, gap: spacing.sm, backgroundColor: colors.card, borderTopWidth: 1, borderColor: colors.border },
  card: { backgroundColor: colors.card, borderRadius: radius.lg, padding: spacing.lg, borderWidth: 1, borderColor: colors.border, gap: spacing.sm },
  pressed: { opacity: 0.65 },
  disabled: { opacity: 0.45 },
  section: { gap: spacing.sm },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  button: { minHeight: TOUCH, borderRadius: radius.md, paddingHorizontal: spacing.md, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
  primary: { backgroundColor: colors.primary },
  secondary: { backgroundColor: colors.primarySoft },
  danger: { backgroundColor: colors.dangerSoft },
  ghost: { backgroundColor: 'transparent' },
  buttonText: { fontSize: 16, fontWeight: '600', flexShrink: 1, textAlign: 'center' },
  iconButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: radius.full },
  badge: { alignSelf: 'flex-start', paddingHorizontal: 9, paddingVertical: 3, borderRadius: radius.full },
  badgeText: { fontSize: 12, fontWeight: '600' },
  chipScroll: { flexGrow: 0 },
  chipRow: { gap: spacing.sm, paddingVertical: 2 },
  chip: { minHeight: 40, flexDirection: 'row', gap: 6, alignItems: 'center', paddingHorizontal: 14, borderRadius: radius.full, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  chipSelected: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { fontSize: 14, fontWeight: '600' },
  segmented: { flexDirection: 'row', backgroundColor: '#E9EDF5', borderRadius: radius.md, padding: 4 },
  segment: { flex: 1, minHeight: 40, alignItems: 'center', justifyContent: 'center', borderRadius: radius.sm, paddingHorizontal: 4 },
  segmentActive: { backgroundColor: colors.card },
  statGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  stat: { flexGrow: 1, flexBasis: '45%', gap: 4, padding: 14 },
  statIcon: { width: 36, height: 36, borderRadius: 11, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  infoRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md, paddingVertical: 4 },
  infoValue: { textAlign: 'right', flexShrink: 1, maxWidth: '65%', fontVariant: ['tabular-nums'] },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 56, paddingVertical: spacing.sm },
  rowIcon: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  tabular: { fontVariant: ['tabular-nums'] },
  divider: { height: 1, backgroundColor: colors.border },
  empty: { alignItems: 'center', justifyContent: 'center', padding: spacing.xl, gap: spacing.sm, minHeight: 220 },
  emptyIcon: { width: 64, height: 64, borderRadius: 22, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center', marginBottom: spacing.sm },
  emptyButton: { marginTop: spacing.sm, minWidth: 180 },
  center: { textAlign: 'center' },
  notice: { flexDirection: 'row', gap: spacing.sm, padding: spacing.md, borderRadius: radius.md },
  noticeText: { flex: 1, fontSize: 14, lineHeight: 20 },
});
