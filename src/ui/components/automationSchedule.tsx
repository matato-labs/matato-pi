import { useState } from 'react';

import { Field } from './common.tsx';

type Repeat = 'daily' | 'weekdays' | 'weekly' | 'custom';

const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function scheduleParts(schedule: string) {
  const match = schedule.match(/^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-6])$/);
  if (!match || Number(match[1]) > 59 || Number(match[2]) > 23) return null;

  const day = match[3]!;
  const repeat: Repeat = day === '*' ? 'daily' : day === '1-5' ? 'weekdays' : 'weekly';

  return {
    repeat,
    time: `${match[2]!.padStart(2, '0')}:${match[1]!.padStart(2, '0')}`,
    day: repeat === 'weekly' ? day : '1',
  };
}

export function scheduleDescription(schedule: string): string {
  const parts = scheduleParts(schedule);
  if (!parts) return `Custom: ${schedule}`;

  const repeat =
    parts.repeat === 'daily'
      ? 'Every day'
      : parts.repeat === 'weekdays'
        ? 'Weekdays'
        : `Every ${days[Number(parts.day)]}`;

  return `${repeat} at ${parts.time}`;
}

export function AutomationSchedule({
  schedule,
  onChange,
  errors,
}: {
  schedule: string;
  onChange: (schedule: string) => void;
  errors?: Array<string>;
}) {
  const parts = scheduleParts(schedule);
  const [repeat, setRepeat] = useState<Repeat>(parts?.repeat ?? 'custom');
  const time = parts?.time ?? '09:00';
  const day = parts?.day ?? '1';
  const update = (nextRepeat: Repeat, nextTime = time, nextDay = day) => {
    if (nextRepeat === 'custom') return;

    const [hour, minute] = nextTime.split(':').map(Number);
    if (!Number.isInteger(hour) || !Number.isInteger(minute)) return;

    onChange(
      `${minute} ${hour} * * ${nextRepeat === 'daily' ? '*' : nextRepeat === 'weekdays' ? '1-5' : nextDay}`,
    );
  };

  return (
    <div className="flex flex-col gap-4">
      <Field label="Repeat">
        <select
          value={repeat}
          onChange={(event) => {
            const next = event.target.value as Repeat;
            setRepeat(next);
            update(next);
          }}
        >
          <option value="daily">Every day</option>
          <option value="weekdays">Weekdays</option>
          <option value="weekly">Every week</option>
          <option value="custom">Custom cron expression</option>
        </select>
      </Field>
      {repeat === 'custom' ? (
        <Field
          label="Schedule"
          errors={errors}
          hint="Use a cron expression, for example 0 9 * * 1-5 for weekdays at 09:00."
        >
          <input
            required
            value={schedule}
            aria-invalid={!!errors?.length}
            onChange={(event) => onChange(event.target.value)}
          />
        </Field>
      ) : (
        <>
          {repeat === 'weekly' && (
            <Field label="Day">
              <select value={day} onChange={(event) => update(repeat, time, event.target.value)}>
                {days.map((name, index) => (
                  <option key={name} value={index}>
                    {name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label="Time" errors={errors}>
            <input
              type="time"
              required
              value={time}
              aria-invalid={!!errors?.length}
              onChange={(event) => update(repeat, event.target.value)}
            />
          </Field>
        </>
      )}
    </div>
  );
}
