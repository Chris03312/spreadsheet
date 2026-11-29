// Ctrl+Arrow like Excel / Google Sheets, along one line of cells: from a filled
// cell with a filled neighbour, go to the last filled cell before a gap;
// otherwise go to the next filled cell. With nothing ahead, stop at `last`
// (the end of the content, not the end of the sheet).
// filled(i) -> bool, at: current index, step: +1 / -1, last: index of the far edge.
export function jumpEdge(filled, at, step, last) {
  const inside = (i) => (step > 0 ? i <= last : i >= 0);
  let i = at + step;
  if (!inside(i)) return at;
  if (filled(at) && filled(i)) {
    while (inside(i + step) && filled(i + step)) i += step;
    return i;
  }
  while (inside(i + step) && !filled(i)) i += step;
  return i;
}
