# Google Drive yedeğini kurma

Uygulama yedekleri kullanıcının kendi Google Drive hesabına yükler. Bunun için Google'ın uygulamayı tanıması gerekir. Aşağıdaki kurulum **bir kez** yapılır, ücretsizdir ve yaklaşık yarım saat sürer. Kurulum yapılmadan da uygulama çalışır; yalnızca Drive'a bağlanılamaz, dosyaya yedekleme etkilenmez.

Uygulamaya **anahtar, parola ya da istemci kimliği yazılmaz**. Google uygulamayı iki bilgiden tanır: paket adı (`com.brtoz.stokyonetimi`) ve APK'yı imzalayan sertifikanın SHA-1 parmak izi.

Google'ın menü adları zamanla değişebilir; aşağıda İngilizce adlar kullanılmıştır.

## 1. APK'yı oluşturun ve SHA-1'i öğrenin

Bilgisayarda Node.js ve bir Expo hesabı gerekir. Proje klasöründe:

```bash
npx eas-cli@latest login
npx eas-cli@latest build --platform android --profile preview
```

İlk seferde proje oluşturma ve imza anahtarı (keystore) üretme sorularını onaylayın. Bitince verilen bağlantıyı telefonda açıp APK'yı kurun.

Sonra parmak izini görün:

```bash
npx eas-cli@latest credentials
```

1. `Android` seçin.
2. "Which build profile do you want to configure?" sorusunda `preview` seçin.
3. Ekrandaki **SHA1 Fingerprint** satırını kopyalayın (`AB:CD:…` biçiminde 20 çift). SHA-256 satırı değil.

İmza anahtarını kaybetmeyin ve değiştirmeyin: SHA-1 değişirse 5. adım yeniden yapılır, telefondaki uygulama da üzerine güncellenemez.

## 2. Google Cloud projesi açın

1. <https://console.cloud.google.com> adresine Google hesabınızla girin.
2. Üstteki proje seçiciden **New project** ile proje oluşturun (örneğin "Stok Yonetimi") ve onu seçin.

## 3. Google Drive API'yi açın

**APIs & Services → Library** bölümünde "Google Drive API"yi arayın, açın ve **Enable**'a basın.

## 4. İzin ekranını hazırlayın

1. Menüden **Google Auth Platform → Branding** bölümüne girin, **Get started**'a basın.
2. Uygulama adını ve destek e-postasını yazın.
3. **Audience** olarak **External** seçin.
4. İletişim e-postasını yazın, koşulları kabul edip **Create**'e basın.
5. **Data Access → Add or remove scopes** bölümünde yalnızca şunu ekleyin ve kaydedin:

   ```
   https://www.googleapis.com/auth/drive.file
   ```

Bu izin yalnızca uygulamanın kendi oluşturduğu dosyalara erişir; Drive'daki öteki dosyalar görünmez. Google bunu "hassas olmayan" (non-sensitive) izin sayar.

### Deneme mi, yayın mı?

**Audience** sayfasında iki durum vardır:

| Durum | Kim bağlanabilir | İzin süresi |
| --- | --- | --- |
| Testing | Yalnızca **Test users** listesine eklenen hesaplar (en çok 100) | 7 gün; sonra yeniden bağlanmak gerekir |
| In production | Google hesabı olan herkes | 7 günlük sınır yoktur |

Otomatik yedeğin kesilmemesi için kurulum çalıştıktan sonra **Publish app** ile **In production** durumuna geçin. Yalnızca `drive.file` istendiği için uygulama doğrulaması zorunlu değildir. İzin ekranında uygulamanın adının ve logosunun görünmesini isterseniz Google ayrıca marka doğrulaması ister; yedekleme için gerekmez.

## 5. Android istemcisini ekleyin

1. **Google Auth Platform → Clients → Create client**.
2. **Application type:** `Android`
3. **Name:** istediğiniz ad (örneğin "Stok APK")
4. **Package name:** `com.brtoz.stokyonetimi`
5. **SHA-1:** 1. adımda kopyaladığınız parmak izi
6. **Create**.

Verilen istemci kimliğini uygulamaya yazmanız gerekmez. Değişikliğin geçerli olması birkaç dakikadan birkaç saate kadar sürebilir.

Google, altı ay hiç kullanılmayan istemcileri siler ve 30 gün önceden e-posta gönderir. Silinen istemci 30 gün içinde geri getirilebilir.

