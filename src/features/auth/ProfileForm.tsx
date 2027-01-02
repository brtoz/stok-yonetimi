import { useEffect, useState } from 'react';
import { BackHandler, StyleSheet, View } from 'react-native';

import { AppError } from '@/lib/errors';
import { spacing } from '@/theme';
import { Button, confirm, Field, IconButton, PasswordField, Screen, toast, toastError, Txt } from '@/ui';

import type { Profile } from './api';
import { auth, useAuthAction } from './index';
import { NAME_MAX, nameError, normalizeUsername, passwordError, usernameError } from './rules';

/** Sunucunun reddettiği değer, ilgili alanın altında görünür. */
const FIELD_OF: Record<string, 'name' | 'username' | 'password'> = {
  invalid_name: 'name', invalid_username: 'username', username_taken: 'username', invalid_password: 'password',
};

export function ProfileForm({ profile, own, onSaved, onCancel }: { profile?: Profile; own: boolean; onSaved: (profile: Profile) => void; onCancel: () => void }) {
  const [form, setForm] = useState({ name: profile?.name ?? '', username: profile?.username ?? '', password: '' });
  const [submitted, setSubmitted] = useState(false);
  const [rejected, setRejected] = useState<{ field: string; value: string; message: string } | null>(null);
  const { busy, run } = useAuthAction((error) => {
    const field = error instanceof AppError ? FIELD_OF[error.code] : undefined;
    if (field && error instanceof AppError) setRejected({ field, value: form[field], message: error.message });
    else toastError(error);
  });
  const set = (key: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [key]: value }));

  const name = form.name.trim();
  const username = normalizeUsername(form.username);
  const errors = {
    name: nameError(form.name),
    username: usernameError(form.username),
    password: profile && !form.password ? null : passwordError(form.password),
  };
  const shown = (key: keyof typeof form) => (submitted ? errors[key] : null) ?? (rejected?.field === key && rejected.value === form[key] ? rejected.message : null);
  const changes = {
    ...(name !== profile?.name ? { name } : null),
    ...(username !== profile?.username ? { username } : null),
    ...(form.password ? { password: form.password } : null),
  };
  const dirty = profile ? Object.keys(changes).length > 0 : !!(form.name || form.username || form.password);

  const save = () => {
    setSubmitted(true);
    setRejected(null);
    if (errors.name || errors.username || errors.password) return;
    if (!dirty) return onCancel();
    void run(async () => {
      const result = profile ? await auth.updateProfile({ id: profile.id, ...changes }) : await auth.createProfile(form);
      if (profile) toast(own ? 'Hesabınız güncellendi.' : 'Profil güncellendi.');
      onSaved(result);
    });
  };
  const leave = async () => {
    if (busy) return;
    if (!dirty || await confirm({ title: 'Kaydetmeden çıkılsın mı?', message: 'Yazdıklarınız kaydedilmez.', confirmLabel: 'Çık', destructive: true })) onCancel();
  };
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { void leave(); return true; });
    return () => subscription.remove();
  });

  return (
    <Screen topInset footer={<Button title="Kaydet" loading={busy} onPress={save} />}>
      <View style={styles.header}>
        <IconButton name="arrow-back" label="Geri" onPress={() => void leave()} style={styles.back} />
        <Txt variant="title" accessibilityRole="header" style={styles.title}>{own ? 'Hesabınız' : profile ? 'Profili düzenle' : 'Yeni profil'}</Txt>
      </View>
      <Field label="Ad" required editable={!busy} value={form.name} onChangeText={set('name')} autoCapitalize="words" autoComplete="off" maxLength={NAME_MAX} placeholder="Örnek: Ayşe Yılmaz" error={shown('name')} />
      <Field label="Kullanıcı adı" required editable={!busy} value={form.username} onChangeText={set('username')} autoCapitalize="none" autoCorrect={false} spellCheck={false} autoComplete="off" maxLength={60}
        error={shown('username')} hint={username && profile && username !== profile.username ? `Girişte artık bu yazılır: ${username}` : username && username !== form.username ? `Böyle kaydedilir: ${username}` : 'Girişte yazılır. Boşluk ve Türkçe harf olmaz.'} />
      <PasswordField label={profile ? 'Yeni parola' : 'Parola'} required={!profile} editable={!busy} value={form.password} onChangeText={set('password')} autoComplete="new-password" textContentType="newPassword"
        placeholder={profile ? 'Değişmeyecekse boş bırakın' : undefined} error={shown('password')}
        hint={!profile ? 'En az 8 karakter. Bu kişiye siz iletirsiniz.'
          : own ? 'Değiştirirseniz öteki cihazlardaki oturumunuz kapanır.' : 'Değiştirirseniz bu kişi yeni parolayla yeniden girer. Telefonundaki kayıtlar silinmez.'} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  back: { marginLeft: -spacing.md },
  title: { flex: 1 },
});
