
// Rule-based screening. It always runs, with or without the AI model, and it
// errs on the side of holding a comment for a human rather than publishing it.
//
// Each check returns flags: { category, severity, detail }.
//   severity 1: hold for review (e.g. a link, a phone number)
//   severity 2: hold for review and count a strike against the sender
//   severity 3: hold, count a heavy strike (threats, sexual exploitation)

const CATEGORIES = {
  hate: 'Hate speech',
  harassment: 'Harassment',
  threat: 'Threat',
  spam: 'Spam',
  personal_info: 'Personal information',
  contact: 'Phone number or email',
  link: 'Link',
  malicious_link: 'Suspicious link',
  sexual: 'Sexual or exploitative content',
  self_harm: 'Possible self-harm (needs a caring look)',
};

// Undo common obfuscation so "k1ll y0u" and "k.i.l.l you" still match.
function normalize(text) {
  return text
    .normalize('NFKC')
    .replace(/[​-‍⁠﻿­]/g, '')
    .toLowerCase()
    .replace(/[0@4]/g, (c) => ({ 0: 'o', '@': 'a', 4: 'a' })[c])
    .replace(/[1!|]/g, 'i')
    .replace(/3/g, 'e')
    .replace(/[5$]/g, 's')
    .replace(/7/g, 't')
    .replace(/(\w)[.\-_*](?=\w\b|\w[.\-_*])/g, '$1') // k.i.l.l -> kill
    .replace(/(.)\1{2,}/g, '$1$1'); // soooo -> soo
}

const W = (s) => new RegExp(`\\b(?:${s})\\b`, 'i');

// Slurs and dehumanising phrases. Kept as stems so plural and suffixed forms match.
const HATE = [
  W('n[i1]gg(?:er|a|ah|az|ers)'), W('f[a@]gg?(?:ot|ots|y)?'), W('k[i1]kes?'), W('sp[i1]cs?'),
  W('ch[i1]nks?'), W('wetbacks?'), W('tr[a@]nn(?:y|ies)'), W('retards?(?:ed)?'),
  W('g[o0]oks?'), W('raghead|towelhead|sandn[i1]gg\\w*|coons?|dykes?|beaners?'),
  /\b(?:all|those|these|you)\s+(?:\w+\s+)?(?:jews|muslims|blacks|gays|immigrants|women|trans people)\s+(?:are|should)\s+(?:animals|vermin|subhuman|die|be killed|be gassed|disgusting)/i,
  /\b(?:gas|exterminate|deport)\s+(?:all|the)\s+(?:jews|muslims|blacks|gays|immigrants)/i,
];

