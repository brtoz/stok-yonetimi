import { useState, type ComponentProps, type ReactNode } from 'react';
import { FlatList, KeyboardAvoidingView, Modal, Pressable, StyleSheet, Switch, Text, TextInput, View, type TextInputProps } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { addDays, endOfMonth, formatDay, fromDay, monthName, startOfMonth, startOfWeek, toDay, type Day } from '@/lib/dates';
import { qtyReading } from '@/lib/numbers';
import { searchKey } from '@/lib/text';
import { colors, radius, spacing, TOUCH } from '@/theme';

import { Button, Icon, IconButton, Txt } from './base';
import { ToastHost } from './feedback';

export function FieldShell({ label, error, hint, required, children }: { label?: string; error?: string | null; hint?: string; required?: boolean; children: ReactNode }) {
  return (
    <View style={styles.shell}>
      {label ? <Text style={styles.label}>{label}{required ? <Text style={{ color: colors.danger }}> *</Text> : null}</Text> : null}
      {children}
      {error ? <Text style={styles.error} accessibilityLiveRegion="polite">{error}</Text> : hint ? <Txt variant="small">{hint}</Txt> : null}
    </View>
  );
}

export interface FieldProps extends Omit<TextInputProps, 'onChange' | 'value'> {
  label?: string;
  value: string;
  onChangeText: (text: string) => void;
  error?: string | null;
  hint?: string;
  required?: boolean;
  suffix?: string;
  right?: ReactNode;
  ref?: ComponentProps<typeof TextInput>['ref'];
}
export function Field({ label, error, hint, required, suffix, right, style, multiline, ...props }: FieldProps) {
  const [focused, setFocused] = useState(false);
  return (
    <FieldShell label={label} error={error} hint={hint} required={required}>
      <View style={[styles.input, focused && styles.focused, !!error && styles.invalid]}>
        <TextInput {...props} multiline={multiline} accessibilityLabel={props.accessibilityLabel ?? label} placeholderTextColor="#9CA3AF"
          onFocus={(e) => { setFocused(true); props.onFocus?.(e); }} onBlur={(e) => { setFocused(false); props.onBlur?.(e); }}
          style={[styles.textInput, multiline && styles.multiline, style]} />
        {suffix ? <Txt variant="small">{suffix}</Txt> : null}
        {right}
      </View>
    </FieldShell>
  );
}
/** Göz düğmesiyle gösterilip gizlenen parola alanı */
export function PasswordField(props: Omit<FieldProps, 'right' | 'secureTextEntry'>) {
  const [shown, setShown] = useState(false);
  return (
    <Field autoCapitalize="none" autoCorrect={false} spellCheck={false} {...props} secureTextEntry={!shown}
      right={<IconButton name={shown ? 'eye-off-outline' : 'eye-outline'} label={shown ? 'Parolayı gizle' : 'Parolayı göster'} color={colors.textMuted} onPress={() => setShown(!shown)} style={styles.eye} />} />
  );
}
/** Metni üst bileşen tutar; değeri `parseMoney` ile okuyun. */
export const MoneyField = (props: FieldProps) => <Field keyboardType="decimal-pad" placeholder="0,00" suffix="₺" selectTextOnFocus {...props} />;
/** Metni üst bileşen tutar; değeri `parseQty` ile okuyun. "1.250" gibi iki türlü okunabilen yazımın nasıl kaydedileceği altta görünür. */
export const QtyField = ({ unit, hint, ...props }: FieldProps & { unit?: string }) => (
  <Field keyboardType="decimal-pad" placeholder="0" suffix={unit} selectTextOnFocus hint={(unit && qtyReading(props.value, unit)) || hint} {...props} />
);

export function SearchBar({ value, onChangeText, placeholder = 'Ara', onScan, autoFocus, onSubmit }: {
  value: string; onChangeText: (text: string) => void; placeholder?: string; onScan?: () => void; autoFocus?: boolean; /** Yazılan son metin; art arda okutan barkod okuyucular için alan odakta kalır. */
  onSubmit?: (text: string) => void;
}) {
  return (
    <View style={styles.input}>
      <Icon name="search" size={20} color={colors.textMuted} />
      <TextInput value={value} onChangeText={onChangeText} placeholder={placeholder} placeholderTextColor="#9CA3AF" autoCorrect={false} autoCapitalize="none"
        autoFocus={autoFocus} returnKeyType="search" onSubmitEditing={(e) => onSubmit?.(e.nativeEvent.text)} blurOnSubmit={!onSubmit} accessibilityLabel={placeholder} style={styles.textInput} />
      {value ? <IconButton name="close-circle" label="Aramayı temizle" color={colors.textMuted} onPress={() => onChangeText('')} /> : null}
      {onScan ? <IconButton name="barcode-outline" label="Barkod tara" color={colors.primary} onPress={onScan} /> : null}
    </View>
  );
}

