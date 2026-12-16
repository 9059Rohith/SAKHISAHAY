let pending = false;
export function queueSos(event) {
  if (
    event &&
    (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
  )
    return;
  pending = true;
}
export function consumeSos() {
  const requested = pending;
  pending = false;
  return requested;
}
