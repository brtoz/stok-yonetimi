# Yayınlama ve imza anahtarı

Android, kurulu bir uygulamayı ancak **aynı anahtarla imzalanmış** yeni sürümle günceller. Bu yüzden Google Play'e ilk yüklemeden önce bu sayfayı okuyun.

## Tuzak

`eas build --profile preview` ile alıp elle kurduğunuz APK, EAS'ın sakladığı anahtarla imzalanır. Google Play ise yeni uygulamalar için varsayılan olarak **kendi ürettiği başka bir anahtarı** kullanır. O durumda:

- Elle kurulan uygulama Play'den, Play'den kurulan uygulama da APK ile güncellenemez. Telefon "uygulama yüklenmedi" ya da "paket çakışıyor" der.
- Tek yol eski uygulamayı kaldırmaktır. **Kaldırınca telefondaki bütün kayıtlar, fotoğraflar ve geri yükleme kopyaları silinir.** Android'in kendi yedeği bu uygulamada kapalıdır, kayıtlar oradan geri gelmez.

## Çözüm 1: Play'e mevcut anahtarı verin (önerilen)

Uygulama bir telefona APK olarak kurulduysa bunu yapın. Anahtar yalnızca **açık test ya da üretim sürümü yayımlanmadan önce** değiştirilebilir.

1. EAS'taki anahtarı indirin:

   ```bash
   npx eas-cli@latest credentials
   ```

   `Android` → APK'yı aldığınız profil (`preview`) → **credentials.json: Upload/Download credentials between EAS servers and your local json** → **Download credentials from EAS to credentials.json**.

   `credentials.json` ve keystore dosyası gizlidir. Depoya eklemeyin, kimseye göndermeyin; güvenli bir yerde ikinci bir kopyasını saklayın.
2. Play Console'da uygulamayı oluşturun ve ilk paketi yükleyin. Üretim paketi için `npx eas-cli@latest build --platform android --profile production` kullanılır.
3. Sürümü açık teste ya da üretime **yayımlamadan** Play Console'da uygulama imzalama sayfasını açın: **Protected with Play → Play Store distribution → Play Store protection → Manage Play app signing**.
4. **Change key** seçin ve kendi anahtarınızı verme seçeneğiyle devam edin. Sayfadaki PEPK aracı anahtarı şifreler; oluşan dosyayı yükleyin. Anahtar adı ve parolalar `credentials.json` içindedir.
5. Denetleyin: Play Console'daki **App signing key certificate** SHA-1'i, `npx eas-cli@latest credentials` çıktısındaki **SHA1 Fingerprint** ile aynı olmalıdır. Farklıysa yayımlamayın.

Menü adları değişebilir; güncel adımlar: [Google Play uygulama imzalama](https://support.google.com/googleplay/android-developer/answer/9842756), [Expo uygulama kimlik bilgileri](https://docs.expo.dev/app-signing/app-credentials/).

Play'deki sürüm numarası da telefondakinden düşük olmamalıdır. `production` profili numarayı kendiliğinden artırır.

Yayımlamadan önce elle APK kurulu, içinde örnek kayıt olan bir telefonda Play iç test sürümüne güncelleyin ve kayıtların durduğunu görün.

## Çözüm 2: Yedekleyip geri yükleyin

Play zaten başka anahtar kullanıyorsa elle kurulan her telefonda:

1. Uygulamada **Diğer → Yedekleme** bölümünden yedek alın.
2. Yedeğin telefonun **dışında** olduğunu kontrol edin: Drive'da görünmeli ya da gönderdiğiniz yerde açılabilmeli. Mümkünse başka bir telefonda geri yükleyip deneyin.
3. Eski uygulamayı kaldırın, Play'den kurun.
4. Yedeği geri yükleyin. Bildirimleri ve otomatik Drive yedeğini yeniden açın.

Google Drive kullanılıyorsa Play'in SHA-1'i için ikinci bir Android istemcisi gerekir: [GOOGLE_DRIVE.md](GOOGLE_DRIVE.md#birden-çok-imza).

## Her zaman

- EAS'taki Android anahtarını silmeyin ve yenilemeyin. Kaybolursa elle kurulan uygulamalar bir daha güncellenemez.
- Bilgisayarda derlenen deneme sürümü (`npx expo run:android`) ayrı bir anahtarla imzalanır; gerçek kayıtların bulunduğu telefona kurmayın.
- Uygulama açılmıyorsa kaldırmayın. Açılış ekranındaki kurtarma seçeneklerini kullanın.
