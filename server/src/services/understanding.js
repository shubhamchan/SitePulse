/**
 * One reply, understood before a question engine reads it — for both the work conversation and the daily report.
 *
 *  1. Rules (always): speech-recognition alternatives, misheard construction words, spoken numbers → digits,
 *     Hindi in Devanagari (spoken.js).
 *  2. AI (when a key is set, and the reply needs it: voice, Hindi/Hinglish, long, or the rules cannot read it):
 *     what the engineer means, read with the conversation so far; checked so it never adds a number or a date.
 *  3. What to do with it:
 *     - answer            → the engines read `text`
 *     - detour            → the engineer raised a new topic (a safety incident first of all): talk it through,
 *                           then come back to the open question
 *     - answer_then_detour→ both: "9 workers chahiye — aur ek worker gir gaya"
 *     - clarify           → ask again politely (a number that may have been misheard, or the AI could not
 *                           understand it) — nothing is noted down
 */
const spoken = require('./spoken');
const detour = require('./detour');
const llm = require('./llm');
const X = require('./extractor');
const check = require('./answerCheck');

const NUMERIC = ['count', 'quantity', 'percent', 'number', 'numbers'];
// questions that need something specific (a figure, a date, a yes / no): an answer without it may still say a lot
const RELATED_TYPES = [...NUMERIC, 'date', 'yes_no'];
const SKIP = /^\s*(skip|pass|later|baad (mein|me)|not sure|pata nahi|don'?t know|no idea)\b/i;
// "yes due to …", "because …", "kyunki …": more about the point just made, not an answer to the new question
const ELABORATION = /^\s*(?:(?:yes|yeah|haan|han|ha|ji|right|correct|sahi|bilkul|exactly|no|nahi)[\s,.-]+)?(due to|because|bcoz|bcz|coz|cause of|kyunki|kyuki|kyonki|since|reason (is|was)|wajah|is wajah se|isliye|that'?s why|as the)\b/i;
// the chatbot's last message said something back to the engineer
const SAID_BACK = /\b(Noted from your update|reason noted|Understood — so|Noted —|Noted:)/;
// the work cannot go on (then 0 is a fair answer for tomorrow)
const BLOCKED = /\b(can'?t|cannot|can not|not able|unable|on hold|hold pe|ruka|ruki|ruk gaya|band|stopped|not possible|nahi ho (sakta|payega)|start nahi|strike|hartal|nobody came|koi nahi aaya)\b/i;

/** Does the text contain what the question needs (a figure, a date, a yes / no, any words)? */
function answersQuestion(text, expected) {
  const t = String(text || '').trim();
  if (!t) return false;
  if (expected === 'percent') return /\d/.test(t) || X.isUnknown(t) || X.isNothing(t) || X.isComplete(t) || X.isNoChange(t);
  if (NUMERIC.includes(expected)) return /\d/.test(t) || X.isUnknown(t) || X.isNothing(t) || X.isNoChange(t);
  if (expected === 'date') return Boolean(X.extractDate(t)) || X.isUnknown(t);
  if (expected === 'yes_no' || expected === 'confirm') return X.yesNo(t) !== null || X.isNothing(t);
  return t.split(/\s+/).length >= 1;
}

/** Does the reply say something about the site or the question (a figure, a date, a cause, a word of the question)? */
const STOP = new Set(['what', 'when', 'which', 'will', 'would', 'have', 'been', 'that', 'this', 'there', 'your', 'with', 'from', 'about', 'many', 'much', 'expect', 'expected', 'current', 'status', 'today', 'tomorrow', 'please', 'reply', 'example']);
function aboutSite(text, question) {
  const t = String(text || '');
  if (/\d/.test(t) || X.classifyReason(t).length || X.findMaterials(t).length || X.explainsNoWork(t) || X.givesDependency(t)) return true;
  if (/\b(work|kaam|site|floor|slab|pcc|rcc|piling|piles?|excavation|shuttering|steel|concrete|brick|block|plaster|area|building|tower|basement|labou?r|worker|mistri|contractor|drawing|client|engineer|progress|complete|pending|start|finish)\w*/i.test(t)) return true;
  const qWords = new Set(X.normalizeText(question).split(/[^a-z0-9]+/).filter((w) => w.length > 3 && !STOP.has(w)));
  return X.normalizeText(t).split(/[^a-z0-9]+/).some((w) => qWords.has(w));
}

/** Is the AI's reading worth the wait for this reply? */
function needsAI({ text, via, language, expected }) {
  if (via === 'voice') return true;
  if (['hindi', 'hinglish'].includes(language) || /[ऀ-ॿ]/.test(text)) return true;
  const words = String(text).trim().split(/\s+/).length;
  if (words >= 6) return true;
  if (words <= 2) return false;
  return !answersQuestion(text, expected);
}

/**
 * @param o.answer       what the engineer said (or typed)
 * @param o.via          'app' | 'voice' | 'whatsapp'
 * @param o.alternatives other transcripts from the speech recogniser (most likely first)
 * @param o.question     the question that is open
 * @param o.expected     what it expects: count | quantity | percent | date | yes_no | reason | text | numbers | confirm
 * @param o.phase        the engine phase / checklist step (to tell a new topic from an answer)
 * @param o.history      recent messages [{ role, text }]
 * @param o.facts        what is already recorded in this conversation (short lines)
 */
async function understand(o) {
  const { answer, via = 'app', alternatives = [], question = '', expected = 'text', phase = '', history = [], facts = [], language = 'english', useAI = true } = o;
  // 1. rules
  const alt = via === 'voice' ? spoken.pickAlternative(answer, alternatives, expected) : null;
  // a reason or a note keeps the engineer's own words (only misheard words are fixed); figures get digits
  const n = spoken.normalize(alt || answer, { via, numbers: !['reason', 'text'].includes(expected) });
  let text = n.text;
  const fixes = [...(alt ? [{ heard: answer, meant: alt }] : []), ...n.fixes.filter((f) => f.heard !== 'number words')];
  let source = fixes.length || n.changed ? 'rule' : null;

  // 2. AI with the conversation
  let ai = null;
  if (useAI && llm.enabled() && needsAI({ text, via, language, expected })) {
    ai = await llm.interpretAnswer({ question, answer, alternatives: [alt, ...alternatives].filter((a) => a && a !== answer), history, facts, expected, via, language });
    if (ai?.meaning && ['answer', 'partial', 'related', 'new_topic'].includes(ai.kind)) {
      const m = spoken.normalize(ai.meaning, { via: 'app' }).text;
      // the AI's clear English is used when it keeps what the rules found (no figure lost)
      const lost = (text.match(/\d+(?:\.\d+)?/g) || []).some((x) => !m.includes(x));
      // a hold-up in the engineer's own words stays in their words: the AI may not swap in another cause
      // ("I don't have vacant of this" must never become "no labour available")
      const ownReason = !/\d/.test(text) && (X.explainsNoWork(text) || X.givesDependency(text));
      if (!lost && !ownReason) { text = m; source = 'ai'; fixes.push(...(ai.fixes || [])); }
    }
  }

  // 3. a new topic? Urgent safety always. Anything else only when the engineer clearly leaves the question's subject
  //    ("actually …", "ek aur baat …") — information connected to the question is NOT a new topic (step 5).
  const qCat = detour.categoryOfQuestion(phase, question);
  const ruleTopic = detour.detect(text) || detour.detect(answer);
  const cats = X.classifyReason(text);
  const aboutQuestion = qCat !== 'progress' && qCat !== 'any' && (cats.includes(qCat) || ruleTopic?.category === qCat);
  let topic = null;
  if (ruleTopic && ruleTopic.urgent) topic = ruleTopic;
  else if (ai && ai.kind === 'new_topic' && ai.topic && qCat !== 'any' && ai.topic.category !== qCat && !aboutQuestion) {
    topic = { ...(ruleTopic || { kinds: [] }), category: ai.topic.category, urgent: Boolean(ai.topic.urgent || ruleTopic?.urgent), summary: ai.topic.summary };
  } else if (!ai && ruleTopic && qCat !== 'any' && ruleTopic.category !== qCat && !aboutQuestion && !answersQuestion(text, expected) && detour.SWITCH_START.test(text)) {
    topic = ruleTopic;
  }
  if (topic && qCat === 'safety' && !topic.urgent) topic = null; // a safety question: this is its answer
  if (topic) {
    const { incident, rest } = topic.urgent ? detour.splitIncident(text) : { incident: text, rest: '' };
    if (rest && qCat !== 'safety' && answersQuestion(rest, expected) && rest.split(/\s+/).length >= 1 && !(NUMERIC.includes(expected) && !/\d/.test(rest))) {
      return { action: 'answer_then_detour', text: rest, topic, statement: incident || text, fixes, source, ai, expected };
    }
    return { action: 'detour', topic, statement: text, fixes, source, ai, expected };
  }

  // 4. ask again instead of guessing
  const doubt = via === 'voice' ? spoken.numberDoubt(text, expected) : null;
  if (doubt) {
    return { action: 'clarify', code: 'misheard_number', source: 'rule', fixes, text, expected, clarify: `Sorry, I may have misheard the number — I heard "${doubt}". ${question ? `${question.replace(/^Sorry[^.?]*[.?]\s*/i, '')} ` : ''}Please say the number again, or type it.`.replace(/\s+/g, ' ').trim() };
  }
  // "no area vacant, how can we do PCC?" to "how much?": the answer is "none, and why" — never asked again
  const cannotBeDone = RELATED_TYPES.includes(expected) && (X.explainsNoWork(text) || X.explainsNoWork(answer)
    || (expected === 'date' && (X.givesDependency(text) || X.givesDependency(answer))));
  // the AI's doubt alone never sends a real answer back (the engineer may say it in his own way): only filler or
  // gibberish is "unclear", and only talk with nothing about the site or the question is "unrelated"
  const real = check.realAnswer(answer);
  if (ai && ai.kind === 'unclear' && !cannotBeDone && !real) return { action: 'clarify', code: 'unclear', source: 'ai', fixes, text, expected, clarify: ai.clarify || null };
  if (ai && ai.kind === 'unrelated' && !cannotBeDone && !(real && aboutSite(text, question))) {
    return { action: 'clarify', code: 'unrelated', source: 'ai', fixes, text, expected, clarify: `I understand. ${question ? `Coming back to my question — ${question.replace(/^Sorry[^.?]*[.?]\s*/i, '')}` : ''}`.trim() };
  }

  // 5. related information instead of the answer: a reason, a condition, a problem behind it, a dependency on
  //    other work ("yes, due to piling …", "mistri dusri site pe gaye hain", "mechanic kal aayega"). It is
  //    worth noting — whether it really is "not the answer" is decided by the question engine (callService
  //    tries it first); then it is noted and the question follows on from it, instead of "Sorry, I didn't catch".
  const prevAi = [...history].reverse().find((m) => m.role === 'ai')?.text || '';
  const words = text.split(/\s+/).filter(Boolean).length;
  const elaboration = ELABORATION.test(text)
    || (SAID_BACK.test(prevAi) && /^\s*(yes|yeah|haan|han|ha|ji|right|correct|sahi|bilkul|exactly)\b/i.test(text) && words >= 3);
  let related = null;
  if (RELATED_TYPES.includes(expected) && !answersQuestion(text, expected) && !X.isUnknown(text) && !SKIP.test(text) && !check.meaningless(text)
    // with the AI on, a plain sentence is left to the AI to judge (small talk is not "related"); without it, any
    // real sentence counts
    && words >= 2 && ((words >= 3 && !llm.enabled()) || cats.length || elaboration || BLOCKED.test(text) || (ai && ['related', 'partial'].includes(ai.kind)))) {
    const said = (ai && ai.meaning) || text;
    related = {
      detail: said.replace(/^\s*(yes|yeah|haan|han|ha|ji|right|correct|sahi|bilkul|exactly)\b[\s,.-]*/i, '').trim() || said,
      elaboration, blocked: BLOCKED.test(text), category: cats[0] || null, reason: cats.length > 0,
      followUp: ai && ['related', 'partial'].includes(ai.kind) && ai.clarify ? ai.clarify : null,
    };
  }
  return { action: 'answer', text, fixes, source, ai, expected, related };
}

module.exports = { understand, answersQuestion, needsAI, ELABORATION, BLOCKED };
