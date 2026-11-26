// Short-lived in-memory cache of a sheet's cells and styles, so 100+ agents
// opening the same lead list don't each run the same big query.
//
// - Entries live SHEET_CACHE_TTL_MS (default 30 s).
// - Any write to a sheet drops its entries at once (routes/sheets.js), so
//   people never see old data after an edit.
// - A version number per sheet stops a load that started before an edit
//   from putting old data back after it.
// - Concurrent loads of the same sheet share one query.
// One server process, so a Map is enough.
const TTL_MS = Number(process.env.SHEET_CACHE_TTL_MS) || 30000;
const MAX_ENTRIES = 300;

const entries = new Map(); // key -> { at, value }
const inFlight = new Map(); // key -> Promise
const versions = new Map(); // sheetId -> number

const keyOf = (sheetId, kind) => `${sheetId}:${kind}`;
const versionOf = (sheetId) => versions.get(String(sheetId)) || 0;

/** The cached value of `kind` for the sheet, loading it with `load()` when missing or expired. */
async function cached(sheetId, kind, load) {
  const key = keyOf(sheetId, kind);
  const hit = entries.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  if (inFlight.has(key)) return inFlight.get(key);

  const version = versionOf(sheetId);
  const promise = (async () => {
    try {
      const value = await load();
      // Only keep it if no write happened while it was loading.
      if (versionOf(sheetId) === version) {
        if (entries.size >= MAX_ENTRIES) entries.delete(entries.keys().next().value);
        entries.set(key, { at: Date.now(), value });
      }
      return value;
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, promise);
  return promise;
}

/** Drops everything cached for the sheet (call on every write). */
function invalidateSheet(sheetId) {
  const id = String(sheetId);
  versions.set(id, versionOf(id) + 1);
  for (const key of entries.keys()) {
    if (key.startsWith(`${id}:`)) entries.delete(key);
  }
  for (const key of inFlight.keys()) {
    if (key.startsWith(`${id}:`)) inFlight.delete(key);
  }
}

module.exports = { cached, invalidateSheet, TTL_MS };
