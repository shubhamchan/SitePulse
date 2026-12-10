/**
 * Only the important part of an AI conversation is kept: the chatbot judges each answer (figures, reasons,
 * problems, dates, corrections, safety: important · greetings, "ok", read-back "yes", "no issue", unclear: routine),
 * and when the conversation ends only the important answers stay, each with the question it answered — in the
 * database and in the PowerPoint.
 */
const test = require('node:test');
const assert = require('node:assert');
const I = require('../src/services/importance');
const { buildReport, qaPairs } = require('../src/services/reportService');

for (const k of ['ANTHROPIC_API_KEY', 'PERPLEXITY_API_KEY', 'GEMINI_API_KEY', 'GROQ_API_KEY']) delete process.env[k];

test('routine replies: greetings, ok, yes / no, no issue, thanks — in English and Hinglish', () => {
  for (const t of ['ok', 'Okay.', 'yes', 'Haan ji', 'haan sahi hai', 'theek hai sir', 'No', 'nahi', 'no issue', 'koi problem nahi', 'all good', 'thank you sir', 'Good morning', 'not sure', 'pata nahi', '']) {
    assert.equal(I.isRoutine(t), true, t);
  }
  for (const t of ['15 piles', '0', 'rig not working', 'Yes, it is operational.', 'labour kam aaye', 'cement short', 'same as yesterday', 'tomorrow', 'shuttering material not arrived']) {
    assert.equal(I.isRoutine(t), false, t);
  }
});

test('the judgement of one answer: what it recorded, how the chatbot handled it, and the AI\'s reading', () => {
  // a recorded figure is important, with its line as the note
  let j = I.judge({ text: 'Today, we completed 15 piles.', records: [{ field: 'daily_quantity', value: 15, summary: 'Pile Installation: 15 piles today' }] });
  assert.deepEqual(j, { important: true, note: 'Pile Installation: 15 piles today' });
  // "no" to "any other issue?": recorded as "no issue reported" — routine
  j = I.judge({ text: 'No', records: [{ field: 'check', value: 'no issue reported', summary: 'Other issues: no issue reported' }] });
  assert.deepEqual(j, { important: false, note: null });
  // "no" to "is the rig working?" records the breakdown — important even though the reply is one word
  assert.equal(I.judge({ text: 'no', records: [{ field: 'equipment_status', value: 'Rig: not operational', summary: 'Rig: not operational yet' }] }).important, true);
  // the daily report's own copy of the words does not count; a figure does
  assert.equal(I.judge({ text: 'yes', records: [{ category: 'checklist', field: 'piling', value: 'yes' }] }).important, false);
  assert.equal(I.judge({ text: '12', records: [{ category: 'checklist', field: 'piling', value: '12' }] }).important, true);
  // how the chatbot handled it decides first
  assert.equal(I.judge({ text: 'ok', kind: 'new_topic' }).important, true, 'a safety matter is always kept');
  assert.equal(I.judge({ text: 'ok', kind: 'related' }).important, true);
  assert.equal(I.judge({ text: 'asdf qwer', kind: 'unclear' }).important, false);
  assert.equal(I.judge({ text: '15', kind: 'retry' }).important, false, 'not understood: marked not reported, not kept');
  // the AI's reading of a reply without a figure
  j = I.judge({ text: 'kal client visit hai, drawing leke aayenge', ai: { important: true, note: 'Client visit tomorrow; drawings will come' } });
  assert.deepEqual(j, { important: true, note: 'Client visit tomorrow; drawings will come' });
  assert.equal(I.judge({ text: 'bas sab badhiya chal raha hai sir', ai: { important: false, note: null } }).important, false);
  // a figure is never thrown away, whatever the AI said
  assert.equal(I.judge({ text: '20 log aaye', ai: { important: false } }).important, true);
});

const conv = () => ({
  messages: [
    { role: 'ai', text: 'Good morning. How many piles were completed today?' },
    { role: 'engineer', text: 'hello sir', important: false },
    { role: 'ai', text: 'Sorry, I could not understand "hello sir". How many piles were completed today?' },
    { role: 'engineer', text: '15 piles', important: true, note: 'Piles: 15 today' },
    { role: 'ai', text: 'Why were only 15 piles completed?' },
    { role: 'engineer', text: 'rig under maintenance', important: true },
    { role: 'ai', text: 'Any other issue at site?' },
    { role: 'engineer', text: 'no', important: false },
    { role: 'ai', text: 'Here is the summary … Is that correct?' },
    { role: 'engineer', text: 'yes', important: false },
    { role: 'ai', text: 'Thank you, the project office has received your update.' },
  ],
});

