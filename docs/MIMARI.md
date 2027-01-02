# Mimari

```
src/app       Ekranlar (Expo Router). İş kuralı içermez; servis çağırır.
src/ui        Ortak bileşenler, useQuery / useAction, tarayıcı, grafikler
src/services  İş kuralları. React'ten bağımsızdır, Node'da test edilir.
src/db        Şema, sürüm yükseltme, sıralı transaction kuyruğu
src/lib       Para, miktar, tarih, barkod, dosya biçimleri
tests         node:sqlite üzerinde gerçek şemayla çalışan testler
```

## Birimler

| Alan | Saklama biçimi |
| --- | --- |
| Para | Tam sayı kuruş (`₺12,50` = 1250) |
| Miktar | Tam sayı binde bir (`1 adet` = 1000, `1,25 kg` = 1250) |
| Birim maliyet (`*_x100`) | Kuruşun yüzde biri |
| KDV | Baz puan (`%20` = 2000) |
| `*_at` / `*_day` | Epoch ms / işlemin yerel günü `YYYY-MM-DD` |

## Kurallar

- **Stok yalnızca `applyMovement` ile değişir.** Hareket, stok miktarı, ortalama maliyet, şube stoku ve partiler aynı transaction içinde yazılır. Hareketler tetikleyiciyle korunur; güncellenemez ve silinemez.
- **Transaction içinde yalnızca `tx` kullanılır.** Bütün erişim tek kuyruktan geçer; içeride dıştaki `db` çağrılırsa kuyruk kilitlenir.
- **Maliyet satış anında satıra kopyalanır.** Sonraki alışlar geçmiş kârı değiştirmez. Yöntem (ağırlıklı ortalama / parti maliyeti) ayarlardan seçilir ve yalnızca sonraki satışları etkiler.
- **Geriye dönük satış** (`createSale({ at })`) gün ve saat olarak yapıldığı ana, `created_at` ve stok hareketi olarak kayıt anına yazılır; geçmiş stok hareketleri araya kayıt almaz. Maliyet kayıt anındakidir. Arşivlenmiş gün sonu değişmez, yeni revizyon alınır.
- **İptal ve iade ters kayıttır.** Asıl satış değişmez; etkisi, yapıldığı güne eksi olarak yazılır. Böylece kapanmış bir günün raporu sonradan değişmez.
- **Tekrar satılamayan iade** stoğa dönmez; maliyeti zarar olarak kârdan düşer.
- **Raporlar** `sale_facts` ve `payment_facts`, kasa ve POS karşılaştırması `till_facts`, müşteri bakiyesi `customer_facts` görünümünden hesaplanır.
- **Gün sonu** arşivdir: o anki rakamların kopyasını saklar, aynı gün tekrar alınırsa yeni revizyon açılır.
- **Parti tüketim sırası:** önce SKT'si yakın olan (tarihi geçmiş parti dahil), tarihsizlerde ilk giren. Geri gelen mal kendi SKT ve parti numarasıyla döner. Hangi çıkışın hangi partiden karşılandığı `movement_batches` tablosundadır.
- **Alış satırının toplamı** faturadaki tutardır; birim fiyat ondan kuruşa yuvarlanabilir. Bedelsiz satır ortalama maliyeti düşürür, alış fiyatını değiştirmez. Alış iptalinde fiyat, geçerli son ücretli alışa ya da daha sonra elle girilen fiyata döner. İptalden sonra hesaplanan ortalama, eldeki partilerin hiçbirinde olmayan bir maliyete çıkarsa partilerin kendi maliyeti kullanılır.
- **KDV:** kayıtlı bütün tutarlar KDV dahildir. Alış formunda KDV hariç yazılan fiyat, ürünün oranıyla satır satır çevrilip öyle kaydedilir.
- **Miktar yazımı** birime göre okunur (`parseQty(metin, birim)`): `1.000` adet bin adettir, `1.250` kg bir kilo 250 gramdır.
- **Stok varken maliyet ortalamadır,** bedelsiz malda 0 olabilir. Alış fiyatı yalnızca stok yokken ya da eksiye düşen pay için kullanılır.
- **Pasif ürünün eldeki stoku** stok değerine ve miktarına dahildir; ürün, kritik ve tükenen sayılarına değildir.
- **Kasa raporu kartı da kapsar.** Aynı gün kart (POS) raporu da varsa kart tutarı toplamda bir kez sayılır.
- **Şube:** `products.stock_quantity` işletme toplamı, `product_stock` şube stokudur. Hareket, satış, alış, sayım ve POS raporu bir şubeye aittir; verilmezse etkin şube kullanılır. Maliyet ve minimum stok işletme genelindedir. Şube silinmez, pasife alınır; pasif şubeye hareket yazılamaz.
- **Transfer** malı maliyeti, SKT'si ve parti numarasıyla taşır; toplam stoku, ortalama maliyeti ve kârı değiştirmez.
- **Şema değişikliği** yeni bir sürüm olarak eklenir (`MIGRATIONS`). Yayımlanmış bir sürümün SQL'i değiştirilmez; eski yedekler geri yüklenirken yükseltilir. Yükseltme yabancı anahtarlar açıkken çalışır: başka tablonun bağlı olduğu bir tablo yeniden kurulmaz (eskisi kaldırılırken bağlı satırlar da silinir), yalnızca sütun eklenir.

