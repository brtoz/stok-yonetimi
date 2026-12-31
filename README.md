# Stok Yönetimi

Market, bakkal ve büfeler için ürün, stok, alış, satış ve POS mutabakatı uygulaması. Android önceliklidir, internet olmadan çalışır, veriler telefonda kalır.

## Özellikler

- **Ürünler:** barkod tarama, alternatif barkodlar, fotoğraf, kategori ve grup, fiyat geçmişi
- **Satış:** art arda barkod okutma, indirim, para üstü, bölünmüş ödeme, iptal ve iade
- **Alış:** tedarikçi, fatura, kısmi ödeme ve borç takibi
- **Stok:** giriş, çıkış, fire, sayım ve değiştirilemeyen hareket kaydı
- **Raporlar:** gün sonu arşivi, satış, kâr, stok, alış ve iade; PDF, Excel ve CSV çıktısı
- **POS mutabakatı:** Excel/CSV aktarımı, otomatik eşleştirme, fark analizi
- **Yedekleme:** veritabanı ve görseller tek zip dosyasında

Son kullanma tarihi takibi, bildirimler, çoklu şube ve bulut yedekleme henüz yoktur.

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

Kod yapısı ve hesaplama kuralları: [docs/MIMARI.md](docs/MIMARI.md)
