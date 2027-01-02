import { useEffect, useId, useState, useSyncExternalStore } from 'react';
import { Modal, ScrollView, StyleSheet, View } from 'react-native';
import Animated, { FadeInUp, FadeOutUp } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { errorMessage } from '@/lib/errors';
import { colors, radius, spacing, toneColors } from '@/theme';

import { Button, Icon, Txt } from './base';

interface ConfirmOptions { title: string; message?: string; confirmLabel?: string; cancelLabel?: string | null; destructive?: boolean }
interface Choice<T extends string> { value: T; label: string; kind?: 'primary' | 'danger' | 'ghost' }
interface Pending { title: string; message?: string; choices: Choice<string>[]; stacked?: boolean; resolve: (value: string | null) => void }
interface ToastData { id: number; text: string; tone: 'success' | 'danger' }

let showDialog: (dialog: Pending) => void = ({ resolve }) => resolve(null);

/*
 * Modal ayrı bir pencerede açılır ve kökteki bildirimi örter. Bu yüzden açık her
 * panel kendi `ToastHost`unu taşır; bildirim yalnızca en üsttekinde görünür,
 * panel kapanınca alttakine geçer.
 */
let message: ToastData | null = null;
let toastId = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let hosts: string[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => { listeners.add(listener); return () => void listeners.delete(listener); };
const setMessage = (next: ToastData | null) => {
  clearTimeout(timer);
  message = next;
  if (next) timer = setTimeout(() => setMessage(null), next.tone === 'danger' ? 5000 : 2500);
  emit();
};

/** `if (!(await confirm({...}))) return;` */
export const confirm = ({ title, message: text, confirmLabel = 'Onayla', cancelLabel = 'Vazgeç', destructive }: ConfirmOptions): Promise<boolean> => new Promise((resolve) => showDialog({
  title, message: text, resolve: (value) => resolve(value === 'ok'),
  choices: [...(cancelLabel === null ? [] : [{ value: 'cancel', label: cancelLabel, kind: 'ghost' as const }]), { value: 'ok', label: confirmLabel, kind: destructive ? 'danger' : 'primary' }],
}));
/** İkiden çok seçenek alt alta durur. Geri tuşunda `null` döner. */
export const choose = <T extends string>(options: { title: string; message?: string; choices: Choice<T>[] }): Promise<T | null> =>
  new Promise((resolve) => showDialog({ ...options, stacked: true, resolve: (value) => resolve(value as T | null) }));
export const toast = (text: string, tone: ToastData['tone'] = 'success') => setMessage({ id: ++toastId, text, tone });
/** İş kuralı hatasını ya da genel hatayı kullanıcıya gösterir. */
export const toastError = (error: unknown) => toast(errorMessage(error), 'danger');

/** Modal açan ortak bileşenlerin içinde yer alır. */
export function ToastHost({ active = true, root }: { active?: boolean; root?: boolean }) {
  const insets = useSafeAreaInsets();
  const id = useId();
  useEffect(() => {
    if (!active) return;
    hosts = root ? [id, ...hosts] : [...hosts, id];
    emit();
    return () => { hosts = hosts.filter((h) => h !== id); emit(); };
  }, [active, id, root]);
  const shown = useSyncExternalStore(subscribe, () => (hosts.at(-1) === id ? message : null), () => null);
  if (!shown) return null;
  return (
    <Animated.View key={shown.id} entering={FadeInUp} exiting={FadeOutUp} pointerEvents="none" accessibilityLiveRegion="assertive"
      style={[styles.toast, { top: insets.top + spacing.sm, borderColor: toneColors[shown.tone].fg }]}>
      <Icon name={shown.tone === 'success' ? 'checkmark-circle' : 'alert-circle'} color={toneColors[shown.tone].fg} />
      <Txt variant="strong" style={{ flex: 1 }}>{shown.text}</Txt>
    </Animated.View>
  );
}

/** Kök düzende bir kez yer alır. */
export function FeedbackHost() {
  const [dialog, setDialog] = useState<Pending | null>(null);
  // İçerik, pencere solarken boşalmasın diye kapanınca da durur.
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let last: Pending | null = null;
    showDialog = (next) => { last = next; setDialog(next); setOpen(true); };
    // Yanıtlanmadan kaldırılan pencere vazgeçilmiş sayılır.
    return () => last?.resolve(null);
  }, []);
  const answer = (value: string | null) => { dialog?.resolve(value); setOpen(false); };
  return (
    <>
      <ToastHost root />
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => answer(null)} statusBarTranslucent navigationBarTranslucent>
        <View style={styles.backdrop}>
          <View style={styles.dialog} accessibilityViewIsModal>
            <Txt variant="heading">{dialog?.title}</Txt>
            {dialog?.message ? <ScrollView style={styles.message}><Txt color={colors.textMuted}>{dialog.message}</Txt></ScrollView> : null}
            <View style={dialog?.stacked ? styles.stacked : styles.buttons}>
              {dialog?.choices.map((c) => <Button key={c.value} kind={c.kind} title={c.label} onPress={() => answer(c.value)} style={dialog.stacked ? undefined : { flex: 1 }} />)}
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  toast: { position: 'absolute', left: spacing.lg, right: spacing.lg, zIndex: 100, elevation: 8, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, backgroundColor: colors.card, borderWidth: 1, borderRadius: radius.md, padding: spacing.md },
  backdrop: { flex: 1, backgroundColor: 'rgba(17,24,39,0.45)', alignItems: 'center', justifyContent: 'center', padding: spacing.xl },
  dialog: { width: '100%', maxWidth: 420, maxHeight: '100%', backgroundColor: colors.card, borderRadius: radius.lg, padding: spacing.xl, gap: spacing.md },
  message: { flexGrow: 0, flexShrink: 1 },
  buttons: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  stacked: { gap: spacing.sm, marginTop: spacing.sm },
});
