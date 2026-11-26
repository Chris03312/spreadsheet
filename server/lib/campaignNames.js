// Campaign names written in an import file ("MPL, MEC" or "MPL; MEC") matched
// to existing campaigns, ignoring capitals and extra spaces.
const norm = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/** "MPL, mec ;  MPL" -> ['MPL', 'mec'] (as typed, duplicates removed). */
function splitCampaignNames(text) {
  const seen = new Set();
  return String(text ?? '')
    .split(/[,;\n]/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s && !seen.has(norm(s)) && seen.add(norm(s)));
}

/**
 * Matches typed names to campaigns ([{ id, name }]).
 * Returns { ids: number[], unknown: string[] }.
 */
function matchCampaigns(text, campaigns) {
  const byName = new Map(campaigns.map((c) => [norm(c.name), c.id]));
  const ids = [];
  const unknown = [];
  splitCampaignNames(text).forEach((name) => {
    const id = byName.get(norm(name));
    if (id === undefined) unknown.push(name);
    else ids.push(id);
  });
  return { ids, unknown };
}

module.exports = { splitCampaignNames, matchCampaigns };
