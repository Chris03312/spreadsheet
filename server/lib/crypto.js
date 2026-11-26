// Small AES-256-GCM helper for secrets that must be replayed to a third party
// (currently the agent's CallGate phone password). Values are stored as
// "enc:v1:<iv>:<tag>:<ciphertext>". Plain values written by older versions are
// still readable, so existing users keep working without a migration.
const crypto = require('crypto');

const PREFIX = 'enc:v1:';

// scrypt is deliberately slow (~30 ms) and runs on the main thread, so the key
// is derived once and reused (it only changes with the secret, i.e. a restart).
let cachedKey = null;
function key() {
  if (cachedKey) return cachedKey;
  const secret = process.env.CALLGATE_SECRET || process.env.JWT_SECRET;
  if (!secret) throw new Error('CALLGATE_SECRET or JWT_SECRET must be set to encrypt credentials.');
  cachedKey = crypto.scryptSync(secret, 'callgate-credentials-v1', 32);
  return cachedKey;
}

function encryptSecret(plain) {
  if (!plain) return plain;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const ciphertext = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${ciphertext.toString('base64')}`;
}

function decryptSecret(value) {
  if (!value) return value;
  if (!String(value).startsWith(PREFIX)) return value; // legacy plaintext
  try {
    const [ivText, tagText, dataText] = String(value).slice(PREFIX.length).split(':');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(ivText, 'base64'));
    decipher.setAuthTag(Buffer.from(tagText, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(dataText, 'base64')), decipher.final()]).toString('utf8');
  } catch (err) {
    // A changed secret makes old values unreadable; treat it as "no password"
    // rather than crashing every call.
    console.error('Could not decrypt stored credential:', err.message);
    return '';
  }
}

module.exports = { encryptSecret, decryptSecret };
