# Stok Yönetimi

Market, bakkal ve büfeler için ürün, stok, alış, satış ve POS mutabakatı uygulaması. Android önceliklidir, internet olmadan çalışır, kayıtlar telefonda kalır.

## Özellikler

- **Ürünler:** barkod tarama, alternatif barkodlar, fotoğraf, kategori ve grup, fiyat geçmişi
- **Excel'den aktarım:** ürünleri Excel/CSV dosyasından toplu ekleme ve güncelleme, ürün listesini Excel'e alma
- **Satış:** art arda barkod okutma, indirim, para üstü, bölünmüş ödeme, iptal ve iade, unutulan satışı gününe ekleme
- **Veresiye defteri:** kâğıt defterden borç aktarma, müşteri bakiyesi ve hareketleri, kısmi veresiye satış, tahsilat, borçtan düşen iade, ödeme sözü ve sınır uyarısı, hazır WhatsApp/SMS metni, hesap özeti (PDF, Excel)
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
- **Giriş (isteğe bağlı):** kullanıcı adı ve parola; yönetici hesabı yalnızca profil ekler ve düzenler

Giriş için bir kez Supabase kurulumu gerekir: [docs/GIRIS.md](docs/GIRIS.md). Sunucuda yalnızca hesaplar durur; stok, satış ve müşteriler telefonda kalır. Bir kez giriş yapan telefon internetsiz de açılır. Kurulum yapılmadan uygulama girişsiz çalışır.

Google Drive yedeği için bir kez Google Cloud kurulumu gerekir: [docs/GOOGLE_DRIVE.md](docs/GOOGLE_DRIVE.md). Kurulum yapılmadan uygulamanın geri kalanı çalışır.

Şubeler aynı telefondadır; birden çok telefon arasında eşitleme yoktur. Yedekler uygulama tarafından şifrelenmez.

## Veresiye defterine başlama

1. Diğer > Veresiye defteri > **Defterden aktar** ile müşterileri kâğıt defterde kalan borçlarıyla art arda ekleyin. Bu borç ciroya ve kasaya girmez.
2. Yeni veresiyeyi satışın ödeme adımında **Veresiye** seçerek yazın.
3. Gelen parayı müşteri sayfasındaki **Tahsilat al** ile girin. Yanlış kayıt silinmez, iptal edilir.

Müşteri bilgileri telefonda ve sizin yedeklerinizde durur. Uygulama kendiliğinden mesaj göndermez; WhatsApp, SMS ve paylaşma düğmeleri hazır metni açar, göndermek size kalır.

## Ürünleri Excel'den aktarma

Ürünler sekmesinde sağ üstteki üç nokta ya da Diğer > Excel'den ürün aktar.

1. Kasa veya muhasebe programınızdan ürün listesini **.xlsx** ya da **CSV** olarak alın. Eski **.xls** dosyasını Excel'de açıp "Farklı kaydet" ile .xlsx yapın. Listeniz yoksa aynı ekrandaki boş şablonu doldurun.
2. Her ürün ayrı satırda olsun. Ürün adı ve satış fiyatı gerekir; barkod, kategori, birim, alış fiyatı, KDV ve stok isteğe bağlıdır. Başlıkların adı ve sırası önemli değildir, tanınmayanı siz seçersiniz.
3. Barkod sütunu Excel'de `8,69E+12` gibi görünüyorsa sütunu Sayı (ondalıksız) ya da Metin biçimine çevirip kaydedin.
4. Önizlemeyi kontrol edip onaylayın. Onaydan önce hiçbir şey kaydedilmez. Aktarılamayan satırları nedenleriyle Excel dosyası olarak alıp düzeltebilirsiniz.

Aynı dosyayı yeniden aktarmak ürünleri çoğaltmaz. Kayıtlı ürünlerin stoku aktarımla hiç değişmez; bunun için stok sayımı yapın. Toplu fiyat değişikliği için ürün listesini Excel'e aktarın, fiyatları düzenleyin, geri aktarırken "Mevcut ürünleri de güncelle"yi seçin. Önce yedek alın.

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

Giriş ekranını denemek için `.env.example` dosyasını `.env.local` adıyla kopyalayıp doldurun, sonra `npx expo start` komutunu yeniden başlatın.

Telefona kurulabilen APK (Expo hesabı gerekir):

```bash
npx eas-cli@latest build --platform android --profile preview
```

Bulutta derlenen sürüm `.env.local` dosyasını görmez. Giriş kullanılacaksa iki ayarı derlemeden önce EAS'e de yazın: [docs/GIRIS.md](docs/GIRIS.md). Yazılmazsa uygulama girişsiz derlenir; APK'yı dağıtmadan önce giriş ekranının açıldığını görün.

**Google Play'e çıkmadan önce okuyun:** Elle kurulan APK ile başka anahtarla imzalanan Play sürümü birbirini güncelleyemez; uygulamayı kaldırmak bütün kayıtları siler. Play'e ilk yüklemede mevcut EAS anahtarını verin ya da önce yedek alın: [docs/YAYIN.md](docs/YAYIN.md)

Kod yapısı ve hesaplama kuralları: [docs/MIMARI.md](docs/MIMARI.md)
