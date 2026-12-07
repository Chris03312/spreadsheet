// Per-address request limit for the API: a fixed one-minute window, in memory.
// shortcut: one server process only; move to a shared store (Redis/Postgres) if the API ever runs as several processes.
function rateLimit({ perMinute, skip = () => false }) {
  const hits = new Map(); // ip -> { start, count }
  setInterval(() => {
    const now = Date.now();
    for (const [ip, h] of hits) if (now - h.start >= 60000) hits.delete(ip);
  }, 60000).unref();

  return (req, res, next) => {
    if (skip(req)) return next();
    const ip = req.ip || req.socket.remoteAddress || '';
    const now = Date.now();
    let h = hits.get(ip);
    if (!h || now - h.start >= 60000) { h = { start: now, count: 0 }; hits.set(ip, h); }
    h.count += 1;
    if (h.count > perMinute) {
      const wait = Math.ceil((h.start + 60000 - now) / 1000);
      res.setHeader('Retry-After', String(wait));
      return res.status(429).json({ error: `Too many requests from this computer. Try again in ${wait} seconds.` });
    }
    next();
  };
}

module.exports = { rateLimit };
