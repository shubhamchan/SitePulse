/**
 * Rule-based extraction from site engineers' answers (English + common Hinglish).
 * Pure functions — no DB access — so they are easy to unit test.
 */

const NUM_WORDS = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100,
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, che: 6, saat: 7, aath: 8, nau: 9, das: 10,
  gyarah: 11, barah: 12, terah: 13, chaudah: 14, pandrah: 15, solah: 16, satrah: 17, atharah: 18, unnees: 19, bees: 20,
  pachees: 25, tees: 30, chalis: 40, pachas: 50, sau: 100,
};
// Quantity words that are not "a"/"an"/"do" (too ambiguous inside sentences)
const QTY_WORDS = Object.keys(NUM_WORDS).filter((w) => !['a', 'an', 'do'].includes(w));
const NUM_RE = `(\\d+|${Object.keys(NUM_WORDS).join('|')})`;
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const MONTH_RE = '(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?';
const DAY_MS = 864e5;

const MATERIALS = [
  ['plywood', /\b(plywood|ply)\b/],
  ['props', /\b(props?|ballies|balli)\b/],
  ['shuttering plates', /\b(shuttering plates?|plates)\b/],
  ['steel', /\b(steel|rebar|sariya|saria|tmt|reinforcement bars?)\b/],
  ['binding wire', /\bbinding wire\b/],
  ['cover blocks', /\bcover blocks?\b/],
  ['cement', /\bcement\b/],
  ['sand', /\b(sand|reti|ret)\b/],
  ['aggregate', /\b(aggregate|gitti|kapchi|grit)\b/],
  ['RMC', /\b(rmc|ready ?mix|concrete supply)\b/],
  ['bricks', /\b(bricks?|eent|int)\b/],
  ['blocks', /\b(aac blocks?|blocks)\b/],
  ['pipes', /\b(pipes?)\b/],
  ['conduits', /\b(conduits?)\b/],
  ['tiles', /\b(tiles?)\b/],
  ['waterproofing material', /\bwaterproofing (chemical|material|compound)\b/],
];

const REASONS = [
  ['material', /\b(material|maal|stock|supply|shortage of|not available|nahi aaya|delivery)\b/],
  ['manpower', /\b(labour|labor|labours|workers?|manpower|mistri|mistry|karigar|helpers?|majdoor|mazdoor|gang|carpenters?|fitters?|masons?|bar ?benders?|steel fixers?|welders?|riggers?|operators?|khalasi|painters?|plumbers?|electricians?|supervisors?|crew|staff)\b/],
  ['machinery', /\b(machine|machinery|crane|mixer|pump|vibrator|jcb|hoist|breakdown|break down|equipment|generator|dg set|excavator|rig|rigs|maintenance|repair|kharab|out of order)\b/],
  ['drawing', /\b(drawing|drawings|design|revision|gfc)\b/],
  ['approval', /\b(approval|approve|client|consultant|pmc|inspection pending|permission)\b/],
  ['weather', /\b(rain|raining|baarish|barish|weather|storm)\b/],
  ['payment', /\b(payment|bill|billing|funds)\b/],
  ['safety', /\b(safety|helmet|harness|ppe|injury|injured|accident|near miss|near-miss|unsafe|fell|fall from)\b/],
  ['quality', /\b(quality|crack|cracks|honeycomb|honeycombing|rework|leak|leakage|defect|defects|rejected|failed inspection)\b/],
];

