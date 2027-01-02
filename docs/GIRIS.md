# Giriş ve profilleri kurma

Kurulumdan sonra uygulama açılışta kullanıcı adı ve parola ister. Bir **yönetici** hesabı vardır; yönetici yalnızca profil ekler, profillerin adını, kullanıcı adını ve parolasını değiştirir. Eklediği kişiler uygulamayı bugünkü gibi, kısıtlama olmadan kullanır.

Sunucuda **yalnızca hesaplar** durur: ad, kullanıcı adı ve parolanın geri çevrilemeyen özeti. Stok, satış ve müşteriler telefonda kalır. Telefonlar birbirinin kayıtlarını görmez.

Kurulum **bir kez** yapılır ve yaklaşık yarım saat sürer. Yapılmazsa uygulama girişsiz, eskisi gibi çalışır. Supabase'in menü adları zamanla değişebilir; aşağıda İngilizce adlar kullanılmıştır.

> **Yönetici mağaza ekranlarını görmez.** Siz de satış yapacaksanız kendinize ayrıca bir profil ekleyin: biri yönetmek, biri çalışmak için.

## 1. Supabase projesi açın

1. <https://supabase.com/dashboard> adresinde hesap açın ve **New project**'e basın.
2. Ad yazın (örneğin "Stok Girisi"), bölge olarak Avrupa'dan birini seçin (örneğin Frankfurt).
3. Veritabanı parolasını **Generate a password** ile üretip saklayın. Uygulama bunu kullanmaz.
4. **Data API** seçeneği varsa açık kalsın. Projenin hazır olmasını bekleyin.

Supabase hesabınızda iki adımlı doğrulamayı açın. Bu hesaba girebilen herkes profilleri değiştirebilir.

## 2. Dışarıdan kayıt olmayı kapatın

1. **Authentication → Sign In / Providers** bölümüne girin.
2. **Allow new users to sign up** seçeneğini kapatıp kaydedin.
3. Aynı sayfadaki **Email** sağlayıcısını **kapatmayın**; giriş onunla çalışır. İçindeki **Confirm email** seçeneği açık kalsın; kapalı olursa çalışan, Supabase'e doğrudan istek göndererek hesabının adresini değiştirebilir ve kendi girişini bozabilir.

Bu adım unutulursa da yabancı biri içeri giremez: profili olmayan hesap hiçbir şey göremez.

## 3. Tabloyu oluşturun

1. **SQL Editor**'ü açın, yeni bir sorgu başlatın.
2. Projedeki `supabase/migrations/20270102000000_profiller.sql` dosyasının **tamamını** kopyalayıp yapıştırın.
3. **Run**'a basın. "Success. No rows returned" yazmalıdır.

`relation "profiles" already exists` hatası, bu adımın daha önce yapıldığını gösterir; bir şey bozulmaz.

## 4. Fonksiyonu oluşturun

1. **Edge Functions → Deploy a new function → Via Editor** yolunu izleyin.
2. Fonksiyonun adını `profiles` yapın. Başka ad olursa uygulama bulamaz.
3. Düzenleyicideki örnek kodu silin, `supabase/functions/profiles/index.ts` dosyasının tamamını yapıştırın.
4. **Deploy function**'a basın ve başarı iletisini bekleyin.
5. Fonksiyonun sayfasındaki adresin `/functions/v1/profiles` ile bittiğini kontrol edin. Bitmiyorsa silip doğru adla yeniden oluşturun.

Gizli anahtar girmeniz gerekmez; Supabase onu fonksiyona kendisi verir. Öteki ayarları olduğu gibi bırakın.

### 3. ve 4. adımı komutla yapmak

Panel yerine bilgisayardan da kurulabilir. Node.js gerekir. Proje klasöründe:

```bash
npx supabase@latest login
npx supabase@latest link --project-ref PROJE-KODU
npx supabase@latest db push --remote
npx supabase@latest functions deploy profiles --use-api
```

Proje kodu, panel adresindeki `/project/` sözcüğünden sonra gelen 20 harftir. Tabloyu panelden oluşturduysanız `db push` komutunu çalıştırmayın.

## 5. Yönetici hesabını açın

Parolanızı yalnızca Supabase panelindeki parola kutusuna yazın. Dosyaya, mesaja ya da SQL Editor'e yazmayın.

