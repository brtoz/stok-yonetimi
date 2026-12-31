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
| `*_at` / `*_day` | Epoch ms / kayıt anındaki yerel gün `YYYY-MM-DD` |

## Kurallar

- **Stok yalnızca `applyMovement` ile değişir.** Hareket, stok miktarı, ortalama maliyet ve FIFO partileri aynı transaction içinde yazılır. Hareketler tetikleyiciyle korunur; güncellenemez ve silinemez.
- **Transaction içinde yalnızca `tx` kullanılır.** Bütün erişim tek kuyruktan geçer; içeride dıştaki `db` çağrılırsa kuyruk kilitlenir.
- **Maliyet satış anında satıra kopyalanır.** Sonraki alışlar geçmiş kârı değiştirmez. Yöntem (ağırlıklı ortalama / FIFO) ayarlardan seçilir ve yalnızca sonraki satışları etkiler.
- **İptal ve iade ters kayıttır.** Asıl satış değişmez; etkisi, yapıldığı güne eksi olarak yazılır. Böylece kapanmış bir günün raporu sonradan değişmez.
- **Tekrar satılamayan iade** stoğa dönmez; maliyeti zarar olarak kârdan düşer.
- **Raporlar** yalnızca `sale_facts` ve `payment_facts` görünümlerinden hesaplanır.
- **Gün sonu** arşivdir: o anki rakamların kopyasını saklar, aynı gün tekrar alınırsa yeni revizyon açılır.