// Devanagari digits and common Hindi words -> romanised forms the rules below understand
const DEVANAGARI_DIGITS = '०१२३४५६७८९';
const HINDI_WORDS = [
  ['अब तक', 'ab tak'], ['हो गया', 'ho gaya'], ['हो गई', 'ho gaya'], ['सब ठीक', 'sab theek'], ['चालू है', 'chalu hai'],
  ['हाँ', 'haan'], ['हां', 'haan'], ['जी', 'ji'], ['नहीं', 'nahi'], ['नही', 'nahi'], ['आज', 'aaj'], ['कल', 'kal'], ['परसों', 'parso'],
  ['मशीन', 'machine'], ['रिग', 'rig'], ['मजदूर', 'labour'], ['मज़दूर', 'labour'], ['लेबर', 'labour'], ['कारीगर', 'karigar'],
  ['मटेरियल', 'material'], ['माल', 'maal'], ['सीमेंट', 'cement'], ['सरिया', 'sariya'], ['बारिश', 'baarish'], ['खराब', 'kharab'],
  ['ठीक', 'theek'], ['चालू', 'chalu'], ['पाइल्स', 'piles'], ['पाइल', 'piles'], ['दिन', 'din'], ['हफ्ते', 'hafte'], ['कुल', 'total'],
  ['सोमवार', 'somvar'], ['मंगलवार', 'mangalvar'], ['बुधवार', 'budhvar'], ['गुरुवार', 'guruvar'], ['शुक्रवार', 'shukravar'], ['शनिवार', 'shanivar'], ['रविवार', 'ravivar'],
  ['पता', 'pata'], ['प्रतिशत', 'pratishat'], ['परसेंट', 'percent'], ['आधा', 'aadha'], ['मालूम', 'malum'], ['पक्का', 'pakka'], ['श्योर', 'sure'],
  ['बाकी', 'baaki'], ['मेंटेनेंस', 'maintenance'], ['रिपेयर', 'repair'], ['ऑपरेशनल', 'operational'], ['काम', 'kaam'],
  ['एक', 'ek'], ['दो', 'do'], ['तीन', 'teen'], ['चार', 'char'], ['पांच', 'paanch'], ['पाँच', 'paanch'], ['छह', 'chhe'], ['सात', 'saat'],
  ['आठ', 'aath'], ['नौ', 'nau'], ['दस', 'das'], ['पंद्रह', 'pandrah'], ['बीस', 'bees'], ['पच्चीस', 'pachees'], ['तीस', 'tees'], ['पचास', 'pachas'], ['सौ', 'sau'],
];
function indic(t) {
  let x = String(t || '').replace(/[०-९]/g, (d) => String(DEVANAGARI_DIGITS.indexOf(d)));
  if (!/[\u0900-\u097F]/.test(x)) return x;
  for (const [hi, ro] of HINDI_WORDS) x = x.split(hi).join(` ${ro} `);
  return x.replace(/[।]/g, '.');
}
const norm = (t) => ` ${indic(t).toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim()} `;
const toNum = (w) => (/^\d+$/.test(w) ? parseInt(w, 10) : NUM_WORDS[w]);
const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const addDays = (d, n) => new Date(startOfDay(d).getTime() + n * DAY_MS);

function isNegated(x) {
  return /\b(not|nahi|nahin|nai|na|abhi tak|almost|nearly|lagbhag|approx|approximately|partially|half)\b/.test(x);
}

/** Percentage: "85%", "85 percent", "approx 85" (bareNumber), "completed" -> 100 */
function extractPercent(text, { bareNumber = false } = {}) {
  const x = norm(text);
  let m = x.match(/(\d{1,3}(?:\.\d+)?)\s*(%|percent|per cent|pct|pc\b|percentage|pratishat|parsent|prasent)/);
  if (m && +m[1] <= 100) return +m[1];
  // "half done", "aadha ho gaya": an explicit half
  if (/\b(half|aadha|adha|aadhaa|50-50)\b/.test(x) && !/\b(more than|less than|over|under|zyada|kam)\s+(half|aadha|adha)\b/.test(x) && !/\d/.test(x)) return 50;
  if (/\b(fully|completely|100 ?%?)?\s*(complete|completed|done|finished|ho gaya|ho gya|khatam|pura ho|poora ho)\b/.test(x) && !isNegated(x)) {
    return 100;
  }
  if (bareNumber) {
    m = x.match(/\b(\d{1,3}(?:\.\d+)?)\b(?!\s*(days?|din|weeks?|sqm|sq|m3|cum|cu|workers?|nos|no\.|tons?|mt|kg|bags|nov|dec|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|[\/\-]))/);
    if (m && +m[1] <= 100) return +m[1];
  }
  return null;
}