## Veresiye defteri

- **Veresiye satış ayrı bir kayıt değildir:** satışın `credit` yöntemli, en çok bir tane olabilen ödeme satırıdır ve müşteri ister. Ciro, maliyet, kâr ve stok satış gününde öbür satışlarla aynı hesaplanır. `credit` para değildir; `PAYMENT_METHODS` içinde yoktur, alışta, tahsilatta ve para iadesinde kullanılamaz.
- **Öbür kayıtlar `customer_entries` tablosundadır:** tahsilat, kâğıt defterden devir, düzeltme (borç silme; neden zorunlu) ve alacaklı müşteriye para iadesi. Değiştirilemez ve silinemez (tetikleyici); iptali, iptal edildiği güne ters kayıttır. `src/services/customers.ts` yazar.
- **Bakiye saklanmaz.** Tek kaynağı `customer_facts`'tir; artı borç, eksi alacaktır. İşletme genelinde tektir, kayıtlar şube taşır. Borcun yaşı da hesaplanır: ödenen para en eski borcu önce kapatır, bir satışın iadesi kendi satışından düşer.
- **Tahsilat ciro değildir.** Satış, kâr ve ürün raporlarını değiştirmez; özetin `collections` alanında ayrı durur. Satış ödemelerinin toplamı (veresiye dahil) her zaman ciroya eşittir.
- **Kasadaki nakit** = nakit satış + nakit tahsilat − nakit iade ve iptal − müşteriye geri verilen nakit (`DayEndData.cash`). Yeni alanlar eski arşivlerde yoktur; okurken isteğe bağlıdır.
- **POS karşılaştırmasında** kartla tahsilat ve kartla para iadesi uygulama tutarına dahildir, satış gibi eşleşir. Karşılığı olmayan POS satırı `pos/collect` ekranından tahsilat olarak yazılabilir; kayıt ve eşleşme tek işlemdedir (`collectForRecord`).
- **Veresiye alacak raporu** rapor anındaki durumdur; dönem ve şube süzgeci yoktur. Borcun yaşı (`getDebtAges`) ödemeler en eski borçtan düşülerek bulunur.
- **Kasa raporunda veresiye:** ödeme tipi "veresiye" ya da "açık hesap" olan satırlar raporda ayrı toplanır (`pos_reports.credit_amount`). Yanında para yöntemi ya da "tahsilat" yazan satır ("Açık hesap nakit") borç değil, kasaya giren para sayılır. Rapor bunları listeliyorsa iki tarafın veresiyesi karşılaştırılır. Listelemiyorsa uygulamadaki veresiye farka katılmaz, satışlar "POS'ta yok" sayılmaz ve dışarıda kalan tutar ekranda yazılır (`creditLeftOut`). Veresiyenin yöntemi belirsiz bir toplamın içinde olduğu raporda fark görünür; bu not nedenini gösterir. Veresiye defterinden önce yüklenen raporlarda bu satırlar "Diğer" içinde kalır.
- **İade** önce borçtan düşer: en çok satışın henüz iade edilmemiş veresiyesi kadar. Kalanı seçilen yöntemle geri verilir. Sınırları `getReturnSplit` hesaplar; ekran ve kayıt aynı hesabı kullanır.
- **Arşivleme ve kişisel bilgileri silme** yalnızca bakiye sıfırken yapılır. Arşivdeki müşterinin eski satışı iptal edilip bakiyesi oluşursa müşteri listeye döner. Kişisel bilgileri silinmişse bakiyesi kapanınca kendiliğinden arşive geçer.
- **Müşteri seçici** tezgâhta müşterinin önünde açılır; listede kimsenin borcu yazmaz ve sıra borca göre değildir. Borç yalnızca seçilen müşteride görünür.
- **Ödeme sözü bildirimi** ad ve tutar içermez; kilit ekranında görünebilir.
- **Ekranlar** `src/app/customer/`, ortak parçalar `src/features/customers/` içindedir. Hesap özeti (`statement.ts`) müşteriye verildiği için notları, düzeltme ve iptal nedenlerini, telefonu yazmaz; yeni alan eklerken test bunu denetler. Mesajlar `contact.ts` ile telefonun kendi uygulamasında açılır; `wa.me` yerine `whatsapp://` kullanılır, çünkü WhatsApp yoksa adres numarayı ve metni tarayıcıya taşır.

