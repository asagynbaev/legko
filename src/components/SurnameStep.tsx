import { FormEvent, useState } from 'react';
import type { BookingSuggestion } from '../api/psychologistMatchApi';
import { joinName, splitName, SURNAME_TEXTS } from '../lib/clientSurname';

/** Отложенная запись: ждёт фамилию. Живёт в родителе, чтобы ввод не терялся при закрытии чата. */
export interface PendingSurname {
  booking: BookingSuggestion;
  firstName: string;
  lastName: string;
}

/** Уже введённое клиентом не затираем; пустое подставляем из имени, которое собрал чат. */
export function toPendingSurname(prev: PendingSurname | null, booking: BookingSuggestion): PendingSurname {
  const fromChat = splitName(booking.clientName ?? '');
  return {
    booking,
    firstName: prev?.firstName || fromChat.firstName,
    lastName: prev?.lastName || fromChat.lastName,
  };
}

interface SurnameStepProps {
  value: PendingSurname;
  disabled: boolean;
  onChange: (value: PendingSurname) => void;
  /** booking с clientName = «Имя Фамилия», остальной выбор (время, услуги) без изменений */
  onSubmit: (booking: BookingSuggestion) => void;
}

export default function SurnameStep({ value, disabled, onChange, onSubmit }: SurnameStepProps) {
  const [invalid, setInvalid] = useState(false);

  const update = (patch: Partial<PendingSurname>) => {
    setInvalid(false);
    onChange({ ...value, ...patch });
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (disabled) return;
    const clientName = joinName(value.firstName, value.lastName);
    if (!clientName) {
      setInvalid(true);
      return;
    }
    onSubmit({ ...value.booking, clientName });
  };

  return (
    <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 10, margin: '8px 0 16px' }} noValidate>
      <input
        type="text"
        className="fp-input"
        placeholder={SURNAME_TEXTS.firstName}
        aria-label={SURNAME_TEXTS.firstName}
        autoComplete="given-name"
        maxLength={50}
        value={value.firstName}
        onChange={e => update({ firstName: e.target.value })}
      />
      <input
        type="text"
        className="fp-input"
        placeholder={SURNAME_TEXTS.lastName}
        aria-label={SURNAME_TEXTS.lastName}
        autoComplete="family-name"
        maxLength={50}
        value={value.lastName}
        onChange={e => update({ lastName: e.target.value })}
      />
      {invalid && <div className="fp-error" role="alert">{SURNAME_TEXTS.invalid}</div>}
      <button type="submit" className="fp-btn fp-btn-primary" disabled={disabled}>
        {SURNAME_TEXTS.submit}
      </button>
    </form>
  );
}
