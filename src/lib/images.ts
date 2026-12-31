import { Directory, File, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { Platform } from 'react-native';

const MAX_SIZE = 800;
export const imageDirectory = () => new Directory(Paths.document, 'products');

/** Fotoğrafı en uzun kenarı 800 px olacak şekilde sıkıştırıp saklar; veritabanına yazılacak adı döner. */
export async function saveProductImage(uri: string, width: number, height: number): Promise<string> {
  const context = ImageManipulator.manipulate(uri);
  if (Math.max(width, height) > MAX_SIZE) context.resize(width >= height ? { width: MAX_SIZE } : { height: MAX_SIZE });
  const rendered = await context.renderAsync();
  const result = await rendered.saveAsync({ compress: 0.7, format: SaveFormat.JPEG });
  if (Platform.OS === 'web') return result.uri;
  const directory = imageDirectory();
  if (!directory.exists) directory.create({ intermediates: true });
  const name = `${Date.now()}-${Math.round(Math.random() * 1e6)}.jpg`;
  await new File(result.uri).move(new File(directory, name));
  return name;
}

/** Saklanan addan görüntülenebilir adres. Uygulama klasörünün yolu değişebildiği için yalnızca ad saklanır. */
export const imageUri = (path: string | null | undefined): string | null =>
  !path ? null : /^(data|blob|https?|file):/.test(path) ? path : new File(imageDirectory(), path).uri;

export function deleteProductImage(path: string | null | undefined): void {
  if (!path || Platform.OS === 'web') return;
  const file = new File(imageDirectory(), path);
  if (file.exists) file.delete();
}
