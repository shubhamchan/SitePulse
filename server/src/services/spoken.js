/**
 * Understanding what the engineer actually said — rules that always run (no AI needed).
 *
 * Speech recognition on site (Indian English, Hindi, Hinglish, noise, accents) gives text like
 * "ab tak fourty five percent ho gya shattering ka" or "need nine workers kal subah". These rules turn it into text
 * the question engines read reliably — "ab tak 45 percent ho gaya shuttering ka", "need 9 workers kal subah":
 *
 *  - misheard / misspelt construction words: shattering → shuttering, slap → slab, kolam → column, concreat → concrete
 *  - spoken numbers → digits: "forty five" → 45, "teen sau" → 300, "saade teen" → 3.5, "nau log" → 9 log
 *  - common Hinglish spellings: nhi → nahi, ho gya → ho gaya
 *  - voice only: words repeated by the recogniser ("40 percent 40 percent"), fillers ("umm", "uhh")
 *
 * Nothing is guessed: a word is only changed when it can only mean one thing on a construction site; numbers are only
 * written as digits when they were spoken as number words. When a number is expected but only a word that sounds like
 * one is heard ("need to workers"), the engineer is asked to say the number again (numberDoubt) — never guessed.
 */

const X = require('./extractor');

/* ---------------- misheard and misspelt words ---------------- */
const WORD_FIXES = [
  // construction terms
  [/\b(shattering|shuttring|shutering|sattering|shuttaring|shuttring)\b/g, 'shuttering'],
  [/\bde ?shattering\b/g, 'deshuttering'],
  [/\b(slap|slaap|sleb|slaab|slav)( (casting|cast|concrete|concreting|reinforcement|shuttering|work|ka|ki|ke|level|area|pour|pouring))\b/g, 'slab$2'],
  [/\b(casting|cast|concrete|concreting|reinforcement|shuttering) (of |ka |ki |for )?(the )?(slap|slaap|sleb|slaab|slav)\b/g, '$1 $2$3slab'],
  [/\b(sleb|slaab)\b/g, 'slab'],
  [/\b(colum|colomn|coloumn|kolam|kolum|collum)\b/g, 'column'],
  [/\b(coloumns|colums|kolams)\b/g, 'columns'],
  [/\b(beem|biim)\b/g, 'beam'],
  [/\b(futing|footting|phooting)\b/g, 'footing'],
  [/\bplint\b/g, 'plinth'],
  [/\b(lintal|lental|lintle|lintol)\b/g, 'lintel'],
  [/\b(parapit|parpet)\b/g, 'parapet'],
  [/\bbrick work\b/g, 'brickwork'],
  [/\bblock work\b/g, 'blockwork'],
  [/\bwater proofing\b/g, 'waterproofing'],
  [/\b(re bar|re-bar)\b/g, 'rebar'],
  [/\b(bar binder|barbender|bar bander|bar bindar)\b/g, 'bar bender'],
  [/\b(carpainter|carpentar|carpentor)\b/g, 'carpenter'],
  [/\b(carpainters|carpentars|carpentors)\b/g, 'carpenters'],
  [/\b(lebar|leber|labar|lebour|lebor)\b/g, 'labour'],
  [/\b(meson|mesan)\b/g, 'mason'],
  [/\b(concreat|concret|kankrit|kankreet|concreet)\b/g, 'concrete'],
  [/\b(vibreter|vibrater|vibretor)\b/g, 'vibrator'],
  [/\b(scaffholding|scafolding|scaffolding)\b/g, 'scaffolding'],
  [/\b(exavation|excavetion|escavation)\b/g, 'excavation'],
  [/\bplastar\b/g, 'plaster'],
  [/\b(pilling|pyling)\b/g, 'piling'],
  [/\b(saria|sarya)\b/g, 'sariya'],
  [/\b(harnes|harness belt|safety belt)\b/g, 'harness'],
  // letters read out one by one
  [/\bp\.? ?c\.? ?c\b\.?/g, 'pcc'],
  [/\br\.? ?c\.? ?c\b\.?/g, 'rcc'],
  [/\bj\.? ?c\.? ?b\b\.?/g, 'jcb'],
  [/\bt\.? ?m\.? ?t\b\.?/g, 'tmt'],
  [/\bp (and|&|n) m\b/g, 'p&m'],
  [/\bs\.? ?t\.? ?s\b\.?/g, 'sts'],
  [/\bd\.? ?g\.? set\b/g, 'dg set'],
  [/\bm (three|3)\b/g, 'cum'],
  [/\b(cubic meters?|cubic metres?|cube meters?|meter cube|metre cube|cu\.? ?m)\b/g, 'cum'],
  [/\b(per cent|persent|parsent|prasent|percentage|pratishat|parsant)\b/g, 'percent'],
  // number words that are misspelt or misheard
  [/\bfourty\b/g, 'forty'],
  [/\bninty\b/g, 'ninety'],
  [/\bhundered\b/g, 'hundred'],
  [/\bthousend\b/g, 'thousand'],
  // Hinglish spellings
  [/\b(nhi|nahin|nai|nahee|nahii|nhin)\b/g, 'nahi'],
  [/\b(ho gya|hogaya|hogya|ho gaye|ho gyi|ho gayi)\b/g, 'ho gaya'],
  [/\b(haanji|hanji|haa ji|ha ji)\b/g, 'haan ji'],
  [/\b(kal tk)\b/g, 'kal tak'],
  [/\b(chahie|chahiye|chaiye|chaahiye)\b/g, 'chahiye'],
];

