// Android uygulamayı yalnızca arka plan görevi için başlattığında ekran çizilmez ve _layout.tsx yüklenmez;
// görev bu yüzden girişte tanımlanır.
import './src/lib/background';
import 'expo-router/entry';
