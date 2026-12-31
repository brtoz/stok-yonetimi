import * as ImagePicker from 'expo-image-picker';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Linking } from 'react-native';

import { deleteProductImage, saveProductImage } from '@/lib/images';
import { confirm, toast, toastError } from '@/ui';

import { clearDraft, storeDraft, type FormDraft } from './formDraft';

const OPTIONS: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 1 };

/**
 * Formdaki fotoğraf. Seçilen dosya hemen diske yazılır ama kayıt başarılı olana
 * kadar taslaktır: değiştirilir, kaldırılır veya formdan vazgeçilirse silinir.
 * Ürünün eski dosyası yalnızca başarılı kayıttan sonra silinir.
 */
export function usePhotoDraft(original: string | null, restored: string | null = original) {
  const [image, setImage] = useState(restored);
  const [busy, setBusy] = useState(false);
  const draft = useRef<string | null>(restored === original ? null : restored);
  const saving = useRef(false);
  const mounted = useRef(false);

  const discardDraft = useCallback(() => {
    const path = draft.current;
    draft.current = null;
    // Silinemeyen dosya yalnızca yer kaplar; kullanıcıyı durdurmaya değmez.
    try { deleteProductImage(path); } catch (error) { console.warn(error); }
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (!saving.current) discardDraft();
    };
  }, [discardDraft]);

  const pick = async (source: 'camera' | 'gallery', form: FormDraft) => {
    if (busy) return;
    setBusy(true);
    try {
      if (source === 'camera') {
        const permission = await ImagePicker.requestCameraPermissionsAsync();
        if (!permission.granted) {
          if (permission.canAskAgain) toast('Fotoğraf çekmek için kamera izni gerekli.', 'danger');
          else if (await confirm({ title: 'Kamera izni kapalı', message: 'Fotoğraf çekmek için uygulama ayarlarından kameraya izin verin.', confirmLabel: 'Ayarları aç' })) await Linking.openSettings();
          return;
        }
      }
      storeDraft(form);
      const result = source === 'camera' ? await ImagePicker.launchCameraAsync(OPTIONS) : await ImagePicker.launchImageLibraryAsync(OPTIONS);
      const asset = result.assets?.[0];
      if (!asset) return;
      const path = await saveProductImage(asset.uri, asset.width, asset.height);
      discardDraft();
      draft.current = path;
      if (mounted.current) setImage(path);
      else discardDraft();
    } catch (error) {
      toastError(error);
    } finally {
      clearDraft();
      setBusy(false);
    }
  };
  const remove = () => { discardDraft(); setImage(null); };

  /** Kaydı sarar; başarılıysa eski dosyayı, form bu arada kapandı ve kayıt olmadıysa taslağı siler. */
  const commit = async <T>(save: () => Promise<T>): Promise<T> => {
    saving.current = true;
    try {
      const result = await save();
      draft.current = null;
      if (original && original !== image) {
        try { deleteProductImage(original); } catch (error) { console.warn(error); }
      }
      return result;
    } catch (error) {
      if (!mounted.current) discardDraft();
      throw error;
    } finally {
      saving.current = false;
    }
  };
  return { image, busy, pick, remove, commit };
}