/* ---------------- spoken numbers ---------------- */
const EN_UNITS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const EN_TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
// Hindi numbers 1–100 as people say them (common spellings)
const HI = {
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, chhah: 6, saat: 7, aath: 8, nau: 9, das: 10,
  gyarah: 11, gyara: 11, barah: 12, terah: 13, chaudah: 14, chauda: 14, pandrah: 15, pandra: 15, solah: 16,
  satrah: 17, satra: 17, atharah: 18, athara: 18, unnees: 19, unnis: 19, bees: 20,
  ikkis: 21, ikkees: 21, baais: 22, bais: 22, teis: 23, tees: 30, chaubis: 24, chaubees: 24, pachchis: 25, pachees: 25, pachis: 25,
  chhabbis: 26, chabbis: 26, sattais: 27, satais: 27, atthais: 28, athais: 28, untis: 29, untees: 29,
  iktis: 31, ikattis: 31, battis: 32, tetis: 33, taintis: 33, chautis: 34, paintis: 35, chhattis: 36, chattis: 36, saintis: 37, sentis: 37,
  adtis: 38, artis: 38, untalis: 39, chalis: 40, chaalis: 40, iktalis: 41, bayalis: 42, byalis: 42, taintalis: 43, tetalis: 43,
  chavalis: 44, chauvalis: 44, paintalis: 45, chhiyalis: 46, chiyalis: 46, saintalis: 47, sentalis: 47, adtalis: 48, artalis: 48,
  unchas: 49, pachas: 50, pachaas: 50, ikyavan: 51, ikkyavan: 51, bavan: 52, baavan: 52, tirpan: 53, trepan: 53, chauvan: 54, chauwan: 54,
  pachpan: 55, chhappan: 56, chappan: 56, sattavan: 57, sattawan: 57, atthavan: 58, athawan: 58, unsath: 59,
  iksath: 61, basath: 62, tirsath: 63, chausath: 64, painsath: 65, chhiyasath: 66, sadsath: 67, adsath: 68, unhattar: 69,
  sattar: 70, ikhattar: 71, bahattar: 72, tihattar: 73, chauhattar: 74, pachhattar: 75, chhihattar: 76, satattar: 77, athhattar: 78,
  unasi: 79, assi: 80, ikyasi: 81, bayasi: 82, tirasi: 83, chaurasi: 84, pachasi: 85, chhiyasi: 86, sattasi: 87, atthasi: 88,
  navasi: 89, nabbe: 90, ikyanve: 91, banve: 92, tiranve: 93, chauranve: 94, pachanve: 95, chhiyanve: 96, sattanve: 97,
  attanve: 98, ninyanve: 99, ninanve: 99, sau: 100,
};
// words that are also ordinary words: only numbers when a count or a unit follows ("do log", "ek rig", "teen sau")
// ("saath" = with, "bara" = big, "tera" = your are left out on purpose)
const AMBIGUOUS = new Set(['do', 'ek', 'char', 'das', 'teen', 'tees', 'sau', 'chhe', 'saat', 'nau']);
const COUNT_NOUN = /^(workers?|labou?rs?|log|logo|people|men|persons?|mazdoor|majdoor|mistri|mistry|karigar|carpenters?|fitters?|masons?|helpers?|bar|welders?|operators?|nos|numbers?|piles?|pile|rigs?|trucks?|bags?|boris?|mt|ton|tons|tonnes?|cum|sqm|rmt|rm|meters?|metres?|percent|%|din|days?|hafte|weeks?|ghante|hours?|floors?|columns?|beams?|slabs?|machines?|cranes?|mixers?|pumps?|units?|loads?|trips?|baje|tak)$/;
const MULT = { sau: 100, hundred: 100, hazaar: 1000, hazar: 1000, thousand: 1000 };
const FRACTION_PREFIX = { saade: 0.5, sade: 0.5, sawa: 0.25, paune: -0.25 };

