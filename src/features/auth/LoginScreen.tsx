import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Image, Keyboard, StyleSheet, useWindowDimensions, View, type TextInput } from 'react-native';

import { errorMessage } from '@/lib/errors';
import { colors, spacing } from '@/theme';
import { Button, Field, Notice, PasswordField, Screen, toast, Txt } from '@/ui';

import { auth, useAuthAction } from './index';
import type { OutReason } from './session';

const REASONS: Record<OutReason, string> = {
  revoked: 'Oturumunuz sona erdi. Parolanız değişmiş olabilir. Yeniden giriş yapın; telefondaki kayıtlarınız duruyor.',
  no_profile: 'Profiliniz artık yok. Yöneticinize danışın. Telefondaki kayıtlar duruyor.',
  password: 'Parolanız değişti. Yeni parolanızla giriş yapın.',
  unreadable: 'Telefondaki oturum okunamadı. Yeniden giriş yapın; kayıtlarınız duruyor.',
};

/** Klavye açıkken kalan yere alanlar ve düğme sığsın diye başlık gizlenir. */
function useCompact(): boolean {
  const { height } = useWindowDimensions();
  const [keyboard, setKeyboard] = useState(false);
  useEffect(() => {
    const subscriptions = [Keyboard.addListener('keyboardDidShow', () => setKeyboard(true)), Keyboard.addListener('keyboardDidHide', () => setKeyboard(false))];
    return () => subscriptions.forEach((s) => s.remove());
  }, []);
  return keyboard || height < 480;
}

/** Giriş yapılmamışken yönlendiricinin yerine çizilir. */
export function LoginScreen({ reason }: { reason?: OutReason }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const compact = useCompact();
  const passwordInput = useRef<ComponentRef<typeof TextInput>>(null);
  const { busy, run } = useAuthAction((e) => setError(errorMessage(e)));

  const submit = () => {
    setError(username.trim() ? password ? null : 'Parolanızı yazın.' : 'Kullanıcı adınızı yazın.');
    if (!username.trim() || !password) return;
    void run(async () => {
      const { saved } = await auth.signIn(username, password);
      if (!saved) toast('Oturum bu telefona kaydedilemedi. Uygulama kapanınca yeniden giriş gerekir.', 'danger');
    });
  };

  return (
    <Screen topInset contentStyle={styles.content}>
      {compact ? null : (
        <View style={styles.brand}>
          <Image source={require('@/assets/images/icon.png')} style={styles.logo} accessibilityIgnoresInvertColors />
          <Txt variant="title" accessibilityRole="header">Stok Yönetimi</Txt>
          <Txt color={colors.textMuted}>Devam etmek için giriş yapın.</Txt>
        </View>
      )}
      {error ? <View accessibilityLiveRegion="assertive"><Notice tone="danger" icon="alert-circle-outline" text={error} /></View> : reason ? <Notice tone="warning" text={REASONS[reason]} /> : null}
      <View style={styles.fields}>
        <Field label="Kullanıcı adı" value={username} onChangeText={setUsername} autoCapitalize="none" autoCorrect={false} spellCheck={false}
          autoComplete="username" textContentType="username" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => passwordInput.current?.focus()} maxLength={60} />
        <PasswordField ref={passwordInput} label="Parola" value={password} onChangeText={setPassword}
          autoComplete="current-password" textContentType="password" returnKeyType="go" onSubmitEditing={submit} />
      </View>
      <Button title="Giriş yap" loading={busy} onPress={submit} />
      <Txt variant="small" style={styles.note}>Giriş için internet gerekir. Girdikten sonra uygulama internetsiz de çalışır. Parolanızı unuttuysanız yöneticinizden yenisini isteyin.</Txt>
    </Screen>
  );
}

/** Sunucu ayarı eksik ya da yanlış derlenmiş uygulama; giriş atlanmaz. */
export function SetupErrorScreen({ message }: { message: string }) {
  return (
    <Screen topInset>
      <Txt variant="title" accessibilityRole="header">Sunucu ayarı hatalı</Txt>
      <Txt>Giriş açılamadı, çünkü bu sürümün sunucu ayarı eksik ya da yanlış. Telefondaki kayıtlarınız duruyor.</Txt>
      <Notice tone="danger" icon="warning-outline" text={message} />
      <Txt>Ayarı düzeltip uygulamayı yeniden derleyin ve bu sürümün üzerine kurun. Uygulamayı kaldırmayın; kaldırmak kayıtları siler.</Txt>
      <Txt variant="small">Kurulum adımları: docs/GIRIS.md</Txt>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { flexGrow: 1, justifyContent: 'center', width: '100%', maxWidth: 480, alignSelf: 'center' },
  brand: { alignItems: 'center', gap: spacing.xs, marginBottom: spacing.sm },
  logo: { width: 72, height: 72, borderRadius: 18, marginBottom: spacing.sm },
  fields: { gap: spacing.lg },
  note: { textAlign: 'center' },
});
