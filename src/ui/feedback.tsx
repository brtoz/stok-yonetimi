import { useEffect, useId, useState, useSyncExternalStore } from 'react';
import { Modal, StyleSheet, View } from 'react-native';
import Animated, { FadeInUp, FadeOutUp } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { errorMessage } from '@/lib/errors';
import { colors, radius, spacing, toneColors } from '@/theme';

import { Button, Icon, Txt } from './base';

interface ConfirmOptions { title: string; message?: string; confirmLabel?: string; cancelLabel?: string | null; destructive?: boolean }
interface Pending extends ConfirmOptions { resolve: (ok: boolean) => void }
interface ToastData { id: number; text: string; tone: 'success' | 'danger' }

let showDialog: (dialog: Pending) => void = ({ resolve }) => resolve(false);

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
export const confirm = (options: ConfirmOptions): Promise<boolean> => new Promise((resolve) => showDialog({ ...options, resolve }));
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
  useEffect(() => { showDialog = setDialog; }, []);
  const answer = (ok: boolean) => { dialog?.resolve(ok); setDialog(null); };
  return (
    <>
      <ToastHost root />
      <Modal visible={!!dialog} transparent animationType="fade" onRequestClose={() => answer(false)} statusBarTranslucent navigationBarTranslucent>
        <View style={styles.backdrop}>
          <View style={styles.dialog} accessibilityViewIsModal>
            <Txt variant="heading">{dialog?.title}</Txt>
            {dialog?.message ? <Txt color={colors.textMuted}>{dialog.message}</Txt> : null}
            <View style={styles.buttons}>
              {dialog?.cancelLabel !== null ? <Button kind="ghost" title={dialog?.cancelLabel ?? 'Vazgeç'} onPress={() => answer(false)} style={{ flex: 1 }} /> : null}
              <Button kind={dialog?.destructive ? 'danger' : 'primary'} title={dialog?.confirmLabel ?? 'Onayla'} onPress={() => answer(true)} style={{ flex: 1 }} />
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
  dialog: { width: '100%', maxWidth: 420, backgroundColor: colors.card, borderRadius: radius.lg, padding: spacing.xl, gap: spacing.md },
  buttons: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
});
