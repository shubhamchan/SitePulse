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

test('activity progress floor by floor: every activity says its floor, floors in order, a heading per floor', async () => {
  const { activityRows, placesLabel } = require('../src/services/reportService');
  const act = (id, activity, floor, extra = {}) => ({ _id: id, activity, building: 'Hospital 1A', floor, measure: 'quantity', quantity: 40, unit: 'cum', completedQuantity: 10, dailyTarget: 5, status: 'in_progress', ...extra });
  const activities = [
    act('w1', 'Column concreting', '2nd Floor'),
    act('w2', 'Column concreting', 'Basement'),
    { _id: 'w3', activity: 'Brickwork', building: 'Hospital 1A', floor: '1st Floor', measure: 'percent', progress: 30, status: 'in_progress' },
    act('w4', 'Slab casting', 'Terrace'),
    act('w5', 'Column concreting', 'Ground Floor'),
  ];
  const data = {
    project: { _id: 'p1', name: 'City Hospital' }, engineer: { _id: 'e1', name: 'Anil Kumar' },
    conversation: { _id: 'c1', channel: 'chat', messages: [], summary: [], createdAt: NOW, completedAt: NOW },
    records: [], progressUpdates: [{ activity: 'w1', cumulativeQuantity: 14, previousQuantity: 10, todayQuantity: 4, plannedTarget: 5, shortfall: 1 }],
    activities, actionItems: [], closedItems: [], milestones: [], workingDays: [1, 2, 3, 4, 5, 6], reportDate: P.dayKey(NOW),
  };
  const rows = activityRows(data);
  assert.deepEqual(rows.map((r) => r.name), ['Column concreting (Basement)', 'Column concreting (Ground Floor)', 'Brickwork (1st Floor)', 'Column concreting (2nd Floor)', 'Slab casting (Terrace)']);
  assert.equal(placesLabel(rows), '5 activities · Hospital 1A: Basement – Terrace (5 floors)');
  assert.equal(placesLabel(rows.slice(0, 2)), '2 activities · Hospital 1A: Basement, Ground Floor');

  const { data: buf } = await buildReport(data);
  fs.writeFileSync(path.join(__dirname, '..', 'reports', 'test-report-floors.pptx'), Buffer.from(new Uint8Array(buf)));
  const zip = await require('jszip').loadAsync(buf);
  const slides = Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f)).sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
  const texts = await Promise.all(slides.map(async (f) => (await zip.file(f).async('string')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')));
  const progress = texts.find((t) => /Activity progress: planned vs actual/.test(t));
  // one heading per floor, in floor order, each activity under its floor
  const order = ['Basement · 1 activity', 'Ground Floor · 1 activity', '1st Floor · 1 activity', '2nd Floor · 1 activity', 'Terrace · 1 activity'].map((h) => progress.indexOf(h));
  assert.ok(order.every((i) => i >= 0), progress);
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  // the other slides name the floor with the activity
  assert.ok(texts.some((t) => /Column concreting \(2nd Floor\)/.test(t)));
  assert.match(texts[0], /5 activities · Hospital 1A: Basement – Terrace \(5 floors\)/);
});

test('many floors: the report shows one grid, activities down and floors across', () => {
  const { floorMatrix } = require('../src/services/reportService');
  const rows = [];
  for (const place of ['1st Floor', '2nd Floor', '3rd Floor']) for (const activity of ['Brickwork', 'Internal plastering']) rows.push({ activity, place, percent: 10 });
  const m = floorMatrix(rows);
  assert.deepEqual(m.places, ['1st Floor', '2nd Floor', '3rd Floor']);
  assert.deepEqual(m.acts, ['Brickwork', 'Internal plastering']);
  assert.equal(m.cell('Brickwork', '2nd Floor').percent, 10);
  assert.equal(m.cell('Waterproofing', '2nd Floor'), null);
  // one floor: the usual list
  assert.equal(floorMatrix(rows.filter((r) => r.place === '1st Floor')), null);
});
