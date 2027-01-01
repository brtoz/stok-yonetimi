# Stok Yönetimi

Market, bakkal ve büfeler için ürün, stok, alış, satış ve POS mutabakatı uygulaması. Android önceliklidir, internet olmadan çalışır, veriler telefonda kalır.

## Özellikler

- **Ürünler:** barkod tarama, alternatif barkodlar, fotoğraf, kategori ve grup, fiyat geçmişi
- **Satış:** art arda barkod okutma, indirim, para üstü, bölünmüş ödeme, iptal ve iade, unutulan satışı gününe ekleme
- **Alış:** tedarikçi, fatura, kısmi ödeme ve borç takibi
- **Stok:** giriş, çıkış, fire, sayım ve değiştirilemeyen hareket kaydı
- **Raporlar:** gün sonu arşivi, satış, kâr, stok, alış ve iade; PDF, Excel ve CSV çıktısı
- **POS mutabakatı:** Excel/CSV aktarımı, otomatik eşleştirme, fark analizi
- **Son kullanma tarihi ve parti:** aynı ürünün farklı tarihli partileri, yaklaşan ve geçmiş tarih listeleri, partiyi fireye ayırma
- **Şube ve depo:** tek telefonda ayrı stoklar, transfer, şubeye göre rapor, gün sonu ve POS mutabakatı
- **Bildirimler:** kritik ve biten stok, SKT, gün sonu, eşleşmemiş POS, fiyat değişikliği; türü ve saati ayarlanır
- **Gelişmiş analizler:** ABC, sipariş önerisi, yavaş stok, devir hızı, yoğun saatler, dönem karşılaştırma, kayıplar, birlikte satılanlar
- **Yarım kalan işler:** uygulama kapansa da sayım, satış sepeti ve alış girişi saklanır; kaldığı yerden devam edilir
- **Yedekleme:** veritabanı ve görseller tek zip dosyasında; elle paylaşma veya Google Drive'a günlük otomatik yedek; yedek hatırlatması, geri yüklemeyi geri alma ve açılamayan veritabanını kurtarma ekranı

Google Drive yedeği için bir kez Google Cloud kurulumu gerekir: [docs/GOOGLE_DRIVE.md](docs/GOOGLE_DRIVE.md). Kurulum yapılmadan uygulamanın geri kalanı çalışır.

Şubeler aynı telefondadır; birden çok telefon arasında eşitleme yoktur. Yedekler uygulama tarafından şifrelenmez.

## Geliştirme

Node.js 22.13 veya üstü gerekir.

```bash
npm install
npx expo start
```

Tarayıcıda örnek veriyle denemek için `npx expo start --web` çalıştırıp adresin sonuna `/?demo` ekleyin. Web yalnızca önizleme içindir.

```bash
npm run typecheck && npm run lint && npm test
```

Telefona kurulabilen APK (Expo hesabı gerekir):

```bash
npx eas-cli@latest build --platform android --profile preview
```

**Google Play'e çıkmadan önce okuyun:** Elle kurulan APK ile başka anahtarla imzalanan Play sürümü birbirini güncelleyemez; uygulamayı kaldırmak bütün kayıtları siler. Play'e ilk yüklemede mevcut EAS anahtarını verin ya da önce yedek alın: [docs/YAYIN.md](docs/YAYIN.md)

Kod yapısı ve hesaplama kuralları: [docs/MIMARI.md](docs/MIMARI.md)
