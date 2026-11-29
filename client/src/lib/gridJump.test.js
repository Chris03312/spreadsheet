import { jumpEdge } from './gridJump';

// x = filled, . = empty
const line = (s) => (i) => s[i] === 'x';

test('Ctrl+Arrow stops at the edge of the content', () => {
  expect(jumpEdge(line('xxxx..xx'), 0, 1, 7)).toBe(3); // end of the block
  expect(jumpEdge(line('xxxx..xx'), 3, 1, 7)).toBe(6); // next block
  expect(jumpEdge(line('xxxx..xx'), 6, 1, 7)).toBe(7);
  expect(jumpEdge(line('xxxx..xx'), 7, 1, 7)).toBe(7); // already at the end
  expect(jumpEdge(line('x...'), 0, 1, 3)).toBe(3); // nothing ahead: end of content
  expect(jumpEdge(line('xxxx..xx'), 7, -1, 7)).toBe(6);
  expect(jumpEdge(line('xxxx..xx'), 6, -1, 7)).toBe(3);
  expect(jumpEdge(line('..x'), 2, -1, 2)).toBe(0); // up with nothing above: the top
});
