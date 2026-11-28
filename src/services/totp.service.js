// Double authentification du compte propriétaire (28 nov. 2026) : codes à 6
// chiffres qui changent toutes les 30 secondes (norme TOTP, RFC 6238), lus
// dans une application d'authentification (Google Authenticator, Microsoft
// Authenticator…). Fait avec le module crypto de Node, sans bibliothèque.
//
// La clé secrète est enregistrée CHIFFRÉE en base (AES-256-GCM, clé tirée de
// JWT_SECRET) : une copie de la base seule ne suffit pas à fabriquer des codes.
// Si JWT_SECRET change, la double authentification doit être réactivée
// (`npm.cmd run proprietaire` la remet à zéro avec le mot de passe).
const crypto = require('crypto');
const QRCode = require('qrcode');

const ISSUER = 'Orgaly';
const STEP = 30; // secondes
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

const base32Encode = (buf) => {
  let bits = 0; let value = 0; let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
};

const base32Decode = (str) => {
  const clean = String(str).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0; let value = 0; const out = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
};

const encKey = () => crypto.createHash('sha256').update(`orgaly-totp:${process.env.JWT_SECRET}`).digest();

const encrypt = (text) => {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  const data = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), data.toString('base64')].join(':');
};

const decrypt = (stored) => {
  const [v, iv, tag, data] = String(stored).split(':');
  if (v !== 'v1') throw new Error('format de clé inconnu');
  const d = crypto.createDecipheriv('aes-256-gcm', encKey(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
};

const hotp = (key, counter) => {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', key).update(msg).digest();
  const o = h[h.length - 1] & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1000000).padStart(6, '0');
};

const currentStep = (now = Date.now()) => Math.floor(now / 1000 / STEP);

// Nouvelle clé : { secret (base32, à afficher), stored (chiffrée, pour la base) }
const newSecret = () => {
  const secret = base32Encode(crypto.randomBytes(20));
  return { secret, stored: encrypt(secret) };
};

// Code accepté avec 30 s de marge de chaque côté (horloge du téléphone un peu
// décalée) ; jamais un code déjà utilisé (lastStep). Renvoie le pas accepté
// (à enregistrer comme totp_last_step) ou null.
const verifyCode = (storedSecret, code, lastStep = null) => {
  const clean = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(clean)) return null;
  let key;
  try { key = base32Decode(decrypt(storedSecret)); } catch { return null; }
  const now = currentStep();
  for (const step of [now - 1, now, now + 1]) {
    if (lastStep !== null && lastStep !== undefined && step <= Number(lastStep)) continue;
    const expected = Buffer.from(hotp(key, step));
    if (crypto.timingSafeEqual(expected, Buffer.from(clean))) return step;
  }
  return null;
};

// Adresse otpauth:// et QR code (image SVG) à scanner avec l'application
const setupInfo = async (secret, email) => {
  const label = encodeURIComponent(`${ISSUER} (pilotage):${email}`);
  const url = `otpauth://totp/${label}?secret=${secret}&issuer=${ISSUER}&algorithm=SHA1&digits=6&period=${STEP}`;
  const qrSvg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  // Clé lisible par groupes de 4 (saisie à la main si le QR code ne passe pas)
  return { otpauthUrl: url, qrSvg, secret: secret.match(/.{1,4}/g).join(' ') };
};

// Pour les essais seulement (scripts) : code valable maintenant
const codeNow = (storedSecret) => hotp(base32Decode(decrypt(storedSecret)), currentStep());

module.exports = { newSecret, verifyCode, setupInfo, codeNow, currentStep };
