/**
 * The chatbot's thinking on each answer. The questions stay the same; what changes is that an answer is understood
 * and judged before anything is noted down:
 *
 *  1. Does it answer the question at all? Gibberish, a greeting, "kuch bhi", or talk about something else is not
 *     noted down — the engineer is asked again (twice at most; after that the item is "Not reported").
 *     Rules catch the obvious cases; with an AI key the AI judges every answer against the question and the facts.
 *  2. Does it fit? (below)
 *
 * Questions the engineer's answer like an experienced project manager: an answer is not simply accepted when it
 * does not fit. The engineer is asked to confirm it or to give the reason ("why?"), and the reason is kept with the
 * figure — or the figure is corrected.
 *
 *  - Rule checks (always on): a % jump far beyond a normal day; piles with no rig working; rigs working but no pile;
 *    work done but no workers; manpower suddenly up or down by half; piles or concrete far above the usual day.
 *  - AI check (with an AI key; AI_REVIEW=off turns it off): reads the answer against the facts and flags a
 *    contradiction, an implausible figure or an answer that does not answer the question. The AI only asks — it never
 *    sets a figure, and its question may only use numbers that are already in the facts or the answer.
 *
 * At most one such question per activity / report section, and at most MAX_PER_CONVERSATION per conversation.
 */
const P = require('./planning');
const F = require('../config/formulas');
const X = require('./extractor');
const llm = require('./llm');

const MAX_PER_CONVERSATION = 4;
const MAX_CLARIFY = 2; // asked again at most twice for the same question, then "Not reported"
// the summary / read-back confirmations ("Correct?") take yes, no or a correction: not judged here
const CONFIRM_PHASES = /^(confirm|confirm2)$/;

/* ---------------- 1. does the answer say anything at all? ---------------- */
const FILLER = /^(hi+|hello+|hey+|hm+|hmm+|ok+|okay|k|test(ing)?|abc|xyz|asdf\w*|qwert\w*|kuch bhi|kuchh bhi|anything|whatever|blah|bla|lol|haha+|hehe+|kya|what|huh|\.+|\?+|-+|na na|pata nahi kya)$/i;
const VOWELS = /[aeiouy\u0900-\u097f]/i;
/**
 * Gibberish, a greeting or filler ("hmm", "kuch bhi", "asdfgh", "hello"): not an answer to anything.
 * Conservative: any real word (English, Hinglish or Hindi), number, yes / no / none / not sure passes.
 */
const ACK_ONLY = /^(ok+|okay|k|yes|yeah|yep|haan|han|ha|hanji|haan ji|ji|ji haan|theek hai|thik hai|theek|thik|accha|achha|acha|sahi|sahi hai|fine|done|right|hmm+|hm+)$/i;
// questions that need a reason: "ok" / "haan" / "theek hai" is not a reason
const REASON_PHASES = /^(q_reason|wi_reason|ck_detail|obs_detail|plan|slip_why)$/;
function meaningless(text, { phase = '' } = {}) {
  const x = String(text || '').trim().toLowerCase();
  if (!x) return true;
  if (REASON_PHASES.test(phase) && ACK_ONLY.test(x.replace(/[!.,?]+$/, '').replace(/\s+/g, ' '))) return true;
  if (/\d/.test(x)) return false;
  if (X.yesNo(x) !== null || X.isUnknown(x) || X.isNothing(x) || X.isNoChange(x) || X.isComplete(x) || /^(same|skip|none|nil|na)$/i.test(x)) return false;
  if (FILLER.test(x.replace(/[!.,?]+$/, ''))) return true;
  const tokens = x.replace(/[^a-z\u0900-\u097f\s]/gi, ' ').split(/\s+/).filter(Boolean);
  if (!tokens.length) return true; // only symbols
  // keyboard mash: long "words" with hardly any vowels, or the same letter again and again
  const mash = (t) => !/[\u0900-\u097f]/.test(t) && ((t.length >= 5 && (t.match(/[aeiou]/g) || []).length <= 1) || (t.length >= 4 && !/[aeiouy]/.test(t)) || /(.)\1{3,}/.test(t));
  return tokens.every((t) => mash(t) || FILLER.test(t) || (t.length <= 2 && !VOWELS.test(t)));
}

