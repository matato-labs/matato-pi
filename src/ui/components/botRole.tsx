export function BotRole({ role }: { role?: string | null }) {
  if (!role) return null;

  return (
    <small className="block truncate text-xs font-normal text-muted" title={role}>
      {role}
    </small>
  );
}
