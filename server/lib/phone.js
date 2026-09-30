// Phone numbers agents may dial: Philippine mobiles, normalized to the local
// 09XXXXXXXXX form the GOIP gateways dial, or a short agent extension.
//   09171234567, +639171234567, 639171234567 -> 09171234567
//   9171234567 (what Excel leaves after dropping the leading 0) -> 09171234567
//   spaces, dashes, dots and brackets are ignored
//   1002 (2–6 digits) -> 1002, an agent-to-agent call
// Returns null for anything else.
function normalizePhone(raw) {
  const s = String(raw ?? '').replace(/[\s\-().]/g, '');
  const mobile = /^(?:\+63|63|0)?(9\d{9})$/.exec(s);
  if (mobile) return `0${mobile[1]}`;
  if (/^\d{2,6}$/.test(s)) return s;
  return null;
}

const INVALID_PHONE = 'Enter a mobile number starting with 09 (11 digits) or +639.';

module.exports = { normalizePhone, INVALID_PHONE };