test('when the conversation ends only the important answers stay, each with the question it answered', () => {
  const c = conv();
  const removed = I.compact(c);
  assert.equal(removed, 7);
  assert.deepEqual(c.messages.map((m) => m.text), [
    'How many piles were completed today?', '15 piles', // asked again after "hello sir": kept without the apology
    'Why were only 15 piles completed?', 'rig under maintenance',
  ]);
  assert.equal(c.routineRemoved, 7);
  assert.ok(c.compactedAt);
  assert.equal(I.compact(c), 0, 'done once');
  // messages saved before the chatbot judged them: read from what is stored with them
  const old = I.keep([
    { role: 'ai', text: 'How much excavation today?' }, { role: 'engineer', text: 'abc', check: { verdict: 'meaningless' } },
    { role: 'ai', text: 'Sorry? How much excavation today?' }, { role: 'engineer', text: '40 cum' },
    { role: 'ai', text: 'Correct?' }, { role: 'engineer', text: 'Yes.' },
  ]);
  assert.deepEqual(old.map((m) => m.text), ['Sorry? How much excavation today?', '40 cum']);
  assert.equal(I.keptText(conv().messages), 'Assistant: How many piles were completed today?\nEngineer: 15 piles\nAssistant: Why were only 15 piles completed?\nEngineer: rig under maintenance');
});

test('the PowerPoint holds the important points only: no routine replies, no full transcript', async () => {
  const NOW = new Date('2026-11-24T13:00:00.000Z');
  const c = { _id: 'c1', channel: 'chat', createdAt: NOW, completedAt: NOW, summary: ['Pile Installation: 15 piles today', 'Pile Installation reason: rig under maintenance'], messages: conv().messages.map((m) => ({ ...m, at: NOW })) };
  c.messages[1].text = 'ok sir thank you very much'; // routine: must not reach the slides
  assert.deepEqual(qaPairs(c).map((p) => p.a), ['15 piles', 'rig under maintenance']);
  const { data } = await buildReport({
    project: { _id: 'p1', name: 'Building Construction Project' }, engineer: { _id: 'e1', name: 'Amit Kumar' }, conversation: c,
    records: [], progressUpdates: [], activities: [], actionItems: [], closedItems: [], milestones: [], workingDays: [1, 2, 3, 4, 5, 6], reportDate: '2026-11-24',
  });
  const zip = await require('jszip').loadAsync(data);
  const slides = Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f));
  const text = (await Promise.all(slides.map((f) => zip.file(f).async('string')))).join('\n').replace(/<[^>]+>/g, ' ');
  assert.match(text, /Important points from the conversation/);
  assert.match(text, /rig under maintenance/);
  assert.doesNotMatch(text, /ok sir thank you very much/);
  assert.doesNotMatch(text, /Any other issue at site\?/);
  assert.doesNotMatch(text, /Appendix|conversation transcript/);
});

test('the AI says whether a reply is important, with a one-line note that never adds a figure', async () => {
  const llm = require('../src/services/llm');
  process.env.GEMINI_API_KEY = 'test-key';
  const realFetch = global.fetch;
  let reply = null;
  let prompt = '';
  global.fetch = async (url, opts) => {
    if (!String(url).includes('generativelanguage.googleapis.com')) return realFetch(url, opts);
    prompt = JSON.parse(opts.body).messages[0].content;
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }), { status: 200 });
  };
  try {
    reply = { meaning: 'The client is visiting tomorrow.', kind: 'related', clarify: 'Noted. How much was done today?', fixes: [], important: true, note: 'Client visit tomorrow' };
    let r = await llm.interpretAnswer({ question: 'How much was done today?', answer: 'kal client visit hai', expected: 'quantity' });
    assert.match(prompt, /"important": true when the reply tells the project office something it needs to know/);
    assert.equal(r.important, true);
    assert.equal(r.note, 'Client visit tomorrow');
    reply = { meaning: 'Okay.', kind: 'answer', fixes: [], important: false, note: '' };
    r = await llm.interpretAnswer({ question: 'Is that correct?', answer: 'haan theek hai', expected: 'confirm' });
    assert.equal(r.important, false);
    assert.equal(r.note, null);
    // a note with a figure the engineer did not say is dropped (the answer is still important)
    reply = { meaning: 'Fewer workers came.', kind: 'related', fixes: [], important: true, note: 'Only 12 workers came' };
    r = await llm.interpretAnswer({ question: 'How much was done today?', answer: 'labour kam aaye', expected: 'quantity' });
    assert.equal(r.important, true);
    assert.equal(r.note, null);
  } finally {
    global.fetch = realFetch;
    delete process.env.GEMINI_API_KEY;
  }
});