## Excel'den ürün aktarımı

- Akış `src/features/import/` içindedir: `read.ts` dosyayı okur ve sütunları tanır, `plan.ts` veritabanına dokunmadan planı kurar, `service.ts` planı yazar. Ekranlar yalnızca planı gösterir.
- **Plan yazılırken yeniden kurulur.** `importProducts` aynı işlem içinde planı güncel kayıtlarla karşılaştırır; fark varsa hiçbir şey yazmaz. Yazma tek işlemdir ve `createProduct` / `updateProduct` üzerinden geçer.
- **Kayıtlı ürünün stoku aktarımla değişmez,** boş hücre kayıtlı değeri silmez, dosyadaki 0 fiyat yok sayılır. Barkod eklenir, silinmez.
- **Hangi ürün olduğu kesin olmayan satır yazılmaz.** Önce barkoda bakılır; barkodsuz satırda ad yalnızca tek ürüne uyuyorsa geçerlidir.
- **Excel'deki sayı hücresi kesin değerdir.** Metin yazımdaki "1,234" gibi belirsizlikler sütunun geri kalanından çözülür, çözülemezse satır uyarılır ya da reddedilir.
- Ürün listesi aynı sütunlarla dışa aktarılır. Aktarımın okuduğu bir alan eklenirse `productListFile` ve şablon da değişmelidir; gidiş dönüş testi bunu denetler.
- Sihirbaz tek ekrandır (`src/app/product/import.tsx`); adımlar arasında taşınan seçimler `ImportSession` içindedir. Geri tuşu bir adım geri gider, seçimler durur. Önizleme, seçenek ya da kayıtlar değişince planı yeniden kurar; plan güncel değilken kaydetme düğmesi kapalıdır.
- Uzun adımlar `Steps` üreteçleridir (`src/lib/steps.ts`): ilerleme bildirir, ekranın çizilmesi için ara verir.

## Arka plan ve bildirimler

- Bildirimler yereldir, sunucu yoktur. Olaylar `notifications` tablosuna `dedupe_key` ile bir kez yazılır; durum düzelip tekrar bozulursa yeniden bildirilir.
- SKT, POS, ödeme sözü ve gün sonu bildirimleri önceden zamanlanır; Android'in arka plan görevini ne zaman çalıştıracağı belli olmadığı için ona dayanmaz.
- Arka plan görevi `index.js` içinde yüklenir. Ekran çizilmeden başlatıldığında da tanımlı olması için bu satır kaldırılmamalıdır.

## Giriş ve profiller

