// A line between two cells can be saved on both of them (one's bottom, the other's
// top). Like Google Sheets, it is drawn once: the thicker wins, then solid over
// dashed, then the darker colour. Lines are [width 1–3, '#RRGGBB', dashed].
const brightness = (hex) => {
  const n = parseInt(String(hex).slice(1), 16) || 0;
  return 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
};

/** The line to draw on a shared edge. Always pass the upper / left cell's line first, so both cells agree. */
export function sharedLine(first, second) {
  if (!first || !second) return first || second || null;
  if (first[0] !== second[0]) return first[0] > second[0] ? first : second;
  if (!!first[2] !== !!second[2]) return first[2] ? second : first;
  return brightness(second[1]) < brightness(first[1]) ? second : first;
}

/** Each cell draws its part of the line inside itself: [upper / left cell's px, lower / right cell's px]. */
export const lineShares = (line) => (line ? [Math.floor(line[0] / 2), Math.ceil(line[0] / 2)] : [0, 0]);
