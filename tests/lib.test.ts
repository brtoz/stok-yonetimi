import { describe, expect, it } from 'vitest';

import { checkDigitValid, normalizeBarcode } from '@/lib/barcode';
import { addDays, isDay, periodRange } from '@/lib/dates';
import { allocate, formatMoney, formatQty, parseMoney, parseQty, unitProfit } from '@/lib/numbers';
import { searchKey } from '@/lib/text';

describe('sayılar', () => {
  it.each([
    ['1.234,56', 123456], ['1,234.56', 123456], ['1234,5', 123450], ['12.50', 1250], ['1.250', 125000], ['₺ 90', 9000],
    ['1.234.567', 123456700], ['-15,00 TL', -1500], [',5', 50], ['', null], ['abc', null], ['1,2,3', null], ['1,999', null], ['-', null],
  ])('parseMoney(%s) = %s', (text, expected) => expect(parseMoney(text)).toBe(expected));
  it.each([['1,250', 1250], ['1.250', 1250], ['3', 3000], ['0,0005', null], ['1.234,5', 1234500]])('parseQty(%s kg) = %s', (text, expected) =>
    expect(parseQty(text, 'kg')).toBe(expected));
  it('biçimler', () => {
    expect(formatMoney(123456789)).toBe('₺1.234.567,89');
    expect(formatMoney(-5)).toBe('-₺0,05');
    expect(formatQty(1250, 'kg')).toBe('1,25 kg');
    expect(formatQty(-5000)).toBe('-5');
  });
  it('dağıtım toplamı korur', () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(7, [0, 0])).toEqual([0, 0]);
    expect(allocate(1000, [3333, 3333, 3334]).reduce((a, b) => a + b)).toBe(1000);
  });
  it('satış fiyatı sıfırken marj hesaplanmaz', () => {
    expect(unitProfit(0, 100).margin).toBeNull();
    expect(unitProfit(3000, 2000)).toEqual({ profit: 1000, margin: expect.closeTo(33.33, 1) });
  });
});

it('barkod', () => {
  expect(normalizeBarcode('0036000291452')).toBe('036000291452');
  expect(normalizeBarcode(' 8690504 000013 ')).toBe('8690504000013');
  expect(checkDigitValid('4006381333931')).toBe(true);
  expect(checkDigitValid('4006381333932')).toBe(false);
  expect(checkDigitValid('036000291452')).toBe(true);
});

it('tarih ve arama', () => {
  expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
  expect(isDay('2026-02-30')).toBe(false);
  expect(periodRange('week', '2027-01-01')).toEqual({ from: '2026-12-28', to: '2027-01-03' });
  expect(periodRange('month', '2028-02-10').to).toBe('2028-02-29');
  expect(searchKey('  ÇİKOLATA  Işıl ')).toBe('cikolata isil');
});
