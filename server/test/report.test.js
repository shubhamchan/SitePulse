/**
 * Builds the 7-slide .pptx from an engine-run conversation (no database needed).
 * Output: reports/test-report.pptx (and test-report-multi.pptx)
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('../src/services/questionEngine');
const { buildReport } = require('../src/services/reportService');
const P = require('../src/services/planning');

const NOW = new Date('2026-11-24T13:00:00.000Z');

function simulate(workItems, answers) {
  const c = { scope: 'engineer', now: NOW, workingDays: [1, 2, 3, 4, 5, 6], checksMode: 'combined', project: { _id: 'p1', name: 'Building Construction Project' }, engineer: { _id: 'e1', name: 'Amit Kumar' }, workItems, milestones: [], openItems: [], lastUpdates: {} };
  let { state, message } = engine.start(c);
  const messages = [{ role: 'ai', text: message, at: NOW }];
  const records = []; const pus = {}; const items = [];
  for (const a of answers) {
    messages.push({ role: 'engineer', text: a, at: NOW, via: 'app' });
    const out = engine.reply(state, c, a);
    records.push(...out.records.map((r) => ({ ...r, answer: a })));
    for (const op of out.ops) {
      if (op.op === 'upsertProgressUpdate') pus[op.activity] = { ...op.data, activity: op.activity };
      if (op.op === 'createOpenItem') items.push({ _id: `o${items.length}`, status: 'open', ...op.data });
      if (op.op === 'updateWorkItem') Object.assign(workItems.find((w) => String(w._id) === op.id), op.set);
    }
    state = out.state;
    messages.push({ role: 'ai', text: out.message, at: NOW });
    if (out.done) break;
  }
  assert.equal(state.mode, 'done');
  return {
    project: { _id: 'p1', name: 'Building Construction Project', location: 'Pune', client: 'ABC Developers' }, engineer: { _id: 'e1', name: 'Amit Kumar' },
    conversation: { _id: 'c1', channel: 'chat', messages, summary: state.summary, createdAt: NOW, completedAt: NOW },
    records, progressUpdates: Object.values(pus), activities: workItems, actionItems: items, closedItems: [], milestones: [],
    workingDays: [1, 2, 3, 4, 5, 6], reportDate: P.dayKey(NOW),
  };
}

test('7-slide report for the pile installation conversation', async () => {
  const data = simulate([{ _id: 'w1', activity: 'Pile Installation', measure: 'quantity', quantity: 1216, unit: 'piles', completedQuantity: 450, dailyTarget: 20, status: 'in_progress', plannedStart: new Date('2026-10-21T00:00:00Z'), plannedDate: new Date('2027-01-31T00:00:00Z'), lastUpdateAt: new Date('2026-11-23T12:00:00Z') }],
    ['Today, we completed 15 piles.', 'One rig machine was under maintenance.', 'No, still under repair', 'tomorrow', 'Ravi from the plant team', '5 Dec', '20 piles.', 'No', 'yes']);
  const { data: buf, summary } = await buildReport(data);
  const file = path.join(__dirname, '..', 'reports', 'test-report.pptx');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(new Uint8Array(buf)));
  assert.ok(fs.statSync(file).size > 30000);
  assert.equal(summary.target, 20);
  assert.equal(summary.actual, 15);
  assert.equal(summary.shortfall, 5);
});

test('report with several activities (quantity + percent)', async () => {
  const data = simulate([
    { _id: 'w1', activity: 'Pile Installation', measure: 'quantity', quantity: 1216, unit: 'piles', completedQuantity: 450, dailyTarget: 20, status: 'in_progress', lastUpdateAt: new Date('2026-11-23T12:00:00Z') },
    { _id: 'w2', activity: 'Pile Cap Excavation', measure: 'quantity', quantity: 300, unit: 'cum', completedQuantity: 120, dailyTarget: 15, status: 'in_progress', lastUpdateAt: new Date('2026-11-23T12:00:00Z') },
    { _id: 'w3', activity: 'Site Office Finishing', measure: 'percent', progress: 40, status: 'in_progress', plannedStart: new Date('2026-11-01T00:00:00Z'), plannedDate: new Date('2026-12-10T00:00:00Z') },
  ], ['22 piles today', '20', '10', 'labour shortage', '4', 'tomorrow', '15', '55%', 'no', 'yes', 'no', 'yes']);
  const { data: buf, summary } = await buildReport(data);
  fs.writeFileSync(path.join(__dirname, '..', 'reports', 'test-report-multi.pptx'), Buffer.from(new Uint8Array(buf)));
  assert.equal(summary.activities, 3);
});