const nf = (v) => (Number.isFinite(Number(v)) ? Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 }) : String(v));
const sum = (arr) => arr.reduce((s, v) => s + (Number(v) || 0), 0);
const words = (t) => String(t || '').trim().split(/\s+/).filter(Boolean);
/** "yes", "no", "none", "not sure", "ok" … nothing to question. */
function shortReply(t) {
  const x = String(t || '').trim();
  if (x.length < 3) return true;
  return words(x).length <= 3 && (X.yesNo(x) !== null || X.isUnknown(x) || X.isNothing(x) || /^(ok|okay|theek|thik|done|same)\b/i.test(x));
}
/**
 * A real answer: three words or more, not filler or gibberish. The AI's doubt alone ("unclear", "not answered")
 * never sends such an answer back — the engineer may say it in his own way. The question engine still asks
 * again when the one thing the question needs (a figure, a date) is missing.
 */
function realAnswer(text) {
  return !meaningless(text) && words(text).length >= 3;
}
const asked = (state) => (Array.isArray(state?._challenged) ? state._challenged : []);
const budgetLeft = (state, key) => asked(state).length < MAX_PER_CONVERSATION && !asked(state).includes(key);

const floorOf = (w) => w.floor || '';
const placeOf = (w) => [w.building, floorOf(w)].filter(Boolean).join(', ');
const labelOf = (w) => `${w.activity}${floorOf(w) ? ` (${floorOf(w)})` : ''}`;
const isQty = (w) => w.measure === 'quantity' || (w.measure !== 'percent' && Number(w.quantity) > 0 && w.unit && !/%/.test(w.unit));

/* ======================================================================
 * Work questions (activities)
 * ==================================================================== */
function workFacts(w, pu, ctx) {
  const today = P.dayKey(ctx.now);
  const last = w.progressUpdatedAt || w.lastUpdateAt ? P.dayKey(w.progressUpdatedAt || w.lastUpdateAt) : null;
  const unit = w.unit || '';
  const out = [`Today: ${today}.`, `Activity: ${w.activity}${placeOf(w) ? ` at ${placeOf(w)}` : ''}.`];
  if (isQty(w)) {
    out.push(`Measured in ${unit}. Total scope ${nf(w.quantity)} ${unit}. Done before today: ${nf(Number(w.completedQuantity) || 0)} ${unit}${last ? ` (last update ${last})` : ''}.`);
    if (Number(w.dailyTarget) > 0) out.push(`Daily target: ${nf(w.dailyTarget)} ${unit}.`);
  } else {
    out.push(`Measured in % complete. Last recorded: ${nf(Number(w.progress) || 0)}%${last ? ` on ${last}` : ''}.`);
  }
  const planned = P.plannedToDate(w, today, ctx.workingDays);
  if (planned != null) out.push(`Planned by today: ${nf(planned)}${isQty(w) ? ` ${unit}` : '%'}.`);
  if (pu?.delayReason) out.push(`Reason given earlier in this conversation: ${pu.delayReason}.`);
  // what the engineer said in earlier conversations: the AI can hold the answer against it
  const pr = (ctx.promises || {})[String(w._id)] || {};
  if (pr.finish) out.push(`In an earlier conversation (${P.dayKey(pr.finish.saidAt)}) the engineer said it would be complete by ${P.dayKey(pr.finish.date)}${pr.finish.moves ? `; that date had already moved ${pr.finish.moves} time(s) before` : ''}.`);
  if (pr.recovery) out.push(`In an earlier conversation (${P.dayKey(pr.recovery.saidAt)}) the engineer said the backlog would be recovered by ${P.dayKey(pr.recovery.date)}.`);
  if (pr.tomorrow) out.push(`On ${pr.tomorrow.saidDay} the engineer promised ${nf(pr.tomorrow.value)} ${unit} for the next working day.`);
  if (w.lastDelayReason && w.lastDelayReason !== pu?.delayReason) out.push(`Most recent delay reason on record: ${w.lastDelayReason}.`);
  return out;
}
function understoodWork(w, pu) {
  if (!pu) return '';
  if (!isQty(w) && pu.currentPercent != null) return `${pu.currentPercent}% complete now`;
  if (isQty(w) && pu.todayQuantity != null) return `${pu.todayQuantity} ${w.unit || ''} done today`;
  return '';
}