function numberWord(tok, next) {
  if (tok in HI) {
    if (AMBIGUOUS.has(tok) && !(next && (COUNT_NOUN.test(next) || next in MULT))) return null;
    return HI[tok];
  }
  return null;
}

/**
 * Spoken numbers to digits. "forty five" → 45, "one hundred and twenty" → 120, "two and a half" → 2.5,
 * "teen sau" → 300, "dhai sau" → 250, "saade teen" → 3.5, "dedh" → 1.5, "nau log" → "9 log".
 * Words that are also normal words ("do", "ek", "saath") only count before a count or a unit.
 */
function wordsToNumbers(text) {
  const toks = String(text).split(/(\s+)/); // keep the spaces
  const words = [];
  for (let i = 0; i < toks.length; i++) if (!/^\s+$/.test(toks[i]) && toks[i] !== '') words.push(toks[i]);
  const out = [];
  const bare = (w) => String(w || '').toLowerCase().replace(/[^a-z0-9.%-]/g, '');
  for (let i = 0; i < words.length; i++) {
    const w = bare(words[i]);
    const nx = bare(words[i + 1]);
    // fractions: dedh (1.5), dhai (2.5), saade/sawa/paune N
    if (/^(dedh|derh|dedh)$/.test(w)) { out.push(MULT[nx] ? String(1.5 * MULT[nx]) : '1.5'); if (MULT[nx]) i += 1; continue; }
    if (/^(dhai|dhaai|adhai|dhaee)$/.test(w)) { out.push(MULT[nx] ? String(2.5 * MULT[nx]) : '2.5'); if (MULT[nx]) i += 1; continue; }
    if (w in FRACTION_PREFIX && MULT[nx]) { out.push(String((1 + FRACTION_PREFIX[w]) * MULT[nx])); i += 1; continue; } // "sawa sau" = 125
    if (w in FRACTION_PREFIX) {
      const n = /^\d+$/.test(nx) ? Number(nx) : (nx in HI ? HI[nx] : nx in EN_UNITS ? EN_UNITS[nx] : null);
      if (n != null) {
        const after = bare(words[i + 2]);
        let v = n + FRACTION_PREFIX[w];
        let used = 2;
        if (MULT[after]) { v = (n + FRACTION_PREFIX[w]) * MULT[after]; used = 3; }
        out.push(String(v));
        i += used - 1;
        continue;
      }
    }
    // English compound: [units|tens [units]] [hundred [and] ...] / "two and a half"
    let v = null;
    let j = i;
    const take = () => { j += 1; return bare(words[j]); };
    if (w in EN_TENS || (w in EN_UNITS && w !== 'one') || (w === 'one' && (nx === 'hundred' || nx === 'thousand' || nx === 'and' || COUNT_NOUN.test(nx)))) {
      v = w in EN_TENS ? EN_TENS[w] : EN_UNITS[w];
      if (w in EN_TENS && bare(words[j + 1]) in EN_UNITS && EN_UNITS[bare(words[j + 1])] < 10) v += EN_UNITS[take()];
      if (/^(hundred|thousand)$/.test(bare(words[j + 1]))) {
        v *= MULT[take()];
        let k = j + 1;
        if (bare(words[k]) === 'and') k += 1;
        const a = bare(words[k]);
        if (a in EN_TENS || a in EN_UNITS) {
          j = k;
          let rest = a in EN_TENS ? EN_TENS[a] : EN_UNITS[a];
          if (a in EN_TENS && bare(words[j + 1]) in EN_UNITS && EN_UNITS[bare(words[j + 1])] < 10) rest += EN_UNITS[take()];
          v += rest;
        }
      }
      // "two and a half", "one and half"
      if (bare(words[j + 1]) === 'and' && (bare(words[j + 2]) === 'half' || (bare(words[j + 2]) === 'a' && bare(words[j + 3]) === 'half'))) {
        v += 0.5;
        j += bare(words[j + 2]) === 'a' ? 3 : 2;
      }
    } else {
      const hv = numberWord(w, nx);
      if (hv != null) {
        v = hv;
        if (MULT[nx] && hv < 100) { v = hv * MULT[nx]; j += 1; }
      } else if (/^\d+(\.\d+)?$/.test(w) && MULT[nx] && nx !== 'thousand' && nx !== 'hundred') {
        v = Number(w) * MULT[nx]; j += 1; // "3 sau" → 300
      }
    }
    if (v != null) {
      // keep punctuation that followed the last word ("forty five," → "45,")
      const tail = String(words[j]).match(/[,.;!?]+$/);
      out.push(`${Number.isInteger(v) ? v : Math.round(v * 100) / 100}${tail ? tail[0] : ''}`);
      i = j;
      continue;
    }
    out.push(words[i]);
  }
  return out.join(' ');
}

