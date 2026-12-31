import { useEffect, useState } from 'react';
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
let showToast: (toast: ToastData) => void = () => {};
let toastId = 0;

/** `if (!(await confirm({...}))) return;` */
export const confirm = (options: ConfirmOptions): Promise<boolean> => new Promise((resolve) => showDialog({ ...options, resolve }));
export const toast = (text: string, tone: ToastData['tone'] = 'success') => showToast({ id: ++toastId, text, tone });
/** İş kuralı hatasını ya da genel hatayı kullanıcıya gösterir. */
export const toastError = (error: unknown) => toast(errorMessage(error), 'danger');

/** Kök düzende bir kez yer alır. */
export function FeedbackHost() {
  const insets = useSafeAreaInsets();
  const [dialog, setDialog] = useState<Pending | null>(null);
  const [message, setMessage] = useState<ToastData | null>(null);
  useEffect(() => {
    showDialog = setDialog;
    showToast = setMessage;
  }, []);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(null), message.tone === 'danger' ? 5000 : 2500);
    return () => clearTimeout(timer);
  }, [message]);
  const answer = (ok: boolean) => { dialog?.resolve(ok); setDialog(null); };
  return (
    <>
      {message ? (
        <Animated.View key={message.id} entering={FadeInUp} exiting={FadeOutUp} pointerEvents="none" accessibilityLiveRegion="assertive"
          style={[styles.toast, { top: insets.top + spacing.sm, borderColor: toneColors[message.tone].fg }]}>
          <Icon name={message.tone === 'success' ? 'checkmark-circle' : 'alert-circle'} color={toneColors[message.tone].fg} />
          <Txt variant="strong" style={{ flex: 1 }}>{message.text}</Txt>
        </Animated.View>
      ) : null}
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
