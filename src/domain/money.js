import { DomainError } from './errors.js';

/**
 * Разбор суммы в рублях из строки/числа в копейки (целое).
 * Принимает: 1500, "1 500", "1500,50", "1500.50", "0".
 * Никаких float-вычислений: копейки собираются из строки.
 */
export function parseRubToKopecks(value, fieldName = 'Сумма') {
  if (value === null || value === undefined || value === '') {
    throw new DomainError(`Поле «${fieldName}» обязательно`);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) {
      throw new DomainError(`Поле «${fieldName}»: некорректная сумма`);
    }
    // Округление до копеек; для ввода из UI суммы приходят строками.
    return Math.round(value * 100);
  }
  const raw = String(value).trim().replace(/[\s\u00A0\u202F]/g, '').replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) {
    throw new DomainError(`Поле «${fieldName}»: некорректная сумма «${value}»`);
  }
  const [rub, kop = ''] = raw.split('.');
  return Number(rub) * 100 + Number((kop + '00').slice(0, 2));
}

/** Копейки -> строка «1 610,50 ₽» / «1 610 ₽». */
export function formatKopecks(kopecks, { withCurrency = true } = {}) {
  const sign = kopecks < 0 ? '−' : '';
  const abs = Math.abs(Math.trunc(kopecks));
  const rub = Math.floor(abs / 100);
  const kop = abs % 100;
  const rubStr = String(rub).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0');
  const num = kop === 0 ? rubStr : `${rubStr},${String(kop).padStart(2, '0')}`;
  return `${sign}${num}${withCurrency ? '\u00A0₽' : ''}`;
}