1. **Authentication → Users → Add user → Create new user** yolunu izleyin.
2. **Email address:** kullanıcı adınız ve `@stok.invalid`. Örnek: `patron@stok.invalid`. Bu gerçek bir adres değildir, oraya posta gitmez. Kullanıcı adı 3-30 karakterdir; küçük harf, rakam, nokta, tire ve alt çizgi içerebilir; Türkçe harf ve boşluk içermez, harf ya da rakamla başlayıp biter.
3. **User Password:** en az 8 karakter, başka yerde kullanmadığınız bir parola.
4. **Auto confirm user** işaretli olsun. **Create user**'a basın.
5. **SQL Editor**'de yeni bir sorguya şunu yapıştırın. Adınızı ve **iki** tırnak içindeki `patron@stok.invalid` yerine kendi yazdığınızı koyun:

   ```sql
   insert into public.profiles (id, name, username, role)
   select id, 'Patron', split_part(email, '@', 1), 'admin' from auth.users where email = 'patron@stok.invalid'
   returning name, username, role;
   ```

6. **Run**'a basın. Altta adınız, kullanıcı adınız ve `admin` görünmelidir. Satır çıkmadıysa e-posta eşleşmemiştir; yazımı kontrol edip yeniden çalıştırın.

Yalnızca bir yönetici olabilir; ikincisini veritabanı kabul etmez.

## 6. İki değeri uygulamaya verin

Panelde üstteki **Connect** düğmesinde ya da **Settings → API Keys** bölümünde iki değer vardır:

| Ad | Değer |
| --- | --- |
| `EXPO_PUBLIC_SUPABASE_URL` | Proje adresi: `https://PROJE-KODU.supabase.co` |
| `EXPO_PUBLIC_SUPABASE_KEY` | **Publishable key**: `sb_publishable_` ile başlar |

`sb_publishable_` ile başlayan anahtar yoksa önce **Settings → API Keys** bölümünde oluşturun.

Bu ikisi gizli değildir. **`sb_secret_` ile başlayan anahtarı ve `service_role` anahtarını hiçbir yere kopyalamayın**; onlar bütün kuralları aşar. Yanlışlıkla paylaşırsanız **Settings → API Keys** bölümünden silip yenisini oluşturun.

### Telefona kurulacak APK (EAS)

1. <https://expo.dev> üzerinde projenizi açın, **Environment variables** bölümüne girin.
2. İki değişkeni ekleyin. **Environment** olarak `preview` ve `production`, görünürlük olarak **Plain text** seçin.
3. APK'yı yeniden oluşturun:

   ```bash
   npx eas-cli@latest build --platform android --profile preview
   ```

Değişkenler komutla da eklenebilir. Her ikisini `production` için de yineleyin:

```bash
npx eas-cli@latest env:set --name EXPO_PUBLIC_SUPABASE_URL --value https://PROJE-KODU.supabase.co --environment preview --visibility plaintext
npx eas-cli@latest env:set --name EXPO_PUBLIC_SUPABASE_KEY --value sb_publishable_... --environment preview --visibility plaintext
npx eas-cli@latest env:list --environment preview
```

Değerler derleme sırasında uygulamaya yazılır. Sonradan değiştirirseniz APK'yı yeniden oluşturun.

**Yeni APK'yı eskisinin üzerine kurun. Uygulamayı kaldırmayın; kaldırmak bütün kayıtları siler.** Önce yedek alın.

### Bilgisayarda deneme

Proje klasöründe `.env.local` adlı bir dosya oluşturup `npx expo start` komutunu yeniden başlatın:

```
EXPO_PUBLIC_SUPABASE_URL=https://PROJE-KODU.supabase.co
EXPO_PUBLIC_SUPABASE_KEY=sb_publishable_...
```

Bu dosya projeyle paylaşılmaz ve EAS derlemesine girmez.

## 7. Profil ekleyin

1. Uygulamaya yönetici kullanıcı adı (`patron`) ve parolasıyla girin. `@stok.invalid` yazılmaz.
2. **Profil ekle** ile ad, kullanıcı adı ve parola girin.
3. Kullanıcı adını ve parolayı kişiye siz iletin. Parola sonradan hiçbir yerde görünmez; unutulursa yenisini verirsiniz.
4. **Çıkış yap** deyip telefonu kullanacak kişinin profiliyle girin.

Kullanıcı adında büyük harf ve Türkçe harf sadeleşir: `Ayşe.Işık` yazılırsa `ayse.isik` olur, girişte ikisi de geçer. Parolada büyük küçük harf ve boşluk önemlidir.

Aynı profil birden çok telefonda kullanılabilir; her telefonun kayıtları ayrı kalır.

## İnternet ne zaman gerekir?

- İlk girişte ve çıkıştan sonraki girişte gerekir. Profil eklemek ve düzenlemek de internet ister.
- Giriş yapılmış telefon **süre sınırı olmadan** internetsiz açılır ve satış yapar.
- Uygulama internet buldukça, en sık saatte bir, hesabı arka planda denetler. Bağlantı ya da sunucu sorunu kimseyi dışarı atmaz; yalnızca parolası değişen ya da silinen hesap giriş sayfasına döner.