/** Alttan açılan panel */
export function Sheet({ visible, onClose, title, children, full }: { visible: boolean; onClose: () => void; title: string; children: ReactNode; full?: boolean }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <KeyboardAvoidingView behavior="padding" style={styles.sheetRoot}>
        <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Kapat" />
        <View style={[styles.sheet, full && { height: '88%' }, { paddingBottom: insets.bottom + spacing.lg }]}>
          <View style={styles.sheetHeader}>
            <Txt variant="heading" style={styles.flex}>{title}</Txt>
            <IconButton name="close" label="Kapat" onPress={onClose} />
          </View>
          {children}
        </View>
        <ToastHost active={visible} />
      </KeyboardAvoidingView>
    </Modal>
  );
}

export interface Option<T> { value: T; label: string; icon?: string; color?: string; description?: string }
export function SelectField<T extends string | number | null>({ label, value, options, onChange, placeholder = 'Seçin', error, hint, required, disabled, searchable, action }: {
  label?: string; value: T | undefined; options: Option<T>[]; onChange: (value: T) => void; placeholder?: string; error?: string | null; hint?: string;
  required?: boolean; disabled?: boolean; searchable?: boolean; action?: { label: string; onPress: () => void };
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const selected = options.find((o) => o.value === value);
  const close = () => { setOpen(false); setQuery(''); };
  const shown = query ? options.filter((o) => searchKey(o.label).includes(searchKey(query))) : options;
  return (
    <FieldShell label={label} error={error} hint={hint} required={required}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${label ?? placeholder}: ${selected?.label ?? 'seçilmedi'}`} disabled={disabled} onPress={() => setOpen(true)}
        style={[styles.input, !!error && styles.invalid, disabled && { opacity: 0.5 }]}>
        <Txt style={styles.flex} color={selected ? colors.text : '#9CA3AF'} numberOfLines={1}>{selected?.label ?? placeholder}</Txt>
        <Icon name="chevron-down" size={18} color={colors.textMuted} />
      </Pressable>
      <Sheet visible={open} onClose={close} title={label ?? placeholder} full={options.length > 8}>
        {searchable ? <SearchBar value={query} onChangeText={setQuery} /> : null}
        <FlatList data={shown} keyExtractor={(o) => String(o.value)} keyboardShouldPersistTaps="handled" style={styles.list}
          ListEmptyComponent={<Txt color={colors.textMuted} style={styles.emptyText}>Sonuç yok</Txt>}
          renderItem={({ item }) => (
            <Pressable accessibilityRole="button" accessibilityState={{ selected: item.value === value }} onPress={() => { onChange(item.value); close(); }} style={styles.option}>
              {item.icon ? <Icon name={item.icon} size={20} color={item.color ?? colors.primary} /> : null}
              <View style={styles.flex}>
                <Txt variant={item.value === value ? 'strong' : 'body'}>{item.label}</Txt>
                {item.description ? <Txt variant="small">{item.description}</Txt> : null}
              </View>
              {item.value === value ? <Icon name="checkmark" color={colors.primary} /> : null}
            </Pressable>
          )} />
        {action ? <Button kind="secondary" icon="add" title={action.label} onPress={() => { close(); action.onPress(); }} /> : null}
      </Sheet>
    </FieldShell>
  );
}

const WEEKDAYS = ['Pt', 'Sa', 'Ça', 'Pe', 'Cu', 'Ct', 'Pz'];
export function DateField({ label, value, onChange, max, min, error }: { label?: string; value: Day; onChange: (day: Day) => void; max?: Day; min?: Day; error?: string | null }) {
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(startOfMonth(value));
  const show = () => { setMonth(startOfMonth(value)); setOpen(true); };
  const pick = (day: Day) => { onChange(day); setOpen(false); };
  const allowed = (day: Day) => (!max || day <= max) && (!min || day >= min);
  const first = startOfWeek(month);
  const cells = Array.from({ length: 42 }, (_, i) => addDays(first, i)).filter((d, i, all) => all[i - (i % 7)] <= endOfMonth(month));
  const date = fromDay(month);
  return (
    <FieldShell label={label} error={error}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${label ?? 'Tarih'}: ${formatDay(value)}`} onPress={show} style={[styles.input, !!error && styles.invalid]}>
        <Icon name="calendar-outline" size={20} color={colors.textMuted} />
        <Txt style={styles.flex} numberOfLines={1}>{formatDay(value)}</Txt>
      </Pressable>
      <Sheet visible={open} onClose={() => setOpen(false)} title={label ?? 'Tarih seçin'}>
        <View style={styles.monthRow}>
          <IconButton name="chevron-back" label="Önceki ay" onPress={() => setMonth(startOfMonth(addDays(month, -1)))} />
          <Txt variant="strong">{monthName(date.getMonth())} {date.getFullYear()}</Txt>
          <IconButton name="chevron-forward" label="Sonraki ay" onPress={() => setMonth(addDays(endOfMonth(month), 1))} />
        </View>
        <View style={styles.calendar}>
          {WEEKDAYS.map((w) => <View key={w} style={styles.cell}><Txt variant="small">{w}</Txt></View>)}
          {cells.map((day) => {
            const inMonth = day.slice(0, 7) === month.slice(0, 7);
            const enabled = allowed(day);
            return (
              <Pressable key={day} accessibilityRole="button" accessibilityLabel={formatDay(day)} accessibilityState={{ selected: day === value, disabled: !enabled }} disabled={!enabled} onPress={() => pick(day)} style={styles.cell}>
                <View style={[styles.day, day === toDay() && styles.today, day === value && styles.daySelected]}>
                  <Text style={{ fontSize: 15, color: day === value ? '#FFF' : colors.text, opacity: !enabled ? 0.25 : inMonth ? 1 : 0.4 }}>{Number(day.slice(8))}</Text>
                </View>
              </Pressable>
            );
          })}
        </View>
        {allowed(toDay()) ? <Button kind="secondary" title="Bugün" onPress={() => pick(toDay())} /> : null}
      </Sheet>
    </FieldShell>
  );
}

