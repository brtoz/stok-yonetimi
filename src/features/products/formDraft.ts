import { File, Paths } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';

import { deleteProductImage, saveProductImage } from '@/lib/images';

import type { ProductForm } from './formModel';

/*
 * Android, kamera veya galeri açıkken belleği boşaltmak için uygulamayı
 * kapatabilir. Form, fotoğraf seçilirken diske yazılır; uygulama yeniden
 * açıldığında dosya hâlâ duruyorsa seçim yarıda kalmış demektir.
 */
export interface FormDraft {
  productId: number | null;
  /** Kayıtlı ürünün fotoğrafı; taslak silinirken korunur. */
  original: string | null;
  /** `image`, kaydedilmemiş yeni fotoğraf olabilir. */
  form: ProductForm;
}

const supported = Platform.OS === 'android';
const draftFile = () => new File(Paths.document, 'urun-taslagi.json');
let recovered: FormDraft | null = null;

export function storeDraft(draft: FormDraft): void {
  if (!supported) return;
  // Taslak yazılamazsa fotoğraf seçimi yine de çalışmalı.
  try { draftFile().writeSync(JSON.stringify(draft)); } catch (error) { console.warn(error); }
}

export function clearDraft(): void {
  if (!supported) return;
  try {
    const file = draftFile();
    if (file.exists) file.delete();
  } catch (error) { console.warn(error); }
}

/** Önceki açılıştan kalan taslak. Dosya silinir; bir kez döner. */
export function takeStoredDraft(): FormDraft | null {
  if (!supported) return null;
  try {
    const file = draftFile();
    return file.exists ? (JSON.parse(file.textSync()) as FormDraft) : null;
  } catch (error) {
    console.warn(error);
    return null;
  } finally {
    clearDraft();
  }
}

/** Yarıda kalan seçimin fotoğrafını forma ekler ve formun açılışta okuması için saklar. */
export async function recoverDraft(draft: FormDraft): Promise<void> {
  recovered = draft;
  const result = await ImagePicker.getPendingResultAsync();
  const asset = result && 'assets' in result ? result.assets?.[0] : undefined;
  if (!asset) return;
  const image = await saveProductImage(asset.uri, asset.width, asset.height);
  discardDraftImage(draft);
  recovered = { ...draft, form: { ...draft.form, image } };
}

export function discardDraftImage({ original, form }: FormDraft): void {
  try { if (form.image !== original) deleteProductImage(form.image); } catch (error) { console.warn(error); }
}

/** `?draft=1` ile açılan formun başlangıç değeri */
export const recoveredForm = (draftParam: string | undefined, productId: number | null): ProductForm | undefined =>
  draftParam && recovered?.productId === productId ? recovered.form : undefined;
