export function FieldError({ id, messages }: { id?: string; messages?: string[] }) {
  if (!messages?.length) return null;
  return <p id={id} className="mt-1.5 text-sm text-destructive">{messages[0]}</p>;
}