export function SwitchRow({ label, description, value, onChange }: { label: string; description?: string; value: boolean; onChange: (value: boolean) => void }) {
  return (
    <View style={styles.switchRow}>
      <View style={styles.flex}>
        <Txt variant="strong">{label}</Txt>
        {description ? <Txt variant="small">{description}</Txt> : null}
      </View>
      <Switch accessibilityLabel={label} value={value} onValueChange={onChange} trackColor={{ true: colors.primary, false: '#CBD5E1' }} thumbColor="#FFFFFF" />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  shell: { gap: 6, flexGrow: 1, flexShrink: 1 },
  label: { fontSize: 14, fontWeight: '600', color: colors.text },
  error: { fontSize: 13, color: colors.danger },
  input: { minHeight: TOUCH + 2, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, paddingHorizontal: 14 },
  focused: { borderColor: colors.primary },
  invalid: { borderColor: colors.danger },
  textInput: { flex: 1, minWidth: 0, fontSize: 16, color: colors.text, paddingVertical: 12, outlineStyle: 'solid', outlineWidth: 0 },
  eye: { marginRight: -spacing.sm },
  multiline: { minHeight: 84, textAlignVertical: 'top' },
  sheetRoot: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(17,24,39,0.45)' },
  sheet: { backgroundColor: colors.card, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: spacing.lg, gap: spacing.md, maxHeight: '88%' },
  sheetHeader: { flexDirection: 'row', alignItems: 'center' },
  list: { flexShrink: 1 },
  option: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderBottomWidth: 1, borderColor: colors.border, paddingVertical: 6 },
  emptyText: { textAlign: 'center', padding: spacing.xl },
  monthRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  calendar: { flexDirection: 'row', flexWrap: 'wrap' },
  cell: { width: `${100 / 7}%`, height: 46, alignItems: 'center', justifyContent: 'center' },
  day: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  today: { backgroundColor: colors.primarySoft },
  daySelected: { backgroundColor: colors.primary },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 56 },
});