function makeDate(day, month, year, now) {
  let y = year ? +year : now.getFullYear();
  if (y < 100) y += 2000;
  let d = new Date(y, month, day);
  if (!year && d.getTime() < startOfDay(now).getTime() - 180 * DAY_MS) d = new Date(y + 1, month, day);
  return d;
}

/** Date: ISO, "20 Nov", "Nov 20", "20/11", "tomorrow/kal", "parso", "within two days", "next week" */
// Weekday names (English, short forms and Hindi) -> JS day number
const WEEKDAYS = [
  [0, 'sunday|ravivar|itwar|itvaar'], [1, 'monday|mon|somvar|somwar'], [2, 'tuesday|tue|tues|mangalvar|mangalwar'],
  [3, 'wednesday|wed|budhvar|budhwar'], [4, 'thursday|thu|thur|thurs|guruvar|guruwar|brihaspativar'], [5, 'friday|fri|shukravar|shukrawar'],
  [6, 'saturday|sat|shanivar|shaniwar'],
];
/** "by Saturday", "Monday tak", "next Friday": the next such day after today (a week ahead if it is today). */
function weekdayDate(x, now) {
  for (const [day, names] of WEEKDAYS) {
    if (!new RegExp(`\\b(${names})\\b`).test(x)) continue;
    let diff = (day - now.getDay() + 7) % 7;
    if (diff === 0) diff = 7;
    if (/\bnext\s+(week'?s?\s+)?\w+day\b/.test(x) && diff < 7 && /\bnext week\b/.test(x)) diff += 7;
    if (/\bnext to next\b|\bagle se agle\b|\bthe \w+day after next\b|\b\w+day after next\b/.test(x)) diff += 7; // "next to next Monday"

    return addDays(now, diff);
  }
  return null;
}

function extractDate(text, now = new Date()) {
  const x = norm(text);
  let m = x.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (m) return { date: new Date(+m[1], +m[2] - 1, +m[3]), relative: false };
  m = x.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?${MONTH_RE}(?:\\s*,?\\s*(\\d{4}))?`));
  if (m) return { date: makeDate(+m[1], MONTHS[m[2].slice(0, 3)], m[3], now), relative: false };
  m = x.match(new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*,?\\s*(\\d{4}))?`));
  if (m) return { date: makeDate(+m[2], MONTHS[m[1].slice(0, 3)], m[3], now), relative: false };
  m = x.match(/\b(\d{1,2})[\/.](\d{1,2})(?:[\/.](\d{2,4}))?\b/);
  if (m && +m[2] >= 1 && +m[2] <= 12) return { date: makeDate(+m[1], +m[2] - 1, m[3], now), relative: false };
  if (/\b(day after tomorrow|parso|parson)\b/.test(x)) return { date: addDays(now, 2), relative: true };
  if (/\b(tomorrow|kal)\b/.test(x)) return { date: addDays(now, 1), relative: true };
  if (/\b(today|aaj|tonight|by evening|shaam tak)\b/.test(x)) return { date: addDays(now, 0), relative: true };
  m = x.match(new RegExp(`\\b${NUM_RE}\\s*(?:more\\s*)?(days?|din|weeks?|hafte|hafta|months?|mahine|mahina)\\b`));
  if (m) {
    const n = toNum(m[1]);
    const unit = /^(w|h)/.test(m[2]) ? 7 : /^m/.test(m[2]) ? 30 : 1;
    return { date: addDays(now, n * unit), relative: true };
  }
  const wd = weekdayDate(x, now);
  if (wd) return { date: wd, relative: true };
  if (/\b(end of (this |the )?week|weekend|this week|is hafte|hafte ke end)\b/.test(x)) return { date: addDays(now, (6 - now.getDay() + 7) % 7 || 7), relative: true };
  if (/\b(end of (this |the )?month|month end|mahine ke end|month ke end)\b/.test(x)) {
    const d = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    return { date: d.getDate() === now.getDate() ? addDays(now, 0) : addDays(now, Math.round((d - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 864e5)), relative: true };
  }
  if (/\b(next to next week|week after next)\b/.test(x)) return { date: addDays(now, 14), relative: true };
  if (/\b(next week|agle hafte|agle week|agla hafta)\b/.test(x)) return { date: addDays(now, 7), relative: true };
  return null;
}

/** Duration in days: "delayed by two days", "3 din", "1 week" */
function extractDays(text) {
  const x = norm(text);
  const m = x.match(new RegExp(`\\b${NUM_RE}\\s*(?:more\\s*)?(days?|din|weeks?|hafte|hafta)\\b`));
  if (!m) return null;
  return toNum(m[1]) * (/^(w|h)/.test(m[2]) ? 7 : 1);
}

function extractCount(text) {
  const m = norm(text).match(/\b(\d+)\s*(workers?|labou?rs?|log|people|men|mazdoor|majdoor|mistri|carpenters?|fitters?|masons?|helpers?|nos)?\b/);
  return m ? +m[1] : null;
}

function yesNo(text) {
  const x = norm(text);
  if (/\b(no|nope|nahi|nahin|nai|not|never|na|abhi tak nahi|pending)\b/.test(x)) return false;
  if (/\b(yes|yeah|yep|yup|haan|han|ha|haa|ji|sure|done|ok|okay|correct|right|confirm|confirmed|resolved|arrived|received|completed|ho gaya|ho gya|aa gaya|aa gya|mil gaya|mil gya|theek|thik|sahi)\b/.test(x)) return true;
  return null;
}

/**
 * Yes/no to a read-back ("12 piles today. Correct?"). Besides yes/no it understands the ways engineers
 * confirm in Hinglish: "bilkul", "sab sahi hai", "koi change nahi", "galti nahi", "no change", "same".
 * Returns true (confirmed), false (something is wrong) or null (not understood).
 */
const NO_CHANGE = /\b(no change|no changes|nothing to change|koi change nahi|kuch change nahi|change nahi|koi galti nahi|galti nahi|galat nahi|kuch galat nahi|no mistake|no correction|all correct|all right|all good|perfect|bilkul|exactly|same hai|wahi hai|ekdum sahi|ek dum sahi|sab sahi|sahi hai|sahi h|correct hai|theek hai|thik hai|right hai|done hai)\b/;
const WRONG = /\b(galat|wrong|incorrect|not correct|sahi nahi|theek nahi|thik nahi|bilkul nahi|change karo|change kar do|change it|correct it|correction|badlo|badal do)\b/;
function confirmYes(text) {
  const x = norm(text);
  if (WRONG.test(x) && !/\b(galat nahi|galti nahi|koi galti nahi|kuch galat nahi|no correction)\b/.test(x)) return false;
  if (NO_CHANGE.test(x)) return true;
  return yesNo(text);
}

function findMaterials(text) {
  const x = norm(text);
  return MATERIALS.filter(([, re]) => re.test(x)).map(([name]) => name);
}

const MANPOWER_RE = REASONS.find(([c]) => c === 'manpower')[1];

function classifyReason(text) {
  const x = norm(text);
  let cats = REASONS.filter(([, re]) => re.test(x)).map(([c]) => c);
  // trade names ("bar benders", "steel fixers") must not be read as materials ("bar", "steel")
  const named = findMaterials(x.replace(new RegExp(MANPOWER_RE.source, 'g'), ' '));
  if (named.length && !cats.includes('material')) cats.unshift('material');
  // "material" wins over "manpower" when a material is explicitly named; a shortage of people is manpower
  if (cats.includes('manpower') && cats.includes('material') && !named.length) cats = ['manpower', ...cats.filter((c) => c !== 'manpower' && c !== 'material')];
  return [...new Set(cats)];
}

function isOnTrack(text) {
  return /\b(on track|on time|as per plan|as planned|no delay|schedule pe|schedule par|time pe|time par|samay par|samay pe|going fine|going well|chal raha hai|progress me hai|in progress)\b/.test(norm(text));
}

function isNothing(text) {
  const x = norm(text);
  const nothing = /^ ?(no|nope|nahi|nahin|nai|na|none|nil|nothing|not really|koi nahi|kuch nahi|all good|all ok|all okay|sab theek|sab thik|everything (is )?(fine|ok|good))\b/.test(x) ||
    /\b(no issues?|no problems?|no shortage|no breakdown|nothing|koi issue nahi|koi problem nahi|koi dikkat nahi|sab theek hai|sab thik hai|all clear)\b/.test(x);
  if (!nothing) return false;
  // "No, plywood is short" -> not nothing
  return findMaterials(text).length === 0 && !/\b(but|lekin|par|except|short|shortage of|breakdown of)\b/.test(x);
}

function mentionsDelay(text) {
  return /\b(delay|delayed|late|slip|shift|shifted|postpone|postponed|aage|der|affected|affect|impact|push)\b/.test(norm(text));
}
function isNoChange(text) {
  return /\b(same|no change|wahi|utna hi|no progress|koi progress nahi|no further progress)\b/.test(norm(text));
}
/** "complete", "pura ho gaya", "khatam", "100%" — the work is finished (and no other quantity is given). */
function isComplete(text) {
  const x = norm(text);
  if (/\b(not|nahi|nahin|incomplete|pending|baaki|baki|remaining|half|aadha|almost|nearly|lagbhag|kareeb|about to)\b/.test(x)) return false;
  // another number (not a floor name, not 100%) means a quantity or percentage, not "complete"
  const rest = x.replace(/\b\d+(st|nd|rd|th)\b/g, ' ').replace(/\b(floor|level|manzil|flr|basement|block|tower|b)\s*\d+\b/g, ' ').replace(/\b100\s*(%|percent)/g, ' ');
  if (/\d/.test(rest)) return false;
  return /\b(complete|completed|finish|finished|pura|poora|khatam|khatm|100 ?%|100 percent|fully done|all done|sab ho gaya|sab ho gayi|kaam ho gaya|kaam ho gayi|kaam khatam)\b/.test(x);
}
function isNotStarted(text) {
  return /\b(not started|not yet started|start nahi|shuru nahi|abhi start nahi|yet to start)\b/.test(norm(text));
}
/**
 * "We don't have the area vacant, how can we do the PCC?" — no figure, but the reason the work cannot be done.
 * Asked for a quantity or a %, this is an answer (no work, and why), not a reply to be asked again.
 */
const BLOCKED = new RegExp([
  // no space / area / front / access …
  String.raw`\b(no|nahi|nahin|not|without|bina)\b[^.?!]{0,30}\b(space|area|jagah|jagha|front|work ?front|access|place|clearance|vacant|khali|handover|handed over)\b`,
  String.raw`\b(space|area|jagah|jagha|front|work ?front|access|place)\b[^.?!]{0,25}\b(nahi|nahin|not|occupied|blocked|engaged)\b`,
  // "how can we do it", "kaise karenge"
  String.raw`\bhow (can|could|will|would|do|shall|should|to) (we|i|be|they|it|the|work)\b`,
  String.raw`\b(kaise|kese|kaise karenge|kaise kare)\b`,
  // cannot / not possible / stopped / on hold / waiting
  String.raw`\b(can't|cannot|can not|couldn't|could not|unable|not possible|impossible|not feasible)\b`,
  String.raw`\bnahi (ho sakta|ho sakti|ho payega|ho paya|ho pa raha|kar sakte|kar paye|kar pa rahe|hua|hui|hoga|chala|chal raha)\b`,
  String.raw`\b(on hold|hold pe|hold par|stopped|ruka|ruka hua|ruk gaya|band hai|band tha|kaam band|work stopped|no work)\b`,
  String.raw`\b(waiting for|wait for|waiting on|intezaar|intezar)\b`,
  String.raw`\bno\b[^.?!]{0,30}\bpossible\b`,
  String.raw`\b(not able|can't go ahead|cannot go ahead|start nahi|strike|hartal|nobody came|koi nahi aaya)\b`,
].join('|'));
/** Only a clear "it cannot be done" counts: "labour kam the" is a reason, but some work may still have been done. */
function explainsNoWork(text) {
  const x = norm(text);
  if (/\d/.test(x) || isUnknown(text) || /\b(can't|cannot|can not|not able to) (say|tell|confirm)\b/.test(x)) return false;
  return BLOCKED.test(x);
}

/**
 * "When we get the area, piling first, then excavation, then PCC" — no date, but what the date depends on.
 * Asked "by when?", this is an answer (the date cannot be fixed yet, and why), not a reply to be asked again.
 */
const DEPENDS = new RegExp([
  String.raw`\b(when|once|after|jab|jaise hi|until|till|unless)\b[^.?!]{0,60}\b(get|gets|got|receive|received|handover|hand over|handed|clear|cleared|vacant|complete|completed|finish|finished|over|start|starts|started|mil|milega|milegi|mile|mil jaye|ho jayega|ho jaye|hoga|aayega|aaye|aa jaye|khali)\b`,
  String.raw`\b(depends on|depend on|dependent on|depending on|subject to|nirbhar)\b`,
  String.raw`\bfirst\b[^.?!]{0,80}\bthen\b`,
  String.raw`\b(pehle|pahle)\b[^.?!]{0,80}\b(phir|fir|uske baad|then|tab)\b`,
  String.raw`\bjab\b[^.?!]{0,80}\btab\b`,
  String.raw`\bthen (we will|we'll|we can|only) (start|begin|do)\b`,
].join('|'));
function givesDependency(text) {
  const x = norm(text);
  return !isUnknown(text) && (DEPENDS.test(x) || explainsNoWork(text));
}

function isUnknown(text) {
  return /\b(don'?t know|do not know|not sure|pata nahi|malum nahi|not decided|not assigned|tbd|will confirm|confirm karke)\b/.test(norm(text));
}

/** Responsible person from free text. Returns null if not assigned. */
function extractResponsible(text, engineerName) {
  const raw = String(text || '').trim();
  const x = norm(raw);
  if (/^ ?(i|me|myself|main|mai|mein|khud)\b/.test(x) || /\b(i will|i'll|main karunga|mai karunga|myself)\b/.test(x)) {
    return engineerName || 'Site engineer';
  }
  if (isUnknown(raw) || isNothing(raw)) return null;
  return raw
    .replace(/^(mr\.?|mrs\.?|ms\.?|sir|shri)\s+/i, '')
    .replace(/\s+(will|is going to|is|ji|karega|karenge|dekh rahe|dekhega)\b.*$/i, '')
    .replace(/[.,;]+$/, '')
    .trim() || raw;
}

/* ---------- quantities (e.g. "15 piles today", "total 465") ---------- */
const NUMBER_TOKEN = new RegExp(`(\\d{1,3}(?:,\\d{2,3})+|\\d+(?:\\.\\d+)?|\\b(?:${QTY_WORDS.join('|')})\\b)`, 'g');
const DAILY_RX = /\b(today|todays|today's|aaj|daily|per day|in the day|for the day|this day|is din|aaj ke din)\b/;
const CUMULATIVE_RX = /\b(total|in total|so far|till now|till date|to date|cumulative|overall|ab tak|abhi tak|altogether|reached|up to now|upto now)\b/;
const toNumber = (tok) => (/^[\d,.]+$/.test(tok) ? Number(tok.replace(/,/g, '')) : NUM_WORDS[tok]);

/** "daily" | "cumulative" | null from wording like "today" or "in total so far". */
function quantityKind(text) {
  const x = norm(text);
  const d = DAILY_RX.test(x);
  const c = CUMULATIVE_RX.test(x);
  if (d && !c) return 'daily';
  if (c && !d) return 'cumulative';
  return null;
}

/** The daily/cumulative keyword closest to a number (within ~30 characters), if any. */
function nearestKind(x, idx, len) {
  let best = null;
  for (const [kind, rx] of [['daily', DAILY_RX], ['cumulative', CUMULATIVE_RX]]) {
    const g = new RegExp(rx.source, 'g');
    let m;
    while ((m = g.exec(x))) {
      const dist = m.index > idx ? m.index - (idx + len) : idx - (m.index + m[0].length);
      if (dist <= 30 && (!best || dist < best.dist)) best = { kind, dist };
    }
  }
  return best ? best.kind : null;
}

/**
 * Numbers in an answer, tagged daily / cumulative by nearby words.
 * Returns { value, kind, daily, cumulative } (null when there is no usable number).
 * Ignores percentages, durations, counts of workers and dates.
 */
function extractQuantity(text) {
  const x = norm(text);
  const found = [];
  let m;
  NUMBER_TOKEN.lastIndex = 0;
  while ((m = NUMBER_TOKEN.exec(x))) {
    const tok = m[1];
    const value = toNumber(tok);
    if (value === undefined || Number.isNaN(value)) continue;
    const before = x.slice(Math.max(0, m.index - 40), m.index);
    const after = x.slice(m.index + tok.length, m.index + tok.length + 30);
    if (/^\s*(%|percent|per cent|days?\b|din\b|weeks?\b|hafte|hours?\b|hrs?\b|am\b|pm\b|workers?\b|labou?rs?\b|men\b|people\b|mazdoor|majdoor|helpers?\b|carpenters?\b|masons?\b|machines?\b|rigs?\b|cranes?\b)/.test(after)) continue;
    if (/^\s*(st|nd|rd|th)?\s*(of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/.test(after) || /(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*$/.test(before)) continue;
    if (/^\s*[\/-]\s*\d/.test(after) || /\d\s*[\/-]\s*$/.test(before)) continue; // 20/11 dates, ranges
    found.push({ value, kind: nearestKind(x, m.index, tok.length) });
  }
  if (!found.length) return null;
  const daily = found.find((f) => f.kind === 'daily');
  const cumulative = found.find((f) => f.kind === 'cumulative');
  if (daily && cumulative) return { value: daily.value, kind: 'daily', daily: daily.value, cumulative: cumulative.value };
  const pick = daily || cumulative || found[0];
  const kind = pick.kind || quantityKind(text);
  return { value: pick.value, kind, daily: kind === 'daily' ? pick.value : null, cumulative: kind === 'cumulative' ? pick.value : null };
}

/** Any number (digits or words), e.g. for "how many workers". */
function extractNumber(text) {
  const x = norm(text);
  NUMBER_TOKEN.lastIndex = 0;
  const m = NUMBER_TOKEN.exec(x);
  return m ? toNumber(m[1]) : null;
}

/* ---------- equipment ---------- */
const EQUIPMENT = [
  ['piling rig', /\b(piling rig|pile rig|rig machine|rigs?)\b/], ['tower crane', /\btower crane\b/], ['crane', /\bcranes?\b/],
  ['excavator', /\b(excavator|poclain|pocklain)\b/], ['JCB', /\bjcb\b/], ['transit mixer', /\btransit mixer\b/], ['concrete pump', /\b(concrete pump|boom pump)\b/],
  ['batching plant', /\bbatching plant\b/], ['mixer', /\bmixer\b/], ['vibrator', /\bvibrators?\b/], ['hoist', /\bhoist\b/],
  ['generator', /\b(generator|dg set|dg)\b/], ['compactor', /\b(compactor|roller)\b/], ['pump', /\b(pump|dewatering pump)\b/],
];
function findEquipment(text) {
  const x = norm(text);
  const hit = EQUIPMENT.find(([, re]) => re.test(x));
  return hit ? hit[0] : null;
}

/** "operational" when the answer says the machine works now, "down" when it says it does not. */
function operationalStatus(text) {
  const x = norm(text);
  if (/\b(not working|not operational|still under|still down|still not|abhi bhi kharab|nahi chal|band hai|out of order)\b/.test(x)) return 'down';
  if (/\b(operational|working|running|repaired|fixed|back in service|chalu|resumed|started again|theek ho gaya|thik ho gaya|ok now|okay now|fine now)\b/.test(x)) return 'operational';
  if (/\b(under maintenance|maintenance|breakdown|broken|kharab|repair)\b/.test(x)) return 'down';
  return null;
}

module.exports = {
  indic,
  confirmYes,
  quantityKind, extractQuantity, extractNumber, findEquipment, operationalStatus, normalizeText: norm,
  extractPercent, extractDate, extractDays, extractCount, yesNo, findMaterials, classifyReason,
  isOnTrack, isNothing, mentionsDelay, isNoChange, isNotStarted, isComplete, isUnknown, explainsNoWork, givesDependency, extractResponsible,
  addDays, startOfDay,
};
