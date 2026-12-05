/**
 * Never ask the same question again and again.
 * If an answer is not understood, the engines ask again (once or twice). This guard is the last safety net:
 * when the same question would be sent a third time in a row, the item is noted as not reported
 * ("skip") and the conversation moves on.
 */
const core = (m) => String(m || '')
  .replace(/^((sorry,? i didn'?t catch (that|a \w+|the \w+)\.?|sorry, i could not process that answer\.[^.?]*[.?]|noted\.|okay\.|saved\.|updated\.|no problem[,.]?( i will mark that as not reported\.)?|i will mark that as not reported for now\.|let me note that as not reported and move on\.)\s*)+/gi, '')
  .replace(/\s+/g, ' ').trim().toLowerCase().slice(-160);

function guard(prev, r, skip) {
  if (!r || r.done || !r.state || typeof r.state !== 'object') return r;
  const q = core(r.message);
  const n = prev && prev._lastAsk === q ? (prev._askN || 1) + 1 : 1;
  if (n >= 3 && skip) {
    let r2 = null;
    try { r2 = skip({ ...r.state, _lastAsk: null, _askN: 0 }); } catch { r2 = null; }
    if (r2 && r2.state && core(r2.message) !== q) {
      r2.message = `Let me note that as not reported and move on. ${r2.message}`;
      if (!r2.done) { r2.state._lastAsk = core(r2.message); r2.state._askN = 1; }
      r2.skippedRepeat = true;
      return r2;
    }
  }
  r.state._lastAsk = q;
  r.state._askN = n;
  return r;
}

module.exports = { guard, core };
