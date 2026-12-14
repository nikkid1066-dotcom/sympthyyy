// Privacy-conscious identifiers, using Web Crypto so the same code runs on
// Cloudflare Workers and on Node.js 22+.
//
// A visitor gets a random token in an httpOnly cookie. The server only ever
// stores a keyed hash of it (HMAC with SERVER_SECRET), which lets us allow one
// reaction per visitor and stop repeat abuse without knowing who anyone is.
// IP addresses are never stored: we keep a keyed hash of the IP mixed with the
// current UTC day, so it cannot be reversed and stops matching after a day.

const enc = new TextEncoder();

function b64url(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function hmacKey(secret) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

export function makeHasher(secret) {
  const keyP = hmacKey(secret);
  const h = async (kind, value) => b64url(await crypto.subtle.sign('HMAC', await keyP, enc.encode(`${kind}:${value}`)));
  return {
    visitor: async (token) => (await h('visitor', token)).slice(0, 32),
    net: async (ip, now = Date.now()) => (await h(`net:${new Date(now).toISOString().slice(0, 10)}`, ip || 'unknown')).slice(0, 32),
    sign: async (value) => `${value}.${await h('admin', value)}`,
    verify: async (signed) => {
      if (!signed || typeof signed !== 'string') return null;
      const i = signed.lastIndexOf('.');
      if (i < 0) return null;
      const value = signed.slice(0, i);
      return safeEqual(await h('admin', value), signed.slice(i + 1)) ? value : null;
    },
    // Compare secrets by their HMACs so timing does not reveal the length or prefix.
    equals: async (a, b) => safeEqual(await h('cmp', String(a)), await h('cmp', String(b))),
  };
}

export function randomId(bytes = 9) {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export function safeEqual(a, b) {
  a = String(a);
  b = String(b);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
