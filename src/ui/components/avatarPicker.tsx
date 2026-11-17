import { avatarColors, avatarNames, avatarReference, parseAvatar } from '../../shared/avatars.ts';

import { BotAvatar } from './botAvatar.tsx';

export function AvatarPicker({
  name,
  value,
  onChange,
  errors,
}: {
  name: string;
  value: string | null;
  onChange: (value: string) => void;
  errors?: Array<string>;
}) {
  const selected = parseAvatar(value) ?? { avatar: 1, color: 'original' };
  const preview = avatarReference(selected.avatar, selected.color);
  const colorName = avatarColors.find((entry) => entry.value === selected.color)!.name;

  return (
    <section aria-label="Bot avatar" className="@container rounded-lg bg-base-200 p-4">
      <div className="mb-4 flex items-center gap-4">
        <BotAvatar agent={{ name, avatar_ref: preview }} className="size-16" />
        <div>
          <h3 className="text-sm font-semibold">Give your bot a look</h3>
          <p className="mt-1 text-xs text-muted">Choose a character and body color.</p>
        </div>
      </div>
      <fieldset className="min-w-0">
        <legend className="mb-2 text-xs font-medium">
          Avatar · {avatarNames[selected.avatar - 1]}
        </legend>
        <div className="grid grid-cols-4 gap-2 @min-[18rem]:grid-cols-5">
          {avatarNames.map((label, index) => (
            <label
              key={label}
              className="relative flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-md hover:bg-base-content/5"
              title={label}
            >
              <input
                type="radio"
                name="avatar"
                aria-label={label}
                aria-invalid={!!errors?.length}
                className="peer sr-only"
                checked={selected.avatar === index + 1}
                onChange={() => onChange(avatarReference(index + 1, selected.color))}
              />
              <span className="rounded-md p-1 peer-checked:outline-2 peer-checked:outline-primary peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary">
                <BotAvatar
                  agent={{ name, avatar_ref: avatarReference(index + 1, selected.color) }}
                  className="size-9 @min-[18rem]:size-12"
                />
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="mt-4 min-w-0">
        <legend className="mb-2 text-xs font-medium">Body color · {colorName}</legend>
        <div className="flex flex-wrap">
          {avatarColors.map((entry) => (
            <label
              key={entry.value}
              title={entry.name}
              className="relative grid size-11 cursor-pointer place-items-center rounded-md hover:bg-base-content/5"
            >
              <input
                type="radio"
                name="avatar-color"
                aria-label={entry.name}
                className="peer sr-only"
                checked={selected.color === entry.value}
                onChange={() => onChange(avatarReference(selected.avatar, entry.value))}
              />
              <span
                className="grid size-6 place-items-center rounded-full peer-checked:outline-2 peer-checked:outline-offset-3 peer-checked:outline-primary peer-focus-visible:outline-2 peer-focus-visible:outline-offset-3 peer-focus-visible:outline-primary"
                style={{ backgroundColor: entry.hex ?? undefined }}
              >
                {!entry.hex && (
                  <BotAvatar
                    agent={{ name, avatar_ref: avatarReference(selected.avatar) }}
                    className="size-6"
                  />
                )}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {errors?.map((error) => (
        <p key={error} role="alert" className="mt-2 text-sm text-error">
          {error}
        </p>
      ))}
    </section>
  );
}