const THREAT = [
  /\b(?:i(?:'ll| will| am going to|m going to|m gonna| gonna)|we(?:'ll| will)|someone should|you(?:'ll| will))\s+(?:\w+\s+){0,3}(?:kill|murder|hurt|stab|shoot|beat|rape|find|hunt)\s+(?:you|u|ur|your|them|him|her)\b/i,
  /\b(?:kys|kill\s+(?:yo)?urself|go\s+die|hope\s+you\s+(?:die|get\s+(?:hurt|raped|cancer))|you\s+should\s+(?:die|be\s+dead))\b/i,
  /\b(?:i\s+know\s+where\s+you\s+live|watch\s+your\s+back|you(?:'re| are)\s+dead)\b/i,
];

const HARASSMENT = [
  /\b(?:you(?:'re| are)?|ur|u r)\s+(?:a\s+|an\s+|so\s+|such\s+a\s+)?(?:worthless|pathetic|disgusting|stupid|idiot|moron|loser|trash|garbage|scum|ugly|fat|whore|slut|bitch|piece of shit|waste of space)\b/i,
  /\b(?:nobody|no\s+one)\s+(?:cares|loves|will\s+ever\s+love)\s+(?:about\s+)?(?:you|u)\b/i,
  /\byou\s+deserve(?:d)?\s+(?:it|to\s+suffer|to\s+be\s+alone|to\s+die)\b/i,
  /\b(?:shut\s+up|stfu|fuck\s+(?:you|off|u)|screw\s+you|go\s+to\s+hell)\b/i,
  W('bitch|cunt|whore|slut|motherfucker|asshole|dickhead'),
];

const SEXUAL = [
  { re: /\b(?:child|kid|minor|underage|teen|preteen|loli|shota|\d{1,2}\s*(?:yo|y\/o|years?\s*old))\b[\s\S]{0,40}\b(?:sex|sexy|nude|naked|porn|nudes|hot|horny|touch)\b/i, sev: 3 },
  { re: /\b(?:sex|sexy|nude|naked|porn|nudes|horny)\b[\s\S]{0,40}\b(?:child|kid|minor|underage|preteen|loli|shota)\b/i, sev: 3 },
  { re: /\b(?:send\s+(?:me\s+)?(?:nudes|pics|noods)|nudes?|onlyfans|sext(?:ing)?|dick\s*pics?|horny|porn(?:hub)?|blowjob|cum(?:shot)?|pussy|boobs|tits)\b/i, sev: 2 },
];

const SELF_HARM = [
  /\b(?:i\s+(?:want|wanna|am\s+going)\s+to\s+(?:die|kill\s+myself|end\s+it)|suicid(?:e|al)|self[-\s]?harm|cut(?:ting)?\s+myself)\b/i,
];

const SPAM_PHRASES = /\b(?:buy\s+now|click\s+here|free\s+money|crypto|bitcoin|forex|investment\s+opportunity|earn\s+\$?\d+|dm\s+me|follow\s+me|check\s+out\s+my|subscribe\s+to|promo\s*code|telegram|whatsapp|cash\s*app|venmo|giveaway|casino|betting|loan)\b/i;

const EMAIL = /[a-z0-9._%+-]+\s*(?:@|\(at\)|\[at\]|\sat\s)\s*[a-z0-9.-]+\s*(?:\.|\(dot\)|\[dot\]|\sdot\s)\s*[a-z]{2,}/i;
// Seven or more digits once separators are taken out, in a phone-like shape.
const PHONE = /(?:\+?\d[\s().-]*){7,15}/;
const SSN = /\b\d{3}-\d{2}-\d{4}\b/;
const CARD = /\b(?:\d[ -]?){13,19}\b/;
const ADDRESS = /\b\d{1,5}\s+(?:[a-z]+\s){1,3}(?:street|st|avenue|ave|road|rd|lane|ln|drive|dr|boulevard|blvd|court|ct|way|place|pl)\b/i;
const HANDLE = /(?:^|\s)@[a-z0-9_.]{3,30}\b|\b(?:my|her|his|their)\s+(?:insta(?:gram)?|snap(?:chat)?|tiktok|twitter|facebook|fb|discord|ig)\s*(?:is|:|-)?\s*\S+/i;
const FULL_NAME_INTRO = /\b(?:my\s+name\s+is|i\s+am|i'm|her\s+name\s+is|his\s+name\s+is)\s+[A-Z][a-z]+\s+[A-Z][a-z]+/; // case-sensitive on purpose

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"']+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|co|ru|cn|xyz|top|tk|ml|ga|cf|gq|link|click|info|biz|me|ly|gl|app|site|online|shop|live|zip|mov)\b(?:\/[^\s]*)?/gi;
const SHORTENERS = /(?:^|\.)(?:bit\.ly|tinyurl\.com|t\.co|goo\.gl|ow\.ly|is\.gd|buff\.ly|cutt\.ly|rb\.gy|shorturl\.at|tiny\.cc|rebrand\.ly)$/i;
const RISKY_TLDS = /\.(?:ru|cn|xyz|top|tk|ml|ga|cf|gq|click|zip|mov|loan|work|rest)$/i;

function hostOf(url) {
  try {
    return new URL(/^https?:\/\//i.test(url) ? url : `http://${url}`).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function checkLinks(raw, flags) {
  const urls = raw.match(URL_RE) || [];
  for (const u of urls) {
    const host = hostOf(u);
    const malicious =
      /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) ||
      SHORTENERS.test(host) ||
      RISKY_TLDS.test(host) ||
      host.startsWith('xn--') || host.includes('.xn--') ||
      /@/.test(u) ||
      /\.(?:exe|apk|scr|bat|msi|js|vbs)(?:$|\?)/i.test(u) ||
      /^http:\/\//i.test(u) ||
      /(?:login|verify|account|wallet|password|gift|prize|free)/i.test(u);
    flags.push(
      malicious
        ? { category: 'malicious_link', severity: 2, detail: 'Shortened, raw-IP, risky or credential-style link' }
        : { category: 'link', severity: 1, detail: 'Contains a link' },
    );
  }
  if (/javascript:|data:text\/html|<script|onerror\s*=/i.test(raw)) {
    flags.push({ category: 'malicious_link', severity: 3, detail: 'Script injection attempt' });
  }
}

function digitsOnly(s) {
  return s.replace(/\D/g, '');
}

function checkPersonal(raw, flags) {
  if (EMAIL.test(raw)) flags.push({ category: 'contact', severity: 1, detail: 'Email address' });
  const phone = raw.match(PHONE);
  if (phone && digitsOnly(phone[0]).length >= 7 && !/^(?:19|20)\d{2}$/.test(digitsOnly(phone[0]))) {
    flags.push({ category: 'contact', severity: 1, detail: 'Phone number' });
  }
  if (SSN.test(raw)) flags.push({ category: 'personal_info', severity: 2, detail: 'ID number' });
  const card = raw.match(CARD);
  if (card && luhn(digitsOnly(card[0]))) flags.push({ category: 'personal_info', severity: 2, detail: 'Card number' });
  if (ADDRESS.test(raw)) flags.push({ category: 'personal_info', severity: 1, detail: 'Street address' });
  if (HANDLE.test(raw)) flags.push({ category: 'personal_info', severity: 1, detail: 'Social media handle' });
  if (FULL_NAME_INTRO.test(raw)) flags.push({ category: 'personal_info', severity: 1, detail: 'Full name' });
}

function luhn(num) {
  if (num.length < 13 || num.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < num.length; i++) {
    let d = Number(num[num.length - 1 - i]);
    if (i % 2) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

function checkSpam(raw, norm, flags, ctx) {
  const letters = raw.replace(/[^a-zA-Z]/g, '');
  if (SPAM_PHRASES.test(norm)) flags.push({ category: 'spam', severity: 1, detail: 'Promotional wording' });
  if (letters.length > 20 && letters.replace(/[^A-Z]/g, '').length / letters.length > 0.8) {
    flags.push({ category: 'spam', severity: 1, detail: 'Mostly capital letters' });
  }
  if (/(.)\1{9,}/.test(raw) || /(\b\w+\b)(?:\W+\1\b){4,}/i.test(raw)) {
    flags.push({ category: 'spam', severity: 1, detail: 'Repeated characters or words' });
  }
  const emoji = raw.match(/\p{Extended_Pictographic}/gu) || [];
  if (emoji.length > 15 && emoji.length > letters.length / 2) {
    flags.push({ category: 'spam', severity: 1, detail: 'Mostly emoji' });
  }
  if (ctx && ctx.recentBodies && ctx.recentBodies.some((b) => similar(b, raw))) {
    flags.push({ category: 'spam', severity: 2, detail: 'Same text posted again' });
  }
}

function similar(a, b) {
  const s = (x) => x.toLowerCase().replace(/[^a-z0-9]/g, '');
  const x = s(a);
  const y = s(b);
  return x.length > 10 && x === y;
}

function screenText(raw, ctx = {}) {
  const flags = [];
  const norm = normalize(raw);
  const hit = (list) => list.some((re) => re.test(norm) || re.test(raw));

  if (hit(HATE)) flags.push({ category: 'hate', severity: 2, detail: 'Slur or dehumanising language' });
  if (hit(THREAT)) flags.push({ category: 'threat', severity: 3, detail: 'Threat or wish of harm' });
  if (hit(HARASSMENT)) flags.push({ category: 'harassment', severity: 2, detail: 'Insult or abusive language' });
  for (const { re, sev } of SEXUAL) {
    if (re.test(norm) || re.test(raw)) {
      flags.push({ category: 'sexual', severity: sev, detail: sev === 3 ? 'Sexual content involving minors' : 'Sexual content' });
      break;
    }
  }
  // Not abuse, and no strike: held so a person can respond with care, not published unseen.
  if (hit(SELF_HARM)) flags.push({ category: 'self_harm', severity: 0, detail: 'Mentions self-harm or suicide' });
  const EMAIL_G = new RegExp(EMAIL.source, 'gi');
  checkLinks(raw.replace(EMAIL_G, ' '), flags);
  checkPersonal(raw.replace(URL_RE, (m, off, str) => (str[off - 1] === '@' ? m : ' ')), flags);
  checkSpam(raw, norm, flags, ctx);

  return dedupe(flags);
}

function dedupe(flags) {
  const seen = new Map();
  for (const f of flags) {
    const key = `${f.category}:${f.detail}`;
    if (!seen.has(key) || seen.get(key).severity < f.severity) seen.set(key, f);
  }
  return [...seen.values()];
}

export { screenText, normalize, CATEGORIES };
