import type { Filters } from './types';

export const genres = [
  ['комедия', 'Комедия'],
  ['драма', 'Драма'],
  ['фантастика', 'Фантастика'],
  ['триллер', 'Триллер'],
  ['мультфильм', 'Мультфильм'],
  ['приключения', 'Приключения'],
  ['мелодрама', 'Мелодрама'],
  ['ужасы', 'Ужасы'],
] as const;
export const cuisines = [
  ['italian', 'Итальянская'],
  ['japanese', 'Японская'],
  ['georgian', 'Грузинская'],
  ['pizza', 'Пицца'],
  ['coffee_shop', 'Кофе'],
  ['asian', 'Азиатская'],
  ['burger', 'Бургеры'],
  ['european', 'Европейская'],
  ['russian', 'Русская'],
  ['chinese', 'Китайская'],
  ['mexican', 'Мексиканская'],
] as const;

export function defaultFilters(): Filters {
  return { genre: '', year_from: 1900, year_to: new Date().getFullYear(), radius: 1500, cuisine: '' };
}
