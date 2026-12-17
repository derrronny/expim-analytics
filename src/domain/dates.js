import { DomainError } from './errors.js';

/** Проверяет дату в формате ГГГГ-ММ-ДД и её существование в календаре. */
export function assertDate(value, field = 'Дата') {
  const s = String(value ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    throw new DomainError(`Поле «${field}»: ожидается дата в формате ГГГГ-ММ-ДД`, 400);
  }
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) {
    throw new DomainError(`Поле «${field}»: несуществующая дата ${s}`, 400);
  }
  return s;
}
