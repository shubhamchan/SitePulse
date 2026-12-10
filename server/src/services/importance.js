/**
 * Which parts of an AI conversation are worth keeping.
 *
 * Every message is kept while the conversation goes on: the chat screen shows it and the chatbot reads the last
 * few to understand the next reply. When the conversation ends (completed or abandoned), only the important
 * exchanges stay: in the database, in the daily record's chat and in the PowerPoint.
 *
 *  important  an answer that tells the project office something: a figure, a date, progress, a reason or hold-up,
 *             a problem or issue, a shortage, a correction, a questioned figure and its explanation, a safety matter
 *             — kept with the question it answered
 *  routine    greetings, thanks, "ok", "yes" to a read-back, "no issue" / "nothing", unclear replies the chatbot
 *             had to ask again, and the chatbot's own re-asks — not kept
 *
 * The chatbot decides for each answer (judge) from what it understood: what the answer recorded, how the answer
 * check read it, and, when the AI read the reply, the AI's own "important / not important".
 */

// words that only greet, acknowledge, confirm or say "nothing" (a reply made only of these says nothing new)
const ROUTINE_WORDS = new Set(`
  yes yeah yep yup ya yea haan haa han ha hanji ji jee ok okay okk okey k kk fine done right correct correctly sahi
  theek thik thek theekh hai he h hain achha accha acha good great sure confirm confirmed
  no nope nahi nahin nhi na nai not nothing none nil issue issues problem problems koi kuch sab all
  pata dont don't know idea skip pass next later hi hello hey namaste namaskar thanks thank you thankyou thx ty
  shukriya dhanyavaad dhanyawad bye morning afternoon evening night sir madam maam ma'am bhai please pls plz
  is it its it's that thats that's so to the a an and also bas abhi
`.split(/\s+/).filter(Boolean));

/** "ok", "haan sahi hai", "no issue", "thank you sir": a reply with nothing in it for the office. */
function isRoutine(text) {
  const t = String(text || '').toLowerCase().replace(/[^\p{L}\p{N}'\s]+/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return true;
  if (/\d/.test(t)) return false;
  const words = t.split(' ');
  if (words.length > 8) return false;
  return words.every((w) => ROUTINE_WORDS.has(w));
}

// a recorded value that only says "nothing": no hold-up, no impact, not reported
const NOTHING_VALUE = /^(none( reported)?|no (impact|issues?|problems?|hold-?ups?)( reported)?|not reported|no|nil|n\/a|skip(ped)?|nothing)$/i;

/** Did this record note something real (not the raw words of the answer, not "none reported")? */
function recordMatters(r) {
  if (!r) return false;
  if (r.category === 'checklist' || r.field === 'answer' || r.field === 'not_understood') return false; // the answer's own words
  if ((r.flags || []).includes('not_understood')) return false;
  const v = r.value;
  if (v === null || v === undefined || v === '') return false;
  if (typeof v === 'string' && NOTHING_VALUE.test(v.trim())) return false;
  // "yes" to the summary: the conversation is marked confirmed; the answer itself says nothing new
  if (r.field === 'engineer_confirmation' && /^confirmed/i.test(String(v))) return false;
  return true;
}

// how the chatbot handled the answer: these are always kept / never kept
const KEEP = new Set(['new_topic', 'related', 'questioned', 'explained', 'corrected', 'unresolved', 'forced']);
const DROP = new Set(['unclear', 'retry', 'again']);

/**
 * Is this answer important?
 * @param o.text     what the engineer said
 * @param o.records  what the turn recorded (facts, reasons, dates, verification notes …)
 * @param o.kind     how the chatbot handled it: new_topic | related | questioned | explained | corrected | unresolved
 *                   (kept) · unclear | retry | again (not kept) · answer (decided from the rest)
 * @param o.ai       the AI's reading of the reply ({ important, note }) when the AI read it
 * @param o.note     what the chatbot understood, as one line
 * @returns {{ important: boolean, note: string|null }}
 */
function judge({ text = '', records = [], kind = 'answer', ai = null, note = null } = {}) {
  const lines = (records || []).filter(recordMatters).map((r) => r.summary).filter(Boolean);
  const aiNote = ai && ai.important && ai.note ? String(ai.note) : null;
  const point = (aiNote || note || lines.join('; ') || null);
  const out = (important) => ({ important, note: important && point ? String(point).slice(0, 300) : null });
  if (KEEP.has(kind)) return out(true);
  if (DROP.has(kind)) return out(false);
  if ((records || []).some(recordMatters)) return out(true);
  if (/\d/.test(String(text))) return out(true); // a figure is never thrown away
  if (ai && typeof ai.important === 'boolean') return out(ai.important);
  return out(!isRoutine(text));
}

/** A message saved before the chatbot marked importance: judged from what is stored with it. */
function guess(m) {
  if (m.check && ['meaningless', 'unclear', 'unrelated', 'misheard_number'].includes(m.check.verdict)) return false;
  if (m.check && m.check.verdict === 'new_topic') return true;
  return !isRoutine(m.text);
}

const importantMsg = (m) => m.role === 'engineer' && (typeof m.important === 'boolean' ? m.important : guess(m));

// a question asked again after a routine / unclear reply: kept as the question itself, without the apology
const REASK = /^(Sorry, I could not understand "[^"]*"\.|Sorry, I could not process that answer\. Please say it again in a different way\.|Sorry, I didn'?t catch[^.?]*[.?]|I understand\. Coming back to my question —)\s*/;
const plain = (m) => (m && typeof m.toObject === 'function' ? m.toObject() : { ...m });

/**
 * The messages worth keeping: each important answer with the question it answered (the chatbot message just
 * before it), and chatbot messages marked important on their own. Order is kept; plain objects are returned.
 */
function keep(messages) {
  const list = (messages || []).filter((m) => m.role !== 'system');
  const out = new Map(); // index -> message to keep
  list.forEach((m, i) => {
    if (m.role === 'ai' && m.important === true) out.set(i, plain(m));
    if (!importantMsg(m)) return;
    out.set(i, plain(m));
    const q = list[i - 1];
    if (q && q.role === 'ai' && !out.has(i - 1)) {
      const asked = plain(q);
      const text = String(asked.text || '').replace(REASK, '');
      out.set(i - 1, text ? { ...asked, text } : asked);
    }
  });
  return [...out.keys()].sort((a, b) => a - b).map((i) => out.get(i));
}

/**
 * The conversation has ended: only the important messages stay. Returns how many were left out.
 * Call it before conv.save(); a conversation already compacted is left as it is.
 */
function compact(conv) {
  if (!conv || conv.compactedAt) return 0;
  const all = conv.messages || [];
  const kept = keep(all);
  const removed = all.length - kept.length;
  conv.messages = kept;
  conv.routineRemoved = (conv.routineRemoved || 0) + removed;
  conv.compactedAt = new Date();
  if (typeof conv.markModified === 'function') conv.markModified('messages');
  return removed;
}

/** The chat as text, important exchanges only (the daily record keeps this). */
const keptText = (messages) => keep(messages).map((m) => `${m.role === 'ai' ? 'Assistant' : 'Engineer'}: ${m.text}`).join('\n');

module.exports = { isRoutine, recordMatters, judge, guess, importantMsg, keep, compact, keptText };
