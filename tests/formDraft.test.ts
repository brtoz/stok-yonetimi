import { beforeEach, describe, expect, it, vi } from 'vitest';

const files = new Map<string, string>();
const pending = vi.fn();
const deleted: (string | null | undefined)[] = [];
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-image-picker', () => ({ getPendingResultAsync: () => pending() }));
vi.mock('expo-file-system', () => ({
  Paths: { document: 'doc' },
  File: class {
    constructor(private dir: string, private name: string) {}
    get exists() { return files.has(this.name); }
    writeSync(text: string) { files.set(this.name, text); }
    textSync() { return files.get(this.name); }
    delete() { files.delete(this.name); }
  },
}));
vi.mock('@/lib/images', () => ({
  saveProductImage: async (uri: string) => `kayitli-${uri}`,
  deleteProductImage: (path?: string | null) => void deleted.push(path),
}));

const { clearDraft, discardDraftImage, recoverDraft, recoveredForm, storeDraft, takeStoredDraft } = await import('@/features/products/formDraft');
const form = (image: string | null) => ({ image, name: 'Çay' }) as never;

describe('fotoğraf seçerken kapanan form', () => {
  beforeEach(() => { files.clear(); deleted.length = 0; pending.mockReset(); });

  it('taslak bir kez okunur; normal dönüşte iz bırakmaz', () => {
    storeDraft({ productId: null, original: null, form: form(null) });
    expect(takeStoredDraft()?.form.name).toBe('Çay');
    expect(takeStoredDraft()).toBeNull();
    storeDraft({ productId: null, original: null, form: form(null) });
    clearDraft();
    expect(takeStoredDraft()).toBeNull();
  });

  it('bekleyen fotoğraf forma eklenir, önceki kaydedilmemiş fotoğraf silinir', async () => {
    pending.mockResolvedValue({ canceled: false, assets: [{ uri: 'yeni', width: 10, height: 10 }] });
    await recoverDraft({ productId: 7, original: 'eski.jpg', form: form('taslak.jpg') });
    expect(deleted).toEqual(['taslak.jpg']);
    expect(recoveredForm('1', 7)?.image).toBe('kayitli-yeni');
    expect(recoveredForm('1', null)).toBeUndefined();
    expect(recoveredForm(undefined, 7)).toBeUndefined();
  });

  it('seçim iptal edilmişse yalnızca bilgiler gelir; kayıtlı fotoğraf hiç silinmez', async () => {
    pending.mockResolvedValue(null);
    await recoverDraft({ productId: null, original: null, form: form(null) });
    expect(recoveredForm('1', null)?.name).toBe('Çay');
    discardDraftImage({ productId: 7, original: 'eski.jpg', form: form('eski.jpg') });
    expect(deleted).toEqual([]);
  });

  it('bozuk taslak dosyası uygulamayı durdurmaz', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    files.set('urun-taslagi.json', '{');
    expect(takeStoredDraft()).toBeNull();
    expect(files.size).toBe(0);
  });
});
