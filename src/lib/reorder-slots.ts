export function slotAtPosition(rowEnds: readonly number[], position: number) {
  const index = rowEnds.findIndex((end) => position < end);
  return index === -1 ? rowEnds.length - 1 : index;
}

export function moveToSlot<T>(items: readonly T[], from: number, to: number) {
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}
