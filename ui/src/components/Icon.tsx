export function Icon(props: { id: string; class?: string }) {
  return (
    <svg class={props.class ?? "ico"} aria-hidden="true">
      <use href={`#${props.id}`} />
    </svg>
  );
}