/**
 * The answer to a work question, before it is applied. Returns { key, source, code, followUp, value } when the
 * engineer should be asked to confirm or explain; null when it fits.
 */
async function checkWork({ before, after, ctx, answer, expected = '' }) {
  if (!before || !['agenda', 'confirm'].includes(before.mode)) return null;
  // 1. no answer at all: ask again (nothing is noted down — not even as a "correction" to the summary)
  if (meaningless(answer, { phase: before.phase })) return { kind: 'clarify', source: 'rule', code: 'meaningless', followUp: '' };
  if (CONFIRM_PHASES.test(String(before.phase || ''))) return null;
  // a correction of the figure given just before ("sorry, I wanted to say 678"): taken by the engine as such
  if ((after?.records || []).some((r) => r.field === 'quantity_correction')) return null;
  // the engine could use the answer (it did not ask the same question again): the AI's doubt alone does not undo that
  const took = !(after?.state && after.state.idx === before.idx && after.state.phase === before.phase && after.state.mode === before.mode && /^Sorry, I didn't catch/.test(String(after.message || ''))); // "yes" / a correction to the summary
  if (shortReply(answer) || X.isComplete(answer) || X.isUnknown(answer)) return null;
  // "no area vacant, how can we do PCC?" to a progress / plan question: the reason is the answer (noted as such)
  if (/^(q_progress|wi_progress|q_tomorrow)$/.test(String(before.phase || '')) && X.explainsNoWork(answer)) return null;
  // "when we get the area, piling first, then PCC" to "by when?": what the date depends on is the answer
  if (expected === 'date' && !X.extractDate(answer, new Date(ctx.now)) && X.givesDependency(answer)) return null;
  const id = before.cur ? String(before.cur) : null;
  const w = id && (ctx.workItems || []).find((x) => String(x._id) === id);
  const pu = w ? after?.state?.pu?.[id] || null : null;
  const key = w ? `w:${id}` : `q:${before.phase}:${before.idx}`;
  if (!w) {
    // a question that is not about one activity (a follow-up item, a check, tomorrow's plan): only "is it an answer?"
    const r = await llm.reviewAnswer({ question: before.lastQuestion, answer, facts: [`Today: ${P.dayKey(ctx.now)}.`], expected });
    if (r && ['unclear', 'not_answered'].includes(r.verdict) && !(took && realAnswer(answer))) return { kind: 'clarify', source: 'ai', code: r.verdict, followUp: r.followUp, understood: r.understood };
    return r ? { kind: 'ok', understood: r.understood, source: 'ai' } : null;
  }
  if (!budgetLeft(before, key)) {
    const r = await llm.reviewAnswer({ question: before.lastQuestion, answer, facts: workFacts(w, pu, ctx), understood: understoodWork(w, pu), expected });
    if (r && ['unclear', 'not_answered'].includes(r.verdict) && !(took && realAnswer(answer))) return { kind: 'clarify', source: 'ai', code: r.verdict, followUp: r.followUp, understood: r.understood };
    return r ? { kind: 'ok', understood: r.understood, source: 'ai' } : null;
  }

  // rule: a % jump far beyond a normal day's work
  if (/progress/.test(before.phase) && pu?.currentPercent != null && !isQty(w)) {
    const prev = Number(w.progress) || 0;
    const now = Number(pu.currentPercent);
    const last = w.progressUpdatedAt ? P.dayKey(w.progressUpdatedAt) : null;
    const days = last ? Math.max(1, F.daysBetween(last, P.dayKey(ctx.now))) : 1;
    const jump = now - prev;
    if (jump >= 30 && jump > 20 * days) {
      return {
        kind: 'challenge', key, source: 'rule', code: 'jump', value: now,
        followUp: `${labelOf(w)} went from ${nf(prev)}% to ${nf(now)}% ${days === 1 ? 'in one day' : `in ${days} days`}. That is much more than a normal day's work — is ${nf(now)}% correct? If yes, what made it possible (more workers, or work done earlier but not reported)?`,
      };
    }
  }

  // AI: is it an answer, and does it make sense against the facts?
  const r = await llm.reviewAnswer({ question: before.lastQuestion, answer, facts: workFacts(w, pu, ctx), understood: understoodWork(w, pu), expected });
  if (!r) return null;
  if (['unclear', 'not_answered'].includes(r.verdict)) return took && realAnswer(answer) ? { kind: 'ok', understood: r.understood, source: 'ai' } : { kind: 'clarify', source: 'ai', code: r.verdict, followUp: r.followUp, understood: r.understood };
  if (r.verdict === 'ok') return { kind: 'ok', understood: r.understood, source: 'ai' };
  return { kind: 'challenge', key, source: 'ai', code: r.verdict, issue: r.issue, followUp: r.followUp, understood: r.understood, value: pu?.currentPercent ?? pu?.todayQuantity ?? null };
}

/* ======================================================================
 * Daily site report (sections)
 * ==================================================================== */
const concreteM3 = (items) => (Array.isArray(items) ? sum(items.map((c) => c.qty_m3)) : null);
const labourTotal = (l) => (l && typeof l === 'object' ? sum(Object.values(l)) : null);
function recent(ctx, pick, n = 7) {
  const vals = [...(ctx.prevRecords || [])].reverse().map(pick).filter((v) => v != null && v > 0).slice(0, n);
  return vals.length >= 3 ? sum(vals) / vals.length : null;
}
function yesterday(ctx) {
  // an engineer of one kind of work (an MEP engineer's crew is not the civil labour) is compared with their own reports only
  const ownOnly = ctx.profile && !ctx.profile.all;
  const recs = [...(ctx.ownRecords?.length || ownOnly ? ctx.ownRecords || [] : ctx.prevRecords || [])].reverse();
  const lab = recs.find((r) => r.labour && typeof r.labour === 'object' && Object.keys(r.labour).length);
  return { labour: lab ? labourTotal(lab.labour) : null, labourDate: lab?.date || null };
}

/** Rule checks for the section about to be read back (d = what was understood, rec = today's sections so far). */
function reportRule(key, d, rec, ctx) {
  if (key === 'piling') {
    const piles = d.piles_today;
    const rigs = d.rigs_working;
    if (piles > 0 && rigs === 0) return { code: 'piles_without_rig', followUp: `You said ${nf(piles)} piles today but no rig was working. How were the piles done — or is one of the figures wrong?` };
    if (rigs > 0 && piles === 0) return { code: 'rigs_without_piles', followUp: `${nf(rigs)} rig${rigs === 1 ? ' was' : 's were'} working but no pile was completed today. What held the piling up?` };
    const avg = recent(ctx, (r) => r.piles_today);
    if (piles >= 5 && avg && piles > 2.5 * avg) return { code: 'piles_far_above', followUp: `${nf(piles)} piles today is much more than your usual ${nf(Math.round(avg))} a day. Is ${nf(piles)} correct? What made it possible?` };
  }
  if (key === 'concrete') {
    const m3 = concreteM3(d.items);
    const avg = recent(ctx, (r) => concreteM3(r.concrete));
    if (m3 >= 50 && avg && m3 > 3 * avg) return { code: 'concrete_far_above', followUp: `${nf(m3)} m³ of concrete today is much more than your usual ${nf(Math.round(avg))} m³ a day. Is ${nf(m3)} m³ correct? Which pour was it?` };
  }
  if (key === 'labour' && d.trades && typeof d.trades === 'object') {
    const total = labourTotal(d.trades);
    const work = [rec.piles_today > 0 ? `${nf(rec.piles_today)} piles` : null, concreteM3(rec.concrete) > 0 ? `${nf(concreteM3(rec.concrete))} m³ of concrete` : null].filter(Boolean);
    if (total === 0 && work.length) return { code: 'work_without_workers', followUp: `No workers on site, but ${work.join(' and ')} ${work.length > 1 ? 'were' : 'was'} done today. Who did the work — or is the manpower figure missing?` };
    const y = yesterday(ctx);
    if (total > 0 && y.labour >= 20 && Math.abs(total - y.labour) / y.labour >= 0.5) {
      return { code: total < y.labour ? 'manpower_drop' : 'manpower_jump', followUp: `Manpower is ${nf(total)} today against ${nf(y.labour)} on the last report. Why the big ${total < y.labour ? 'drop' : 'increase'}?` };
    }
  }
  return null;
}
function reportFacts(key, rec, ctx) {
  const y = yesterday(ctx);
  const out = [`Today: ${ctx.today}. Building: ${ctx.building?.name || ''}.`, `Section being answered: ${key}.`];
  if (rec.piles_today != null) out.push(`Piles today (already confirmed): ${rec.piles_today}; rigs working: ${rec.rigs_working ?? 'not reported'}.`);
  if (Array.isArray(rec.concrete)) out.push(`Concrete today (already confirmed): ${concreteM3(rec.concrete)} m³.`);
  if (rec.labour) out.push(`Workers today (already confirmed): ${labourTotal(rec.labour)}.`);
  if (y.labour != null) out.push(`Workers on the last report (${y.labourDate}): ${y.labour}.`);
  const avgP = recent(ctx, (r) => r.piles_today);
  if (avgP) out.push(`Usual piles a day recently: about ${Math.round(avgP)}.`);
  return out;
}

/**
 * The daily report just reached the read-back of a section ("… Correct?"). Returns { key, source, code, followUp }
 * when the figures should be confirmed or explained first; null when they fit.
 */
async function checkReport({ before, after, ctx, answer }) {
  const was = before?.cur;
  const answering = was && was.step !== 'confirm' && before.mode === 'checklist'; // a section question, not a read-back
  // 1. no answer at all: ask again (nothing is noted down)
  if (answering && meaningless(answer, { phase: was.step })) return { kind: 'clarify', source: 'rule', code: 'meaningless', followUp: '' };
  const cur = after?.state?.cur;
  const atReadback = cur && cur.step === 'confirm' && !after.done && !(was && was.key === cur.key && was.step === 'confirm');
  const key = atReadback ? `r:${cur.key}` : null;
  // 2. figures that do not fit, by rule (at the read-back of a section)
  if (atReadback && budgetLeft(before, key)) {
    const rule = reportRule(cur.key, cur.draft || {}, after.state.record || {}, ctx);
    if (rule) return { kind: 'challenge', key, source: 'rule', ...rule };
  }
  if (!answering || shortReply(answer)) return null;
  // 3. the AI's thinking: an answer to the question? does it fit?
  const r = await llm.reviewAnswer({ question: before?.lastQuestion, answer, facts: reportFacts(was.key, after?.state?.record || {}, ctx), understood: atReadback ? String(after.message || '').replace(/^(Saved\.|Updated\.)\s*/, '') : '' });
  if (!r) return null;
  if (['unclear', 'not_answered'].includes(r.verdict)) return realAnswer(answer) ? { kind: 'ok', understood: r.understood, source: 'ai' } : { kind: 'clarify', source: 'ai', code: r.verdict, followUp: r.followUp, understood: r.understood };
  if (r.verdict !== 'ok' && atReadback && budgetLeft(before, key)) return { kind: 'challenge', key, source: 'ai', code: r.verdict, issue: r.issue, followUp: r.followUp, understood: r.understood };
  return { kind: 'ok', understood: r.understood, source: 'ai' };
}

/* ======================================================================
 * The engineer's reply to such a question
 * ==================================================================== */
/**
 * explain: keep the figure, with the engineer's reason; correct: the reply carries the right figure;
 * redo: "no, that is wrong" without a figure — ask the original question again.
 */
function resolve(reply) {
  const x = String(reply || '').trim();
  const no = /^\s*(no|nahi|nahin|nope|galat|wrong|not correct|sahi nahi|incorrect)\b/i.test(x);
  const hasNumber = /\d/.test(x);
  if (no && hasNumber) return 'correct';
  if (no) return 'redo';
  // a short reply that is just a new figure ("40%", "12 piles")
  if (hasNumber && X.yesNo(x) !== true && words(x).length <= 4) return 'correct';
  return 'explain';
}

/** "no, 2 rigs working" → "2 rigs working": the correction without the "no" (which would read as "no piles"). */
const correctionOf = (reply) => String(reply || '').replace(/^\s*(no|nahi|nahin|nope|galat|wrong|not correct|sahi nahi|incorrect)\b[\s,.:;!-]*(it is|it's|hai|tha|thi)?\s*/i, '').trim() || String(reply || '');

module.exports = { checkWork, checkReport, resolve, correctionOf, meaningless, realAnswer, MAX_CLARIFY, MAX_PER_CONVERSATION, _reportRule: reportRule, _shortReply: shortReply };