Çıkış yapmak ve giriş sayfasına dönmek telefondaki kayıtları, yarım kalan işleri ve yedekleri silmez.

## Ne yapmalı?

**Çalışan parolasını unuttu** — Yönetici olarak girin, profili açıp yeni parola yazın. Eski parola hemen geçersiz olur.

**Çalışan işten ayrıldı** — Profilinin parolasını değiştirin. Açık oturumlarının hepsi kapanır. Telefonu internete bağlıysa sonraki denetimde, çoğunlukla bir saat içinde giriş sayfasına döner. **İnternete hiç bağlanmayan telefon açık kalır.** Telefon işletmeninse geri alın. Uygulamada profil silme yoktur.

**Telefon kayboldu** — O telefonda kullanılan profilin parolasını değiştirin. Yönetici hesabı açıksa onunkini de değiştirin. Bu, telefondaki kayıtları silmez; Google'ın "Cihazımı Bul" hizmetiyle telefonu uzaktan kilitleyin ya da silin. Kayıtlarınızı yeni telefona yedekten geri yüklersiniz.

**Yönetici parolasını değiştirmek** — **Sizin hesabınız** bölümünden yapılır. Öteki telefonlardaki yönetici oturumları kapanır.

**Yönetici parolasını unuttunuz** — Uygulamadan sıfırlanamaz; "Send password recovery" de işe yaramaz, çünkü adres gerçek değildir. Yönetici hesabını yeniden açın:

1. **Authentication → Users** listesinde yönetici satırına (`patron@stok.invalid`) tıklayın, en alttan **Delete user** deyin. Yalnızca bu satırı silin.
2. 5. adımı baştan yapın. Aynı kullanıcı adını kullanabilirsiniz.

Öteki profiller ve telefonlardaki kayıtlar bundan etkilenmez.

## Ücretsiz planda projenin durması

Supabase, bir hafta boyunca az kullanılan ücretsiz projeleri durdurur ve önceden e-posta gönderir. Uygulama her gün kullanılıyorsa denetimler çoğunlukla yeterli hareket sağlar, ama bunun garantisi yoktur.

Proje durduğunda:

- Giriş yapılmış telefonlar **çalışmaya devam eder**.
- Yeni giriş, profil ekleme ve parola değiştirme proje açılana kadar beklemelidir. Çıkış yapan kişi bu sırada yeniden giremez.

Açmak için panelde projeyi seçip **Resume project** deyin. Bu, durduktan sonraki **1 yıl** içinde yapılabilir. Ücretli planda proje durmaz.

## Sınırlar

- **Giriş bir ekran kilididir, şifreleme değildir.** Telefondaki kayıtlar ve yedek dosyaları şifrelenmez. Telefonun kendi ekran kilidini mutlaka açın.
- Aynı telefonda başka bir profille girilirse **aynı kayıtlar** görünür. Satışı kimin yaptığı kaydedilmez.
- Uygulama çalışana kendi parolasını değiştirme ekranı sunmaz. Teknik bilgisi olan biri, açık oturumuyla Supabase'e doğrudan istek gönderip kendi parolasını değiştirebilir. Bu ona yeni bir yetki vermez; siz parolayı yeniden belirleyebilirsiniz.

## Sorun giderme

**"Kullanıcı adı ya da parola yanlış"** — İlk kurulumda görüyorsanız **Authentication → Users** listesinde e-postanın `kullanıcıadı@stok.invalid` biçiminde olduğuna bakın.

**"Bu hesabın profili yok"** — 5. adımdaki SQL çalışmamış ya da satır eklememiş. Yeniden çalıştırın.

**"Sunucu kurulumu eksik ya da hatalı"** — Girişte çıkıyorsa 2, 3 ve 6. adımlara, profil eklerken çıkıyorsa 4. adımdaki fonksiyon adına bakın.

**"Sunucu ayarı hatalı" ekranı** — 6. adımdaki iki değerden biri eksik ya da yanlış. Düzeltip yeniden derleyin.

**Giriş sayfası hiç çıkmıyor** — İki değer de derlemeye girmemiş. `env:list` çıktısına bakın ve APK'yı yeniden oluşturun.

**"Bu kullanıcı adı başka bir profilde var", ama listede yok** — Ad, **Authentication → Users** listesindeki profilsiz bir hesapta kalmıştır. Bir dakika sonra yeniden deneyin; uygulama onu kendisi temizler.
