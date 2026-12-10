/**
 * Граница онлайн-записи в Booka: «не раньше чем через N минут / N календарных дней».
 *
 * Партнёрские слоты уже не отдают время раньше границы; создание записи (Partner и
 * PsychologistMatch) отказывает 422 с data.errorCode = min_hours_before_booking:
 *   bookableFrom — первая доступная минута, местное время салона («2026-12-10T00:00»);
 *   byDays / minDaysAhead — граница задана календарными днями.
 * Дату и время берём из bookableFrom строкой, БЕЗ перевода часовых поясов.
 */

export const ONLINE_CUTOFF_ERROR_CODE = 'min_hours_before_booking';

export const SALON_WHATSAPP_URL = 'https://wa.me/996700595393';

/** Отказ записи «слишком рано» по правилу салона. */
export class OnlineCutoffError extends Error {
  constructor(
    message: string,
    readonly bookableFrom: string | null,
    readonly byDays: boolean,
    readonly minDaysAhead: number | null,
  ) {
    super(message);
    this.name = 'OnlineCutoffError';
  }
}

const BOOKABLE_FROM = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/;

function parseBookableFrom(value: unknown) {
  const m = typeof value === 'string' ? BOOKABLE_FROM.exec(value) : null;
  return m ? { date: `${m[1]}-${m[2]}-${m[3]}`, dd: m[3], mm: m[2], time: `${m[4]}:${m[5]}` } : null;
}

/** Ошибка из тела ответа, если это отказ «рано», иначе null. */
export function onlineCutoffRefusal(body: unknown): OnlineCutoffError | null {
  const b = body as { message?: unknown; data?: Record<string, unknown> } | null | undefined;
  const d = b?.data;
  if (!d || d.errorCode !== ONLINE_CUTOFF_ERROR_CODE) return null;
  const bookableFrom = parseBookableFrom(d.bookableFrom) ? (d.bookableFrom as string) : null;
  // Поля byDays может не быть (старый бэкенд, правило в минутах) — тогда граница по минутам.
  const byDays = d.byDays === true;
  const days = typeof d.minDaysAhead === 'number' ? d.minDaysAhead : null;
  return new OnlineCutoffError(typeof b?.message === 'string' ? b.message : '', bookableFrom, byDays, days);
}

/**
 * Что сказать клиенту. appointmentDate — день, который он выбрал (yyyy-MM-dd): если граница
 * по минутам уходит на другой день, к времени добавляем дату.
 */
export function onlineCutoffText(error: OnlineCutoffError, appointmentDate?: string): string {
  const from = parseBookableFrom(error.bookableFrom);
  const choose = 'Выберите другое время — введённые данные сохранены.';
  if (error.byDays) {
    // Первый открытый день — из bookableFrom как есть (местная дата салона, без пересчёта пояса).
    const first = from ? ` Первый открытый день — ${from.dd}.${from.mm}.` : '';
    if ((error.minDaysAhead ?? 1) <= 1 || !from) {
      return `Запись онлайн открыта со следующего дня.${first} ${choose}`;
    }
    return `Запись онлайн открыта с ${from.dd}.${from.mm}. ${choose}`;
  }
  if (!from) return `Это время уже недоступно для онлайн-записи. ${choose}`;
  const when = appointmentDate && appointmentDate !== from.date ? `${from.dd}.${from.mm} ${from.time}` : from.time;
  return `Ближайшее время — с ${when}. ${choose}`;
}

/** Текст, когда в запрошенном диапазоне нет ни одного свободного дня. */
export function noSlotsText(who: string): string {
  return `У ${who} сейчас нет свободного времени для онлайн-записи. Попробуйте выбрать другого специалиста или напишите нам в [WhatsApp](${SALON_WHATSAPP_URL}) — подберём время вручную.`;
}
