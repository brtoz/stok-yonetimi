import { CameraView, useCameraPermissions, type BarcodeType } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { useEffect, useRef, useState } from 'react';
import { AppState, KeyboardAvoidingView, Linking, Modal, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { normalizeBarcode } from '@/lib/barcode';
import { colors, radius, spacing } from '@/theme';

import { Button, IconButton, Txt } from './base';
import { ToastHost } from './feedback';
import { Field } from './form';

const TYPES: BarcodeType[] = ['ean13', 'ean8', 'upc_a', 'upc_e', 'code128', 'qr'];
const REPEAT_MS = 1500;

interface ScannerProps {
  onScan: (barcode: string) => void;
  onClose: () => void;
  /** true: ekran açık kalır, art arda okutulur (satış, sayım) */
  continuous?: boolean;
  /** Sürekli modda son okunan ürünün adı vb. */
  status?: string;
}

/** Kamera + elle giriş. Aynı barkod sürekli modda 1,5 sn içinde ikinci kez okunmaz. */
export function Scanner({ onScan, onClose, continuous, status }: ScannerProps) {
  const insets = useSafeAreaInsets();
  const [permission, requestPermission, getPermission] = useCameraPermissions();
  // İzin telefon ayarlarından verilip dönülünce kamera kendiliğinden açılır.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') void getPermission(); });
    return () => subscription.remove();
  }, [getPermission]);
  const [torch, setTorch] = useState(false);
  const [manual, setManual] = useState('');
  const last = useRef({ code: '', at: 0 });

  const emit = (raw: string) => {
    const code = normalizeBarcode(raw);
    if (!code) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
    onScan(code);
  };
  const handle = (raw: string) => {
    const now = Date.now();
    const same = last.current.code === raw;
    // Tek okutmada kapanana kadar gelen ek kareler, sürekli modda ise aynı barkodun tekrarı yok sayılır.
    if (same && now - last.current.at < REPEAT_MS) {
      if (continuous) last.current.at = now;
      return;
    }
    if (!continuous && now - last.current.at < REPEAT_MS) return;
    last.current = { code: raw, at: now };
    emit(raw);
  };
  const submitManual = () => { emit(manual); setManual(''); };

  return (
    <KeyboardAvoidingView behavior="padding" style={styles.root}>
      <View style={styles.camera}>
        {permission?.granted ? (
          <CameraView style={StyleSheet.absoluteFill} facing="back" enableTorch={torch} barcodeScannerSettings={{ barcodeTypes: TYPES }} onBarcodeScanned={({ data }) => handle(data)} />
        ) : permission ? (
          <View style={styles.permission}>
            <Txt color="#FFF" style={styles.center}>Barkod okumak için kamera izni gerekli. İzin vermeden barkodu elle de girebilirsiniz.</Txt>
            <Button title={permission.canAskAgain ? 'Kameraya izin ver' : 'Ayarları aç'} onPress={() => void (permission.canAskAgain ? requestPermission() : Linking.openSettings())} />
          </View>
        ) : null}
        {permission?.granted ? <View pointerEvents="none" style={styles.frame} /> : null}
        <View style={[styles.top, { top: insets.top + spacing.sm }]}>
          <IconButton name="close" label="Kapat" color="#FFF" onPress={onClose} style={styles.round} />
          {permission?.granted ? <IconButton name={torch ? 'flash' : 'flash-off'} label="Fener" color="#FFF" onPress={() => setTorch(!torch)} style={styles.round} /> : null}
        </View>
      </View>
      <View style={[styles.panel, { paddingBottom: insets.bottom + spacing.lg }]}>
        {status ? <Txt variant="strong" color={colors.primary}>{status}</Txt> : null}
        <View style={styles.manual}>
          <View style={{ flex: 1 }}>
            <Field value={manual} onChangeText={setManual} placeholder="Barkodu elle girin" accessibilityLabel="Barkod numarası" keyboardType="number-pad" onSubmitEditing={submitManual} returnKeyType="done" />
          </View>
          <Button title="Tamam" onPress={submitManual} disabled={!manual.trim()} />
        </View>
        {continuous ? <Button kind="secondary" title="Taramayı bitir" onPress={onClose} /> : null}
      </View>
    </KeyboardAvoidingView>
  );
}

export const ScannerModal = ({ visible, ...props }: ScannerProps & { visible: boolean }) => (
  <Modal visible={visible} animationType="slide" onRequestClose={props.onClose} statusBarTranslucent navigationBarTranslucent>
    {visible ? <Scanner {...props} /> : null}
    <ToastHost active={visible} />
  </Modal>
);

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  camera: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  permission: { padding: spacing.xl, gap: spacing.lg },
  center: { textAlign: 'center' },
  frame: { width: '78%', height: 170, borderWidth: 3, borderColor: '#FFF', borderRadius: radius.lg },
  top: { position: 'absolute', left: spacing.lg, right: spacing.lg, flexDirection: 'row', justifyContent: 'space-between' },
  round: { backgroundColor: 'rgba(0,0,0,0.5)' },
  panel: { backgroundColor: colors.card, padding: spacing.lg, gap: spacing.md, borderTopLeftRadius: 24, borderTopRightRadius: 24 },
  manual: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center' },
});
