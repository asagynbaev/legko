/**
 * Настройка салона в Booka «Просить имя и фамилию при записи».
 *
 * Запросы не меняются: в прежнее поле имени клиента уходит строка «Имя Фамилия».
 * Флаг requireClientSurname приходит в предложении записи; даже без него бэкенд
 * может отказать (400, data.reason = surnameRequired) — тогда спрашиваем фамилию.
 */

export const SURNAME_REQUIRED_REASON = 'surnameRequired';

export const SURNAME_TEXTS = {
  ask: 'Для записи к этому специалисту нужны имя и фамилия. Заполните поля ниже — выбранное время сохранится.',
  invalid: 'Имя и фамилия — минимум по две буквы.',
  firstName: 'Имя',
  lastName: 'Фамилия',
  submit: 'Записаться',
} as const;

/** Отказ записи из-за отсутствующей фамилии; message — текст сервера. */
export class ClientSurnameRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClientSurnameRequiredError';
  }
}

/** Ошибка из тела ответа, если это отказ «нужна фамилия», иначе null. */
export function surnameRefusal(body: unknown): ClientSurnameRequiredError | null {
  const b = body as { message?: unknown; data?: { reason?: unknown } } | null | undefined;
  if (b?.data?.reason !== SURNAME_REQUIRED_REASON) return null;
  return new ClientSurnameRequiredError(typeof b.message === 'string' ? b.message : SURNAME_TEXTS.ask);
}

// Правило — в точности как в Booka (booka/Helpers/ClientSurname.cs): менять только вместе.
/** Разделители слов — как char.IsWhiteSpace. */
const SEPARATORS = /[\t-\r\u0085\p{Z}]+/u;

const tokens = (name: string) => name.split(SEPARATORS).filter(Boolean);

/** Слово имени: не меньше двух букв. Счёт по UTF-16 единицам, как char на сервере. */
const isNameWord = (word: string) => word.split('').filter((c) => /\p{L}/u.test(c)).length >= 2;

/** Минимум два слова по 2+ буквы. */
export function hasSurname(name: string): boolean {
  return tokens(name).filter(isNameWord).length >= 2;
}

export function splitName(name: string): { firstName: string; lastName: string } {
  const [firstName = '', ...rest] = tokens(name);
  return { firstName, lastName: rest.join(' ') };
}

/** «Имя Фамилия», либо null, если какое-то из полей не годится. */
export function joinName(firstName: string, lastName: string): string | null {
  const parts = [tokens(firstName), tokens(lastName)];
  return parts.every((words) => words.some(isNameWord)) ? parts.flat().join(' ') : null;
}