- Sunucu (Supabase) yalnızca hesapları tutar. Kod `src/features/auth/` içindedir: `api.ts` HTTP katmanı, `session.ts` oturum kuralları (React'ten bağımsız, sahte sunucuyla test edilir), `config.ts` ayar denetimi. Sunucu tarafı `supabase/` klasöründedir.
- Resmî istemci yerine doğrudan `fetch` kullanılır: beş uç yeterlidir, hangi hatanın çıkış yaptıracağı ve anahtarın ne zaman kaydedileceği bu kodda görünür. Tek ek paket `expo-secure-store`'dur.
- **Kapı `_layout.tsx` içindedir.** Giriş yapılmamışken ya da yönetici girmişken yönlendirici hiç çizilmez; bağlantı ve bildirim hedefi dahil hiçbir mağaza ekranı açılamaz. `DraftRecovery`, `NotificationService` ve `RecoveryScreen` de yalnızca mağazada yer alır. Yeni ekran için ek denetim gerekmez.
- **Ayar:** `EXPO_PUBLIC_SUPABASE_URL` ve `EXPO_PUBLIC_SUPABASE_KEY` derlemede koda yazılır. İkisi de boşsa giriş yoktur. Biri eksik ya da yanlışsa hata ekranı açılır; giriş sessizce kapanmaz. Gizli anahtar reddedilir.
- **Yalnızca kesin yanıt çıkış yaptırır:** geçersiz ya da kapatılmış oturum, silinmiş hesap, profil satırının olmaması. Ağ hatası, süre aşımı, 5xx, 429, duraklatılmış proje ve tanınmayan her hata oturumu sürdürür. Yeni hata kodu eklenecekse yeri `SESSION_ENDED` listesidir.
- **Denetim arka plandadır,** açılışı bekletmez: her açılışta, sonra uygulama öndeyken saatte bir; son deneme başarısızsa daha erken. Ad ve rol değişikliği de burada alınır. Parolası değişen kişi internetsiz telefonda çalışmayı sürdürür, internete ilk bağlandığındaki denetimde çıkar.
- **Yenileme anahtarı tek kullanımlıktır.** Aynı anda tek yenileme yapılır, yeni anahtar kullanılmadan önce kaydedilir. Arada uygulama kapanırsa telefondaki bir önceki anahtardır ve Supabase onu kabul eder; iki adım geridekini kabul etmez. Bu yüzden kayıt başarısızken yeniden yenilenmez.
- **Telefonda saklanan:** sunucu adresi, yenileme anahtarı ve profil (1 KB'tan az), `expo-secure-store` içinde; web önizlemesinde `localStorage`. Parola ve erişim anahtarı yazılmaz. Veritabanında ve yedekte oturum bulunmaz.
- **Çıkış** yalnızca oturumu siler; kayıtlara, taslaklara ve yedeklere dokunmaz. İnternet yoksa sunucudaki oturum açık kalır, parolayı değiştirmek onu da kapatır. Arka plandaki yedek ve zamanlanmış bildirimler çıkıştan sonra da sürer.
- **Yönetici kendi parolasını değiştirince** sunucu bütün oturumlarını kapatır; uygulama bu telefonda yeni parolayla kendiliğinden yeniden girer. Giremezse nedenini yazarak giriş ekranına döner.
- Kullanıcı adı `<ad>@stok.invalid` adresine çevrilir. `normalizeUsername` ve alan adı, `supabase/functions/profiles/index.ts` içindekiyle aynı kalmalıdır.
- `configureAndroidBackup: false`: eklentinin yedek kuralları yalnızca kendi dosyasını sayar ve yeni telefona aktarımda veritabanını dışarıda bırakırdı. Aktarılan oturum yeni telefonda çözülemez, yeniden giriş istenir.

## Google Drive

`src/features/backup/driveApi.ts` yalnızca HTTP katmanıdır ve sahte Drive ile test edilir; `drive.ts` telefon tarafını bağlar. Yalnızca `drive.file` izni istenir. Eski yedekler, yeni yedek doğrulandıktan sonra ve yalnızca bu kuruluma ait olanlardan silinir.

## Yarım kalan işler

- Açık sayım, satış ve alış formu `src/lib/drafts.ts` ile `taslaklar/` klasörüne yazılır: en geç yarım saniyede bir ve uygulama arka plana geçerken. Her yazış yeni dosyadır, bir önceki kalır; yarım yazılan dosya okunurken atlanır.
- **Çift kayıt olmaz.** Dosya veritabanıyla aynı anda silinemediği için kayıt `saveOnce` ile yapılır: taslağın kimliği kayıtla aynı işlemde `counters` tablosuna yazılır. Kimliği orada olan taslak önerilmez ve yeniden kaydedilemez.
- Devam ederken (`src/features/drafts/resume.ts`) ürün, fiyat, stok ve şube veritabanından yeniden okunur, değişenler kullanıcıya söylenir. Sayımda stoku değişen ürün yeniden saydırılır.
- Geri yükleme `draftScope` ayarını aynı işlemde değiştirir; önceki veritabanından kalan taslaklar geçersiz olur.
- Taslağın içeriğinin biçimi değişirse `types.ts` içindeki `version` artırılır; eski biçimdeki taslaklar silinir.

## Yedek ve kurtarma

- **Tek geri yükleme yolu** `restoreBackup`'tır (`src/lib/safetyCopy.ts`). Önce şimdiki kayıtları `geri-alma/` klasörüne yedek biçiminde yazar, sonra yedeği tek SQLite işlemiyle koyar. Tek kopya tutulur; geri alma da aynı yoldan geçtiği için kendisi de geri alınabilir.
- **Telefona ait ayarlar** (`DEVICE_SETTINGS`) yedekle taşınmaz: bildirim ve Drive durumu, son yedek zamanları, hatırlatma süresi.
- **Yedek hatırlatması** (`backupReminder.ts`) son dosya ve Drive yedeğinin yenisine bakar. Yedekten sonra kayıt girilmediyse uyarmaz. Dosyanın paylaşılan yerde saklanıp saklanmadığı bilinemez.
- **Şema yükseltmesinden önce** veritabanının kopyası alınır, başarılı açılışta silinir.
- **Veritabanı açılamazsa** `_layout.tsx` yönlendirici yerine `RecoveryScreen` çizer. Kurtarma bozuk dosyayı `bozuk-veritabani/` klasörüne taşır. Hazır veritabanı önce `stok-yeni.db` adıyla durur; değişim yarıda kalırsa sonraki açılış tamamlar.
- Veritabanı dosyalarına yalnızca `src/db/files.ts` dokunur.