### Birden çok imza

Her imza için ayrı bir Android istemcisi eklenir; paket adı aynı kalır.

- **Bilgisayarda derlenen deneme sürümü** (`npx expo run:android`): `android` klasörü oluştuktan sonra proje klasöründe

  ```bash
  keytool -list -v -keystore android/app/debug.keystore -alias androiddebugkey -storepass android
  ```

  Çıktıdaki `SHA1:` satırını kullanın. `keytool` Java ile birlikte gelir. Bu anahtar herkeste aynı olan hazır bir deneme anahtarıdır; dağıtacağınız APK'yı bununla imzalamayın.
- **Google Play'den dağıtım:** Google uygulamayı kendi anahtarıyla yeniden imzalar. Play Console'daki uygulama imzalama sayfasından **App signing key certificate** SHA-1'ini alın.

## 6. Telefonda bağlayın

1. Uygulamada **Diğer → Yedekleme → Google hesabını bağla**.
2. Hesabı seçin. İzin ekranında Google Drive kutusu varsa **işaretleyin**; boş bırakılırsa uygulama bağlanmaz.
3. **Şimdi yedekle** ile deneyin. Drive'da "Stok Yönetimi Yedekleri" klasörü oluşur.
4. İsterseniz **Otomatik yedekle**'yi açın.

## Bilmeniz gerekenler

- Uygulama yedekleri **şifrelemez**. Google hesabınıza girebilen kişi yedeği indirip okuyabilir; hesabınızda iki adımlı doğrulamayı açın.
- Geri yükleme, telefondaki **bütün kayıtların** yerine yedektekileri koyar.
- Otomatik yedek, kayıtlar değiştiyse yaklaşık günde bir alınır. Zamanı Android belirler; pil tasarrufu gecikmeye yol açabilir. Uygulama ayarlardan "Durmaya zorla" ile kapatılırsa, yeniden açılana kadar arka planda çalışmaz.
- Yeni yedekten sonra yalnızca **aynı telefonun** eski yedekleri silinir. Uygulama kaldırılıp yeniden kurulursa eski yedekler "Başka telefon ya da eski kurulum" olarak görünür; onları listeden siz silersiniz.
- **Yeni telefona geçiş:** uygulamayı kurun, aynı Google hesabını bağlayın, listeden yedeği geri yükleyin. Drive bağlantısı, otomatik yedek ve bildirim izni yedekle taşınmaz; yeni telefonda yeniden açılır.
- **Bağlantıyı kes** yalnızca o telefondaki oturumu kapatır. İzni tamamen kaldırmak için <https://myaccount.google.com/connections> sayfasını kullanın.

## Sorun giderme

**"Google bu uygulamayı tanımadı (DEVELOPER_ERROR)"**
Google Cloud'daki bilgiler telefondaki APK ile uyuşmuyor. Sırayla bakın:

1. İstemci türü `Android` mi? (Web değil)
2. Paket adı tam olarak `com.brtoz.stokyonetimi` mi?
3. SHA-1, **telefonda kurulu olan** APK'nın imzası mı? EAS ile alınan APK ve bilgisayarda derlenen sürüm farklı imzalanır. Elinizdeki APK'nın imzasını görmek için:

   ```bash
   keytool -printcert -jarfile uygulama.apk
   ```

   Bu komut "Not a signed jar file" derse Android SDK'daki `apksigner verify --print-certs uygulama.apk` komutunu kullanın.
4. SHA-256 yerine SHA-1 mi girildi?
5. İstemciyi yeni eklediyseniz birkaç saat bekleyip yeniden deneyin.

**"Google Drive API açık değil"** — 3. adımı aynı projede yapın, birkaç dakika bekleyin.

**Google "access_denied" ya da "erişim engellendi" diyor** — Uygulama Testing durumunda ve hesap test kullanıcısı değil. Hesabı **Audience → Test users** listesine ekleyin ya da yayına alın.

**Her hafta yeniden bağlanmak gerekiyor** — Uygulama Testing durumunda. **Publish app** ile yayına alın.

**"Drive izni verilmedi"** — Yeniden bağlanın ve izin ekranındaki Google Drive kutusunu işaretleyin.

**"Google Drive depolama alanınız dolu"** — Drive'da yer açın ya da saklanacak yedek sayısını azaltın. Azaltma, bir sonraki başarılı yedekten sonra etkili olur; hemen yer açmak için eski yedekleri listeden silin.
