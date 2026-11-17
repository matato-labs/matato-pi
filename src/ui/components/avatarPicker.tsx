import { avatarNames, avatarReference, parseAvatar } from '../../shared/avatars.ts';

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
  const selected = parseAvatar(value) ?? 1;

  return (
    <section aria-label="Bot avatar" className="@container rounded-lg bg-base-200 p-4">
      <div className="mb-4 flex items-center gap-4">
        <BotAvatar agent={{ name, avatar_ref: avatarReference(selected) }} className="size-16" />
        <div>
          <h3 className="text-sm font-semibold">Give your bot a look</h3>
          <p className="mt-1 text-xs text-muted">Choose a character for your bot.</p>
        </div>
      </div>
      <fieldset className="min-w-0">
        <legend className="mb-2 text-xs font-medium">Avatar · {avatarNames[selected - 1]}</legend>
        <div className="grid grid-cols-4 gap-2 @min-[18rem]:grid-cols-6">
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
                checked={selected === index + 1}
                onChange={() => onChange(avatarReference(index + 1))}
              />
              <span className="rounded-md p-1 peer-checked:outline-2 peer-checked:outline-primary peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary">
                <BotAvatar
                  agent={{ name, avatar_ref: avatarReference(index + 1) }}
                  className="size-9 @min-[18rem]:size-12"
                />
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