/* ---------------- voice clean-up ---------------- */
const FILLERS = /\b(umm+|um+|uhh+|uh+|err+|hmm+|aaa+|aah+)\b[,.]?\s*/gi;
/** "40 percent 40 percent", "the the": phrases the recogniser repeated. */
function dedupe(text) {
  const words = String(text).split(/\s+/).filter(Boolean);
  for (let size = 4; size >= 1; size--) {
    for (let i = 0; i + 2 * size <= words.length; i++) {
      const a = words.slice(i, i + size).join(' ').toLowerCase();
      const b = words.slice(i + size, i + 2 * size).join(' ').toLowerCase();
      // a single repeated number may be meant ("10, 10"): only words, or phrases of 2+ words
      if (a === b && (size > 1 || (a.length > 1 && !/^\d/.test(a)))) { words.splice(i + size, size); i -= 1; }
    }
  }
  return words.join(' ');
}

/**
 * Clean what was said. Returns { text, fixes: [{ heard, meant }] }. Typed answers get the same word and number
 * fixes (engineers type the way they speak); voice answers also lose fillers and repeated phrases.
 * numbers: false keeps number words as said (a reason or a note is stored in the engineer's own words).
 */
function normalize(raw, { via = 'app', numbers = true } = {}) {
  const original = String(raw || '').trim();
  let x = original;
  const fixes = [];
  // Devanagari digits and Hindi words in Roman letters, so the same rules apply to Hindi speech
  x = X.indic(x).replace(/\s+/g, ' ').trim();
  // word fixes, case-insensitive; everything else keeps the engineer's casing (names, "Tower A")
  for (const [re, to] of WORD_FIXES) {
    const rx = new RegExp(re.source, 'gi');
    x = x.replace(rx, (m0) => {
      const meant = m0.toLowerCase().replace(new RegExp(re.source), to);
      if (meant !== m0.toLowerCase()) fixes.push({ heard: m0, meant });
      return meant === m0.toLowerCase() ? m0 : meant;
    });
  }
  if (via === 'voice') {
    const noFill = x.replace(FILLERS, '').trim();
    if (noFill) x = noFill;
    x = dedupe(x);
  }
  const numbered = numbers ? wordsToNumbers(x) : x;
  if (numbered !== x) {
    fixes.push({ heard: 'number words', meant: 'digits' });
    x = numbered;
  }
  return { text: x.replace(/\s+/g, ' ').trim() || original, fixes, changed: x.trim() !== original };
}

/* ---------------- a number that may have been misheard ---------------- */
const NUMBER_SOUNDALIKE = /\b(to|too|for|fore|ate|won|tree|nein|now|naw)\s+(workers?|labou?rs?|log|people|men|mistri|helpers?|masons?|carpenters?|piles?|rigs?|trucks?|bags?|mt|tons?|cum|percent|%|din|days?)\b/i;
/**
 * A number was expected, none was heard, but a word that sounds like one stands where the number should be
 * ("need to workers", "for piles", "now log"). Returns the words heard, or null.
 */
function numberDoubt(text, expected) {
  if (!['count', 'quantity', 'percent', 'number', 'numbers'].includes(expected)) return null;
  if (/\d/.test(text)) return null;
  const m = String(text).match(NUMBER_SOUNDALIKE);
  return m ? m[0] : null;
}

/** Of the recogniser's alternatives, the first that has what the question needs (a number for a figure). */
function pickAlternative(primary, alternatives, expected) {
  const list = (alternatives || []).map((a) => String(a || '').trim()).filter((a) => a && a !== primary);
  if (!list.length) return null;
  const needsNumber = ['count', 'quantity', 'percent', 'number', 'numbers'].includes(expected);
  const has = (t) => /\d/.test(normalize(t, { via: 'voice' }).text);
  if (needsNumber && !has(primary)) return list.find(has) || null;
  return null;
}

module.exports = { normalize, wordsToNumbers, dedupe, numberDoubt, pickAlternative, _WORD_FIXES: WORD_FIXES };
