import { Linking, Platform, Share } from 'react-native';

import { toast } from '@/ui';

import { dialNumber, whatsappNumber } from './messages';

/* Uygulama hiçbir şey göndermez: telefonun kendi ekranını hazır metinle açar, göndermek kullanıcıya kalır. */
const open = (url: string, failed: string) => void Linking.openURL(url).catch(() => toast(failed, 'danger'));

export const call = (phone: string) => open(`tel:${dialNumber(phone)}`, 'Bu cihazda arama yapılamıyor.');
export const sendSms = (phone: string, text: string) =>
  open(`sms:${dialNumber(phone)}${Platform.OS === 'ios' ? '&' : '?'}body=${encodeURIComponent(text)}`, 'Mesaj uygulaması açılamadı.');
// whatsapp:// kullanılır; wa.me adresi WhatsApp yoksa numarayı ve metni tarayıcıya taşırdı.
export function sendWhatsapp(phone: string, text: string): void {
  const number = whatsappNumber(phone);
  if (number) open(`whatsapp://send?phone=${number}&text=${encodeURIComponent(text)}`, 'WhatsApp açılamadı. Telefonda kurulu olmayabilir.');
}
export async function shareText(message: string): Promise<void> {
  try {
    await Share.share({ message });
  } catch (error) {
    // Webde paylaşım penceresini kapatmak da hata sayılır.
    if ((error as Error)?.name !== 'AbortError') toast('Bu cihazda metin paylaşılamıyor.', 'danger');
  }
}
