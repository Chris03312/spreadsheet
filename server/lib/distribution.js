// Agent distribution (Admin → Spreadsheets): fills a sheet's agent name column
// with the picked agents in equal blocks from the top.

// The only headers distribution writes to: "Agent" (the real one), plus
// "Agent Name" / "Agent_Name" (capitals ignored, space or underscore).
const isAgentNameHeader = (text) => ['agent', 'agent name'].includes(String(text ?? '').trim().toLowerCase().replace(/[\s_]+/g, ' '));

/** n rows over k agents in equal blocks: the first (n % k) blocks get one more row. */
function blockSizes(n, k) {
  if (k <= 0) return [];
  return Array.from({ length: k }, (_, i) => Math.floor(n / k) + (i < n % k ? 1 : 0));
}

module.exports = { isAgentNameHeader, blockSizes };
