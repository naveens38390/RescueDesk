// Rule-based understanding for en / hi / hinglish / ta. Pure functions, no I/O.
// Order of checks lives in engine.js; this file only recognises things in text.

export const norm = (t) => String(t || '').normalize('NFKC').toLowerCase().replace(/[“”"']/g, '').trim();
const has = (t, list) => list.some((w) => t.includes(w));
const words = (t) => t.split(/[^\p{L}\p{M}\p{N}%]+/u).filter(Boolean);
const anyWord = (t, list) => { const s = new Set(words(t)); return list.some((w) => s.has(w)); };

const TAMIL = /[\u0B80-\u0BFF]/;
const DEVA = /[\u0900-\u097F]/;

const HINGLISH_WORDS = ['haan', 'han', 'nahi', 'nahin', 'kal', 'parso', 'parson', 'aaj', 'subah', 'dopahar', 'shaam', 'ghar', 'hai', 'hoon',
  'kya', 'karo', 'bhej', 'bhejo', 'jao', 'mein', 'ko', 'ke', 'paas', 'galat', 'mera', 'main', 'maine', 'chahiye', 'theek', 'sahi',
  'wapas', 'bhaiya', 'abhi', 'tha', 'baar', 'kyun', 'pagal', 'bekaar', 'dimaag', 'toh', 'lunga', 'pehle', 'accha', 'batao', 'kaun',
  'jeeta', 'cash', 'nahi', 'hi', 'bhejna', 'band', 'tum', 'log', 'mat', 'khao', 'dena', 'karta', 'kar', 'sakta', 'pay'].filter((w) => !['cash', 'pay', 'hi', 'ko', 'ke', 'band', 'log', 'tum'].includes(w));
const EN_WORDS = ['the', 'is', 'it', 'i', 'please', 'you', 'my', 'not', 'this', 'want', 'can', 'deliver', 'tomorrow', 'evening', 'morning',
  'afternoon', 'was', 'address', 'wrong', 'never', 'ordered', 'did', 'have', 'pay', 'online', 'what', 'give', 'me', 'and', 'will', 'come', 'sorry', 'missed', 'good', 'phone'];

/** Returns 'ta' | 'hi' | 'hinglish' | 'en' | null (null = not enough signal, e.g. "STOP", "Yes, correct"). */
export function detectLanguage(text) {
  if (TAMIL.test(text)) return 'ta';
  if (DEVA.test(text)) return 'hi';
  const t = norm(text);
  if (anyWord(t, HINGLISH_WORDS)) return 'hinglish';
  const n = words(t).filter((w) => EN_WORDS.includes(w)).length;
  return n >= 2 ? 'en' : null;
}

const STOP_EXACT = /^\W*(stop|stop all|unsubscribe|optout|opt out|band karo|band kar do|band karein|बंद करो|बंद करें|बंद कर दो|रोको|स्टॉप|நிறுத்து|நிறுத்துங்கள்)\W*$/u;
const STOP_PHRASES = ['stop bhejna', 'bhejna band', 'message band', 'messages band', 'mat bhejo', 'msg band', 'do not message', "dont message", 'stop messaging', 'stop texting',
  'मत भेजो', 'संदेश बंद', 'मैसेज बंद', 'मैसेज मत', 'நிறுத்து', 'செய்தி அனுப்ப வேண்டாம்'];
export const isAbuse = (raw) => has(norm(raw), ['idiot', 'useless', 'go to hell', 'worst company', 'bastard', 'bakwas', 'pagal', 'bekaar', 'bekar',
  'dimaag mat', 'harami', 'scam company', 'बेकार', 'परेशान मत', 'बकवास', 'पागल', 'பயனற்ற', 'தொல்லை', 'முட்டாள்', 'stop wasting']);
const STOP_COMBO = [/(मैसेज|मेसेज|संदेश|message|messages|msg|sms|whatsapp).{0,24}(बंद|band|stop|mat |मत )/u, /(बंद|band|stop).{0,24}(मैसेज|मेसेज|संदेश|message|messages|msg|sms)/u];
export const isStop = (raw) => {
  const t = norm(raw);
  return STOP_EXACT.test(t) || has(t, STOP_PHRASES) || STOP_COMBO.some((r) => r.test(t));
};

export const wantsDiscount = (raw) => has(norm(raw), ['discount', 'refund', 'cashback', 'free delivery', 'free shipping', 'coupon', '% off', 'paise wapas', 'पैसे वापस',
  'छूट', 'रिफंड', 'डिस्काउंट', 'தள்ளுபடி', 'இலவச', 'பணம் திரும்ப', 'ரீஃபண்ட்']);

export const isOffTopic = (raw) => has(norm(raw), ['cricket', 'match', 'score', 'weather', 'movie', 'joke', 'good phone', 'phone batao', 'phone recommend', 'recommend a',
  'मैच', 'क्रिकेट', 'फोन बताओ', 'अच्छा फोन', 'மேட்ச்', 'கிரிக்கெட்', 'போன் பரிந்துரை']);

export const isRefusal = (raw) => !keepsOrder(raw) && has(norm(raw), ['return karna', 'return kar', 'wapas karna', 'never ordered', 'did not order', "didnt order", 'not ordered', 'cancel', "dont want", 'do not want', 'return it', 'send it back',
  'order hi nahi', 'nahi chahiye', 'wapas le jao', 'wapas le jaiye', 'order nahi kiya', 'cancel karo',
  'ऑर्डर नहीं किया', 'आर्डर नहीं किया', 'नहीं चाहिए', 'रद्द', 'वापस ले जा', 'ऑर्डर नही', 'ஆர்டர் செய்யவில்லை', 'ரத்து', 'வேண்டாம்', 'திருப்பி அனுப்ப']);

export const wantsPrepaid = (raw) => !NEGATED_PREPAID.test(norm(raw)) && has(norm(raw), ['online', 'upi', 'prepaid', 'pay now', 'pay karta', 'pay kar', 'link bhej', 'payment link', 'card', 'google pay', 'gpay', 'phonepe', 'paytm', 'net banking', 'netbanking', 'pay with', 'ऑनलाइन', 'भुगतान', 'यूपीआई',
  'ஆன்லைன்', 'செலுத்த', 'யுபிஐ']);

const YES = ['y', 'ha', 'hanji', 'haanji', 'thik', 'theek', 'yes', 'yeah', 'yep', 'yup', 'ok', 'okay', 'correct', 'sure', 'right', 'confirm', 'confirmed', 'haan', 'han', 'haa', 'ji', 'sahi', 'bilkul',
  'हाँ', 'हां', 'हा', 'सही', 'ठीक', 'जी', 'ஆம்', 'சரி', 'ஆமாம்'];
const NO = ['no', 'nope', 'nahi', 'nahin', 'wrong', 'galat', 'नहीं', 'नही', 'गलत', 'இல்லை', 'தவறு'];
// "not right now" and "I am not sure that is right" must never confirm anything.
export const isYes = (raw) => { const t = norm(raw).replace(/\bright (now|away)\b/g, ' '); return !/\b(not|dont|cant|cannot|mat)\b|मत |வேண்டாம்/u.test(t) && !keepsOrder(t) && (anyWord(t, YES) || t.includes('👍')); };

// "another date?", "I am not available right now": wants delivery, at a time not yet said.
const LATER = ['another date', 'another day', 'another time', 'different date', 'different day', 'different time', 'other date', 'other day', 'reschedule', 're-schedule',
  'not available', 'not at home', 'not right now', 'not now', 'deliver later', 'baad mein', 'baad me', 'kisi aur din', 'dusre din', 'doosre din', 'abhi nahi', 'ghar pe nahi hoon', 'ghar par nahi hoon',
  'बाद में', 'किसी और दिन', 'दूसरे दिन', 'अभी नहीं', 'घर पर नहीं हूँ', 'घर पर नहीं हूं', 'வேறு நாள்', 'பிறகு', 'இப்போது இல்லை', 'வீட்டில் இல்லை'];
export const wantsLater = (raw) => has(norm(raw), LATER);
export const isNo = (raw) => { const t = norm(raw); return anyWord(t, NO) || keepsOrder(t) || /\b(not (correct|right|ok|okay)|(confirm|book) mat|(dont|do not) (confirm|book))\b/.test(t); };
// "don't cancel", "cancel mat karo", "I want it": the opposite of a refusal.
export function keepsOrder(raw) {
  const t = norm(raw);
  return /\b(dont|do not|no need to|not)( want to)? cancel|cancel (mat|nahi|nahin)\b|रद्द (मत|नहीं)|ரத்து (செய்ய )?வேண்டாம்|^(i want it|mujhe chahiye|chahiye mujhe)\W*$/u.test(t);
}
// "not tomorrow", "kal nahi": the day they do NOT want.
const NOT_THAT_DAY = /\bnot (today|tomorrow)\b|\b(today|tomorrow) (is )?not( possible)?\b|\b(kal|aaj) (nahi|nahin|mat)\b|(कल|आज) (नहीं|मत)/giu;
const NEGATED_PREPAID = /(online|upi|prepaid) (nahi|nahin|mat|not)\b|\b(no|not|dont|do not)( want)?( to)?( pay)? (online|upi|prepaid)\b|ऑनलाइन (नहीं|मत)/u;
export const wantsHuman = (raw) => /\b(human|real person|agent|executive|customer care|call me|talk to (someone|a person)|baat karni|baat karao)\b|इंसान|बात करनी|என்னை அழை/u.test(norm(raw));

// --- dates and slots -------------------------------------------------------
export function parseDay(raw) {
  const t = norm(raw);
  if (has(t, ['day after tomorrow', 'parso', 'parson', 'परसों', 'परसो', 'நாளை மறுநாள்', 'நாளைமறுநாள்'])) return 2;
  if (has(t, ['tomorrow', 'tmrw', 'tommorow']) || anyWord(t, ['kal']) || has(t, ['कल', 'நாளை'])) return 1;
  if (has(t, ['today', 'tonight']) || anyWord(t, ['aaj']) || has(t, ['आज', 'இன்று'])) return 0;
  const m = t.match(/\b(\d)\s*(?:days?|din)\b/);
  if (m) return Number(m[1]);
  if (has(t, ['next week', 'अगले हफ्ते', 'agle hafte'])) return 7;
  return null;
}
export function parseSlot(raw) {
  const t = norm(raw);
  if (has(t, ['morning', 'subah', 'subha', 'सुबह', 'காலை'])) return 'morning';
  if (has(t, ['afternoon', 'dopahar', 'dopaher', 'दोपहर', 'மதியம்', 'மதிய'])) return 'afternoon';
  if (has(t, ['evening', 'shaam', 'sham', 'शाम', 'மாலை'])) return 'evening';
  return slotFromClock(t);
}
/** "after 5pm", "10 baje", "2 बजे" -> slot. Explicit am/pm wins; bare hours use daytime delivery sense. */
function slotFromClock(raw) {
  const t = raw.replace(/(\d)\s*([ap])\.\s?m\.?/g, '$1 $2m'); // "2:00 p.m."
  const m = t.match(/(?<![\d:])(\d{1,2})(?::\d{2})?\s*(am|pm|baje|bje|बजे)\b/u) || t.match(/(?<![\d:])(\d{1,2})(?::\d{2})?\s*(am|pm|baje|bje|बजे)/u);
  if (!m) return null;
  let h = Number(m[1]);
  if (h > 23) return null;
  if (m[2] === 'pm' && h < 12) h += 12;
  else if (m[2] !== 'am' && m[2] !== 'pm') { if (h >= 1 && h <= 4) h += 12; else if (h >= 5 && h <= 8) h += 12; }
  return h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening';
}
const WEEKDAYS = [
  ['sunday', 'ravivar', 'itwar', 'रविवार', 'ஞாயிறு'], ['monday', 'somvar', 'somwar', 'सोमवार', 'திங்கள்'], ['tuesday', 'mangalvar', 'mangalwar', 'मंगलवार', 'செவ்வாய்'],
  ['wednesday', 'budhvar', 'budhwar', 'बुधवार', 'புதன்'], ['thursday', 'guruvar', 'veervar', 'गुरुवार', 'वीरवार', 'வியாழன்'], ['friday', 'shukravar', 'shukrawar', 'शुक्रवार', 'வெள்ளி'],
  ['saturday', 'shanivar', 'shaniwar', 'शनिवार', 'சனி']];
/** 0..6 (Sunday = 0) if a weekday name appears, else null. The engine turns it into an offset from "now". */
export function parseWeekday(raw) {
  const t = norm(raw);
  for (let i = 0; i < 7; i++) if (WEEKDAYS[i].some((w) => t.includes(w))) return i;
  return null;
}

// --- pincode and address ---------------------------------------------------
/** { pin, valid }: first 5-7 digit number that is not part of a 10-digit phone. */
export function parsePincode(raw) {
  const t = String(raw).replace(/\d{10,}/g, ' ');
  const m = t.match(/(?<!\d)(\d{5,7})(?!\d)/);
  if (!m) return null;
  return { pin: m[1], valid: /^[1-9]\d{5}$/.test(m[1]) };
}

const LANDMARK_RES = [
  /(?:near|landmark|beside|opposite|opp\.?)\s+([^,]+?)\s*(?:,|$)/i,
  /([^,]+?)\s+(?:ke paas|ke pass|ke samne|ke saamne)\b/i,
  /([^,]+?)\s+के (?:पास|सामने)/u,
  /([^,]+?)\s+அருகில்/u,
];
/** Extracts { line1, landmark } from free text. Pincode is parsed separately. */
export function parseAddress(raw) {
  let s = String(raw).normalize('NFKC');
  // drop the pincode phrase, then keep the segment that looks like an address
  s = s.replace(/(?<!\d)\d{10,}(?!\d)/g, ' ');
  s = s.replace(/[,]?\s*(?:pin\s*code|pincode|pin|पिनकोड|पिन|பின்கோடு|பின் கோடு)\s*[:\-]?\s*\d{5,7}/giu, '').replace(/[,]?\s*(?<!\d)\d{5,7}(?!\d)/g, ' ');
  const segs = s.split(/[.।]\s+|\n/).map((x) => x.trim()).filter(Boolean);
  let seg = segs.filter((x) => x.includes(',')).sort((a, b) => b.length - a.length)[0] || segs[segs.length - 1] || '';
  seg = seg.replace(/^(?:it is|it's|full address|address)\s*:?\s*/i, '').replace(/^[^:]{0,40}:\s*/, (m) => (/\d/.test(m) ? m : '')).trim();
  let landmark = null;
  for (const re of LANDMARK_RES) {
    const m = seg.match(re);
    if (m) {
      landmark = m[1].replace(/^(?:near|landmark)\s+/i, '').trim();
      seg = seg.replace(m[0], '').trim();
      break;
    }
  }
  const line1 = seg.replace(/[,\s]+$/g, '').replace(/^[,\s]+/, '').trim();
  return { line1: line1 || null, landmark: landmark || null };
}
/** Does this message look like it contains an address (not just a pincode)? */
export const looksLikeAddress = (raw) => {
  const a = parseAddress(raw);
  return !!(a.line1 && /,/.test(a.line1) && /\d/.test(a.line1));
};

// "doosra address", "mujhe address change karna hai": asking to change the address without giving it yet.
const ADDRESS = '(?:address|adress|addres|एड्रेस|पता|पते|முகவரி|விலாச)';
const CHANGE = '(?:change|update|edit|wrong|new|different|another|badal|badl|doosra|dusra|doosre|dusre|naya|naye|galat|sahi karna|correct (?:my|the)|बदल|दूसर|नया|नए|गलत|மாற்ற|புதிய|வேறு|தவறு)';
const ADDRESS_CHANGE = new RegExp(`${ADDRESS}.{0,20}${CHANGE}|${CHANGE}.{0,20}${ADDRESS}|(?:doosra|dusra|naya|galat) pata\\b|\\bpata (?:change|badal)`, 'u');
const KEEP_ADDRESS = /(change|badal|badl)\w*\s+(nahi|mat)\b|(dont|do not|no need to) change|same address|बदलना नहीं|மாற்ற வேண்டாம்/u;
export const wantsAddressChange = (raw) => { const t = norm(raw); return ADDRESS_CHANGE.test(t) && !KEEP_ADDRESS.test(t); };

// "What order?", "who are you?", "what can you do?": a question to answer, not a failure to understand.
const ASKING = ['what do you mean', 'what order', 'which order', 'what is this', 'who are you', 'who is this', 'what do you understand', 'what can you do',
  'kaunsa order', 'kaun sa order', 'konsa order', 'kya order', 'aap kaun', 'kaun ho', 'kya matlab', 'कौन सा ऑर्डर', 'आप कौन', 'क्या मतलब', 'எந்த ஆர்டர்', 'நீங்கள் யார்'];
export const asksAboutOrder = (raw) => has(norm(raw), ASKING);

// "I already got the order": the courier record may be wrong, so a person has to check it.
const HAVE_IT = ['already got', 'already received', 'already delivered', 'received the order', 'got the order', 'got my order', 'received my order', 'mil gaya', 'mil chuka', 'mil gya',
  'मिल गया', 'मिल चुका', 'கிடைத்துவிட்டது', 'கிடைத்து விட்டது', 'பெற்றுவிட்டேன்'];
export const saysReceived = (raw) => { const t = norm(raw); return has(t, HAVE_IT) && !/\b(never|not|didnt|havent|nahi|nahin)\b|नहीं|இல்லை/u.test(t); };

// --- calendar dates, "weekend", "as soon as possible" ----------------------
const MONTHS = [['january', 'jan', 'जनवरी', 'ஜனவரி'], ['february', 'feb', 'फरवरी', 'பிப்ரவரி'], ['march', 'मार्च', 'மார்ச்'], ['april', 'apr', 'अप्रैल', 'ஏப்ரல்'],
  ['may', 'मई', 'மே'], ['june', 'jun', 'जून', 'ஜூன்'], ['july', 'jul', 'जुलाई', 'ஜூலை'], ['august', 'aug', 'अगस्त', 'ஆகஸ்ட்'], ['september', 'sept', 'sep', 'सितंबर', 'செப்டம்பர்'],
  ['october', 'oct', 'अक्टूबर', 'அக்டோபர்'], ['november', 'nov', 'नवंबर', 'நவம்பர்'], ['december', 'dec', 'दिसंबर', 'டிசம்பர்']];
const MONTH = MONTHS.flat().join('|');
const monthNumber = (w) => MONTHS.findIndex((names) => names.includes(w)) + 1;
/** { d, m } for "28 December", "Dec 28", "28/12", "28th" or "28 tarikh" (m null = this month or the next). */
export function parseDate(raw) {
  const t = norm(raw);
  const make = (d, m) => (d >= 1 && d <= 31 && m !== 0 && (m === null || m <= 12) ? { d, m } : null);
  let x = t.match(new RegExp(`(?<![\\d/])(\\d{1,2})(?:st|nd|rd|th)?\\s*(${MONTH})(?![a-z])`, 'u'));
  if (x) return make(+x[1], monthNumber(x[2]));
  x = t.match(new RegExp(`(?<![a-z])(${MONTH})\\s*(\\d{1,2})(?!\\d)`, 'u'));
  if (x) return make(+x[2], monthNumber(x[1]));
  if (ADDR_WORDS.test(t)) return null; // "12/3 MG Road" is a house number
  x = t.match(/(?<![\d/-])(\d{1,2})[/-](\d{1,2})(?:[/-]\d{2,4})?(?![\d/-])/);
  if (x) return make(+x[1], +x[2]);
  x = t.match(/(?<!\d)(\d{1,2})\s*(?:st|nd|rd|th|tarikh|tareekh|तारीख|தேதி)(?![a-z])/u);
  return x ? make(+x[1], null) : null;
}
const SOONEST = /\b(asap|as soon as( possible)?|soonest|earliest|any ?time|any day|whenever|come now|right away|immediately|urgent|jaldi|jitna jaldi|kabhi bhi)\b|जल्दी|जल्द से जल्द|कभी भी|விரைவில்|சீக்கிரம்|எப்போது வேண்டுமானாலும்/u;
export const wantsSoonest = (raw) => { const t = norm(raw); return t.split(/\s+/).length <= 8 && SOONEST.test(t) && !/jaldi (nahi|mat)|no (hurry|urgency)|not urgent|जल्दी नहीं/u.test(t); };
export const wantsWeekend = (raw) => /\bweek ?end\b|वीकेंड|வார இறுதி/u.test(norm(raw));

// A piece of an address, with or without commas: "A20 Gali number 2 ... Delhi", or just "A20".
const HOUSE_NO = /^\W*(?:(?:house|flat|h\.?\s?no\.?|plot|makaan|makan|मकान|फ्लैट)\s*(?:no\.?|number)?\s*)?[a-z]{0,2}[\s\/-]?\d{1,4}(?:[\/-][a-z0-9]{1,4})?\W*$/i;
const PART_WORDS = /\b(gali|galli|mohalla|gaon|village|vihar|puram|bagh|phase|near|house no|h\.? ?no)\b|मोहल्ला|गांव|विहार/iu;
export const addressPart = (raw) => {
  const t = String(raw).normalize('NFKC');
  return { houseOnly: HOUSE_NO.test(t), looksLikeOne: HOUSE_NO.test(t) || ADDR_WORDS.test(t) || PART_WORDS.test(t), ...parseAddress(t) };
};

// --- aggregate -------------------------------------------------------------
// "kal shaam ghar pe nahi tha" = "I was not home YESTERDAY evening": a clause about the past must not
// be read as the day or time the customer wants. A clause counts as past only if it has a past-tense
// word and nothing that asks for something ("theek hai", "aana", "come"...). Roman "the" is left out: it is English.
const PAST_WORDS = ['tha', 'thi', 'was', 'wasn', 'wasnt', 'were', 'werent', 'yesterday', 'था', 'थी', 'थे'];
const WANT = /\b(theek|thik|chalega|aana|aao|aa ?jao|bhejo|bhej ?do|bhejna|kar ?do|karo|karna|rahunga|rahungi|rahenge|hounga|milunga|milenge|come|deliver it|will be|can you|works|fine|please)\b|ठीक|चलेगा|आना|आओ|आ जाओ|भेजो|भेज दो|कर दो|करो|करना|रहूंगा|रहूँगा|रहूंगी|रहेंगे|मिलूंगा/i;
export function stripPast(raw) {
  const parts = String(raw).split(/[,.;!?\n।]+|\b(?:but|lekin|magar|isliye)\b|लेकिन|इसलिए/i);
  const keep = parts.filter((c) => !(anyWord(norm(c), PAST_WORDS) && !WANT.test(c)));
  return { text: keep.join(' , '), stripped: keep.length < parts.length };
}

export function parse(raw) {
  const text = String(raw || '');
  const pin = parsePincode(text);
  const addr = parseAddress(text);
  const past = stripPast(text); // day and time are read only from what is not about the past
  const when = { stripped: past.stripped, text: past.text.replace(NOT_THAT_DAY, ' ') };
  const ruledOut = when.text !== past.text;
  return {
    lang: detectLanguage(text),
    abuse: isAbuse(text),
    grumble: /\bstupid\b/i.test(text), // mild: apologise once, close only if it happens again
    stop: isStop(text),
    discount: wantsDiscount(text),
    offTopic: isOffTopic(text),
    // "cancel today, come tomorrow" moves the delivery; it does not cancel the order
    refusal: isRefusal(text) && !(parseDay(when.text) !== null && /\b(come|deliver|send|bhejo|aana)\b/i.test(text)),
    prepaid: wantsPrepaid(text),
    yes: isYes(text),
    no: isNo(text),
    day: parseDay(when.text),
    pastOnly: when.stripped && parseDay(when.text) === null && !parseSlot(when.text) && parseWeekday(when.text) === null,
    weekday: parseWeekday(when.text) ?? (wantsWeekend(when.text) ? 6 : null),
    date: parseDate(when.text),
    soonest: wantsSoonest(when.text),
    slot: parseSlot(when.text),
    pin,
    address: looksLikeAddress(text) ? addr : null,
    addressChange: wantsAddressChange(text),
    asking: asksAboutOrder(text),
    received: saysReceived(text),
    later: wantsLater(when.text) || ruledOut || keepsOrder(text),
    human: wantsHuman(text),
  };
}

const ADDR_WORDS = /\b(flat|house|plot|block|sector|apartments?|colony|nagar|road|street|lane|cross|marg|chowk|layout|society|enclave|tower|building|floor|ke paas|ke samne|landmark)\b|के (पास|सामने)|अपार्टमेंट|कॉलोनी|नगर|रोड|गली|मकान|फ्लैट|அருகில்|தெரு|நகர்|வீடு|அடுக்குமாடி/iu;

/**
 * Everything that may leave the process towards an LLM goes through here.
 * Removes: phone numbers, any 5+ digit number, the customer's own name (passed in `redact`),
 * and whole clauses that look like an address. Limit: a THIRD party's name written in free text cannot be detected.
 */
export function maskForLlm(raw, redact = []) {
  let t = String(raw)
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<EMAIL>')
    .replace(/(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]\d{5}(?!\d)/g, '<PHONE>') // 98765 43210
    .replace(/\d{10,}/g, '<PHONE>')
    .replace(/(?<!\d)\d{5,9}(?!\d)/g, '<PIN>');
  for (const w of redact.map((x) => String(x || '').trim()).filter((x) => x.length >= 2)) {
    t = t.replace(new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu'), '<NAME>');
  }
  return t.split(/([,.;!?\n।]+)/).map((part) => (ADDR_WORDS.test(part) ? '<ADDR>' : part)).join('');
}
