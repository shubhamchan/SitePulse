/**
 * Daily progress report (.pptx) for one completed AI-engineer conversation.
 *
 *   1 Project information        5 Delay analysis
 *   2 Executive summary          6 Recovery and action plan
 *   3 Activity progress          7 Conclusion
 *   4 Engineer communication     Appendix: full conversation transcript
 *
 * buildReport(data) is pure: every number comes from `data` (database records collected by
 * reportJob). Nothing is invented; forecasts are labelled as the engineer's.
 * Returns { data: ArrayBuffer, summary }.
 */
const PptxGenJS = require('pptxgenjs');
const P = require('./planning');

const TZ = () => process.env.APP_TIMEZONE || 'Asia/Kolkata';
const C = {
  ink: '1F2328', dark: '23272B', grey: '5B6770', muted: '8A949C', light: 'F2F4F6', line: 'DDE1E5', white: 'FFFFFF',
  orange: 'E8731A', orangeLight: 'FCE9DA', green: '1E7F4F', greenLight: 'E3F2EA', amber: 'A86A00', amberLight: 'FBF0D9',
  red: 'C2362F', redLight: 'FBE4E2', bar: 'B4BCC4',
};
const FONT_H = 'Arial';
const FONT_B = 'Calibri';

const n = (v, d = 1) => (v === null || v === undefined || Number.isNaN(Number(v)) ? '—' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: d }));
const withUnit = (v, unit) => (v === null || v === undefined ? '—' : unit === '%' ? `${n(v)}%` : `${n(v)} ${unit || ''}`.trim());
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: TZ() }) : '—');
const fmtShort = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: TZ() }) : '—');
const fmtTime = (d) => (d ? new Date(d).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: TZ() }) : '');
const clip = (s, max) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const chunk = (arr, size) => arr.reduce((acc, x, i) => (i % size ? acc[acc.length - 1].push(x) : acc.push([x]), acc), []);

/* ------------------------------------------------------------------ */
/* Data shaping                                                        */
/* ------------------------------------------------------------------ */
function activityRows(data) {
  const byAct = Object.fromEntries((data.progressUpdates || []).map((u) => [String(u.activity), u]));
  return (data.activities || []).map((a) => {
    const u = byAct[String(a._id)];
    const qty = P.isQuantity(a);
    const unit = qty ? a.unit || 'units' : '%';
    const total = qty ? Number(a.quantity) : 100;
    const current = u ? (qty ? u.cumulativeQuantity : u.currentPercent) : qty ? Number(a.completedQuantity) || 0 : Number(a.progress) || 0;
    const previous = u ? (qty ? u.previousQuantity : u.previousPercent) : null;
    const today = u ? (qty ? u.todayQuantity : current != null && previous != null ? Math.round((current - previous) * 10) / 10 : null) : null;
    const sched = P.scheduleStatus(qty ? { ...a, completedQuantity: current } : { ...a, progress: current }, data.reportDate, data.workingDays);
    const planned = u && u.plannedToDate != null ? u.plannedToDate : sched.planned;
    const variance = planned != null && current != null ? Math.round((current - planned) * 10) / 10 : null;
    const target = u ? u.plannedTarget : null;
    const shortfall = u && u.shortfall != null ? u.shortfall : target != null && today != null ? target - today : null;
    const percent = qty ? Math.round(((current || 0) / total) * 1000) / 10 : current || 0;
    const done = percent >= 100 || a.status === 'completed';
    let status = 'On track';
    let tone = 'green';
    if (!u) { status = 'No update in this call'; tone = 'grey'; }
    if (done) { status = 'Completed'; tone = 'green'; } else if (u && sched.behind) { status = 'Behind plan'; tone = 'red'; } else if (u && shortfall != null && shortfall > 0) { status = 'Below today\'s target'; tone = 'amber'; }
    return {
      id: String(a._id), name: a.activity, location: [a.building, a.floor].filter(Boolean).join(', '), qty, unit, total, current, previous, today, planned, variance,
      remaining: total != null && current != null ? Math.max(0, Math.round((total - current) * 10) / 10) : null, percent, target, shortfall,
      dailyTarget: Number(a.dailyTarget) || null, update: u || null, status, tone, plannedFinish: a.plannedDate, plannedStart: a.plannedStart,
      reason: u?.delayReason || null, category: u?.delayCategory || null, equipment: u?.equipment || null, manpower: u?.manpower || null, material: u?.material || null,
      tomorrow: u?.tomorrowTarget ?? null, recovery: u?.expectedRecoveryDate || null, completion: u?.expectedCompletionDate || null, flags: u?.flags || [],
    };
  });
}

function overall(rows) {
  const qtyRows = rows.filter((r) => r.qty);
  const sameUnit = qtyRows.length === rows.length && rows.length > 0 && new Set(rows.map((r) => r.unit)).size === 1;
  if (sameUnit) {
    const total = rows.reduce((s, r) => s + (r.total || 0), 0);
    const current = rows.reduce((s, r) => s + (r.current || 0), 0);
    const withTarget = rows.filter((r) => r.target != null && r.today != null);
    const target = withTarget.length ? withTarget.reduce((s, r) => s + r.target, 0) : null;
    const actual = withTarget.length ? withTarget.reduce((s, r) => s + r.today, 0) : rows.some((r) => r.today != null) ? rows.reduce((s, r) => s + (r.today || 0), 0) : null;
    return { unit: rows[0].unit, sameUnit, total, current, percent: total ? Math.round((current / total) * 1000) / 10 : 0, target, actual, shortfall: target != null && actual != null ? target - actual : null };
  }
  const percent = rows.length ? Math.round((rows.reduce((s, r) => s + (r.percent || 0), 0) / rows.length) * 10) / 10 : 0;
  return { sameUnit: false, percent, target: null, actual: null, shortfall: null };
}

/** Question/answer pairs from the transcript. */
function qaPairs(conv) {
  const msgs = (conv.messages || []).filter((m) => m.role !== 'system');
  const pairs = [];
  for (let i = 0; i < msgs.length; i++) {
    if (msgs[i].role !== 'ai') continue;
    const next = msgs[i + 1];
    if (!next || next.role !== 'engineer') continue;
    let q = msgs[i].text.replace(/^Good (morning|afternoon|evening)[^\n]*\n\n/, '').replace(/^(Noted\.|Good,[^.]*\.)\s*/, '');
    if (/^That covers everything/.test(q)) q = 'Summary of all recorded items read back for confirmation.';
    pairs.push({ q, a: next.text, at: next.at, via: next.via });
  }
  return pairs;
}

function recommendations(rows, data) {
  const out = [];
  for (const r of rows) {
    if (r.status === 'Completed') { out.push(`${r.name}: completed; close out inspections and release resources.`); continue; }
    if (!r.update) { out.push(`${r.name}: no progress was reported in this call; obtain an update.`); continue; }
    const backlog = r.variance != null && r.variance < 0 ? -r.variance : 0;
    if (backlog > 0 && r.recovery && r.dailyTarget) {
      const days = P.workingDaysBetween(P.nextWorkingDay(data.reportDate, data.workingDays), P.dayKey(r.recovery), data.workingDays);
      if (days > 0) out.push(`${r.name}: to clear the backlog of ${withUnit(backlog, r.unit)} by ${fmtShort(r.recovery)} (${days} working day${days === 1 ? "" : "s"}), output must average ${n(Math.ceil(r.dailyTarget + backlog / days), 0)} ${r.unit}/day against the target of ${n(r.dailyTarget)}.`);
    } else if (backlog > 0 && !r.recovery) {
      out.push(`${r.name}: ${withUnit(backlog, r.unit)} behind plan with no recovery date given; ask the engineer for a recovery plan.`);
    }
    if (r.equipment && r.equipment.operational === false) out.push(`${r.name}: track the ${r.equipment.name} repair${r.equipment.expectedDate ? ` (expected ${fmtShort(r.equipment.expectedDate)})` : ''}; arrange standby equipment if it slips.`);
    if (r.manpower && r.manpower.additionalRequired) out.push(`${r.name}: confirm that ${n(r.manpower.additionalRequired, 0)} additional workers arrive${r.manpower.expectedDate ? ` by ${fmtShort(r.manpower.expectedDate)}` : ''}.`);
    if (r.tomorrow != null && r.dailyTarget && r.tomorrow < r.dailyTarget) out.push(`${r.name}: tomorrow's expected output (${n(r.tomorrow)}) is below the target (${n(r.dailyTarget)}); confirm resources today.`);
    if (r.status === 'On track' && !backlog) out.push(`${r.name}: maintain the current production rate.`);
  }
  return [...new Set(out)];
}

/* ------------------------------------------------------------------ */
/* Deck                                                                */
/* ------------------------------------------------------------------ */
async function buildReport(data) {
  const { project, conversation: conv } = data;
  const engineer = data.engineer || { name: 'Former engineer' };
  const rows = activityRows(data);
  const tot = overall(rows);
  const pairs = qaPairs(conv);
  const actionItems = data.actionItems || [];
  const reportDate = data.reportDate || P.dayKey(conv.completedAt || new Date());
  const names = rows.map((r) => r.name);
  const actLabel = names.length ? names.join(', ') : [conv.building, conv.floor].filter(Boolean).join(', ') || '—';

  const pres = new PptxGenJS();
  pres.layout = 'LAYOUT_WIDE'; // 13.33 x 7.5 in
  pres.title = `Daily progress report - ${project.name} - ${reportDate}`;
  pres.company = 'Site';
  pres.theme = { headFontFace: FONT_H, bodyFontFace: FONT_B };
  const footer = `Site · ${clip(project.name, 50)} · ${clip(actLabel, 60)} · ${fmtDate(conv.completedAt || conv.updatedAt)}`;

  pres.defineSlideMaster({
    title: 'CONTENT',
    background: { color: C.white },
    objects: [
      { placeholder: { options: { name: 'title', type: 'title', x: 0.6, y: 0.42, w: 12.1, h: 0.7, fontFace: FONT_H, fontSize: 26, bold: true, color: C.dark, align: 'left', valign: 'middle', margin: 0 }, text: '' } },
      { text: { text: footer, options: { x: 0.6, y: 7.02, w: 10.8, h: 0.28, fontFace: FONT_B, fontSize: 10, color: C.muted, margin: 0 } } },
    ],
    slideNumber: { x: 12.2, y: 7.02, w: 0.5, h: 0.28, fontFace: FONT_B, fontSize: 10, color: C.muted, align: 'right' },
  });

  const txt = (s, t, o) => s.addText(t, { fontFace: FONT_B, color: C.ink, isTextBox: true, margin: 0, ...o });
  const content = (title, eyebrow) => {
    const s = pres.addSlide({ masterName: 'CONTENT' });
    if (eyebrow) txt(s, eyebrow.toUpperCase(), { x: 0.6, y: 0.18, w: 8, h: 0.26, fontSize: 10.5, bold: true, color: C.orange, charSpacing: 1 });
    s.addText(title, { placeholder: 'title' });
    return s;
  };
  const hdr = (t, align = 'left') => ({ text: t, options: { bold: true, color: C.white, fill: { color: C.dark }, align } });
  const table = (s, rowsData, opts) => s.addTable(rowsData, {
    x: 0.6, y: 1.35, w: 12.1, fontFace: FONT_B, fontSize: 12, color: C.ink, valign: 'middle',
    border: { type: 'solid', pt: 0.75, color: C.line }, fill: { color: C.white }, margin: [0.04, 0.1, 0.04, 0.1], ...opts,
  });
  const pill = (s, label, tone, x, y, w = 1.9) => {
    const map = { green: [C.greenLight, C.green], amber: [C.amberLight, C.amber], red: [C.redLight, C.red], grey: [C.light, C.grey] };
    const [bg, fg] = map[tone] || map.grey;
    s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h: 0.32, rectRadius: 0.16, fill: { color: bg }, line: { color: bg } });
    txt(s, label, { x, y, w, h: 0.32, fontSize: 11, bold: true, color: fg, align: 'center', valign: 'middle' });
  };
  const toneColor = (tone) => ({ green: C.green, amber: C.amber, red: C.red, grey: C.grey }[tone] || C.grey);
  const card = (s, x, y, w, h) => s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h, rectRadius: 0.1, fill: { color: C.light }, line: { color: C.light } });

  /* ---------- 1. Project information ---------- */
  let s = pres.addSlide();
  s.background = { color: C.dark };
  s.addShape(pres.shapes.RECTANGLE, { x: 0, y: 0, w: 4.6, h: 7.5, fill: { color: '1A1D20' }, line: { color: '1A1D20' } });
  s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: 0.6, y: 0.6, w: 0.55, h: 0.55, rectRadius: 0.12, fill: { color: C.orange }, line: { color: C.orange } });
  txt(s, 'Site', { x: 1.3, y: 0.6, w: 3, h: 0.55, fontFace: FONT_H, fontSize: 22, bold: true, color: C.white, valign: 'middle' });
  txt(s, 'Daily Progress Report', { x: 0.6, y: 2.2, w: 3.7, h: 1.4, fontFace: FONT_H, fontSize: 32, bold: true, color: C.white, valign: 'top' });
  txt(s, 'AI site-engineer conversation', { x: 0.6, y: 3.7, w: 3.7, h: 0.4, fontSize: 15, color: 'C9CED4' });
  txt(s, fmtDate(`${reportDate}T12:00:00Z`), { x: 0.6, y: 6.3, w: 3.7, h: 0.4, fontSize: 15, bold: true, color: C.orange });
  const info = [
    ['Project', project.name], ['Location', project.location || '—'], ['Reporting date', fmtDate(`${reportDate}T12:00:00Z`)],
    ['Site engineer', engineer.name], [names.length > 1 ? 'Activities' : 'Activity', clip(actLabel, 120)],
    ['Conversation', `${cap(conv.channel === 'chat' ? 'app chat' : conv.channel === 'voice' ? 'phone call' : conv.channel)} · ${fmtTime(conv.createdAt)} – ${fmtTime(conv.completedAt)}`],
    ['Client', project.client || '—'],
  ];
  info.forEach(([k, v], i) => {
    const y = 0.95 + i * 0.82;
    txt(s, k, { x: 5.3, y, w: 7.4, h: 0.3, fontSize: 12, color: '9AA3AB' });
    txt(s, v, { x: 5.3, y: y + 0.3, w: 7.4, h: 0.42, fontSize: 18, bold: true, color: C.white, fit: 'shrink' });
  });
  s.addNotes('Generated automatically from the Site database after the engineer confirmed the conversation.');

  /* ---------- 2. Executive summary ---------- */
  s = content('Executive summary', 'Today at a glance');
  s.addChart(pres.charts.DOUGHNUT, [{ name: 'Progress', labels: ['Completed', 'Remaining'], values: [tot.percent, Math.max(0, 100 - tot.percent)] }], {
    x: 0.6, y: 1.35, w: 3.3, h: 3.3, holeSize: 72, chartColors: [C.orange, 'E5E8EB'], showLegend: false, showValue: false, showLabel: false, showPercent: false, dataLabelColor: C.white,
  });
  txt(s, `${n(tot.percent)}%`, { x: 0.6, y: 2.55, w: 3.3, h: 0.6, fontFace: FONT_H, fontSize: 30, bold: true, align: 'center', color: C.dark });
  txt(s, tot.sameUnit ? `${n(tot.current)} of ${n(tot.total)} ${tot.unit}` : rows.length > 1 ? `average of ${rows.length}` : 'overall', { x: 1.35, y: 3.12, w: 1.8, h: 0.32, fontSize: 11, align: 'center', color: C.grey, fit: 'shrink' });
  txt(s, 'Overall progress', { x: 0.6, y: 4.7, w: 3.3, h: 0.35, fontSize: 14, bold: true, align: 'center', color: C.dark });

  const kpis = tot.sameUnit && tot.target != null
    ? [
      { label: "Today's target", value: withUnit(tot.target, tot.unit), tone: C.dark },
      { label: 'Actual achievement', value: withUnit(tot.actual, tot.unit), tone: tot.actual >= tot.target ? C.green : C.amber },
      { label: tot.shortfall > 0 ? 'Shortfall' : tot.shortfall < 0 ? 'Above target' : 'Target met', value: tot.shortfall ? withUnit(Math.abs(tot.shortfall), tot.unit) : '0', tone: tot.shortfall > 0 ? C.red : C.green },
    ]
    : [
      { label: 'Activities reported', value: n(rows.filter((r) => r.update).length, 0), tone: C.dark },
      { label: 'Met or above target', value: n(rows.filter((r) => r.shortfall != null && r.shortfall <= 0).length, 0), tone: C.green },
      { label: 'Below target / behind plan', value: n(rows.filter((r) => ['Behind plan', "Below today's target"].includes(r.status)).length, 0), tone: C.red },
    ];
  kpis.forEach((k, i) => {
    const x = 4.4 + i * 2.8;
    card(s, x, 1.35, 2.6, 1.45);
    txt(s, k.value, { x: x + 0.2, y: 1.5, w: 2.25, h: 0.7, fontFace: FONT_H, fontSize: 26, bold: true, color: k.tone, fit: 'shrink' });
    txt(s, k.label, { x: x + 0.2, y: 2.25, w: 2.25, h: 0.4, fontSize: 13, color: C.grey });
  });
  const sumRows = [[hdr('Activity'), hdr("Today's target", 'right'), hdr('Actual today', 'right'), hdr('Shortfall / excess', 'right'), hdr('Overall', 'right'), hdr('Status')]];
  rows.slice(0, 6).forEach((r) => sumRows.push([
    clip(r.name, 34),
    { text: r.target != null ? withUnit(r.target, r.unit) : '—', options: { align: 'right' } },
    { text: r.today != null ? withUnit(r.today, r.unit) : '—', options: { align: 'right' } },
    { text: r.shortfall == null ? '—' : r.shortfall > 0 ? `−${withUnit(r.shortfall, r.unit)}` : r.shortfall < 0 ? `+${withUnit(-r.shortfall, r.unit)}` : 'Met', options: { align: 'right', bold: true, color: r.shortfall > 0 ? C.red : C.green } },
    { text: `${n(r.percent)}%`, options: { align: 'right' } },
    { text: r.status, options: { bold: true, color: toneColor(r.tone) } },
  ]));
  table(s, sumRows, { x: 4.4, y: 3.05, w: 8.3, colW: [2.3, 1.3, 1.2, 1.4, 0.8, 1.3], fontSize: 11.5, rowH: 0.38 });
  if (rows.length > 6) txt(s, `+ ${rows.length - 6} more activities on the next slides`, { x: 4.4, y: 6.6, w: 8.3, h: 0.3, fontSize: 11, color: C.grey, italic: true });
  // one list per activity (most important first), then interleaved so every activity is covered
  const perActivity = rows.map((r) => {
    const h = [];
    if (r.reason) h.push(`${r.name}: ${r.shortfall > 0 ? `${withUnit(r.shortfall, r.unit)} short today` : 'delay'}, reason given: "${clip(r.reason.replace(/[.\s]+$/, ''), 70)}".`);
    if (r.equipment && r.equipment.name) h.push(`${cap(r.equipment.name)}: ${r.equipment.operational ? 'operational again' : `not operational${r.equipment.expectedDate ? `, expected ${fmtShort(r.equipment.expectedDate)}` : ''}`}.`);
    if (r.manpower && r.manpower.additionalRequired) h.push(`${r.name}: ${n(r.manpower.additionalRequired, 0)} additional workers required${r.manpower.expectedDate ? ` by ${fmtShort(r.manpower.expectedDate)}` : ''}.`);
    if (r.status === 'Behind plan' && r.variance != null) h.push(`${r.name}: ${withUnit(-r.variance, r.unit)} behind plan${r.recovery ? `; recovery promised by ${fmtShort(r.recovery)}` : ''}.`);
    if (r.tomorrow != null) h.push(`${r.name}: engineer expects ${withUnit(r.tomorrow, r.unit)} tomorrow.`);
    return h;
  });
  const highlights = [];
  for (let i = 0; i < Math.max(0, ...perActivity.map((h) => h.length)); i++) perActivity.forEach((h) => { if (h[i]) highlights.push(h[i]); });
  const hy = 3.05 + 0.38 * (Math.min(rows.length, 6) + 1) + 0.3;
  if (highlights.length && hy < 6.3) {
    card(s, 4.4, hy, 8.3, Math.min(6.85 - hy, 0.42 + 0.3 * Math.min(highlights.length, 5)));
    txt(s, 'Highlights from the conversation', { x: 4.6, y: hy + 0.1, w: 8, h: 0.3, fontSize: 12.5, bold: true, color: C.dark });
    const hl = highlights.slice(0, Math.max(1, Math.floor((6.7 - hy - 0.45) / 0.3)));
    txt(s, hl.map((t, i) => ({ text: t, options: { bullet: true, breakLine: i < hl.length - 1 } })), { x: 4.6, y: hy + 0.42, w: 7.95, h: 0.3 * hl.length + 0.05, fontSize: 11.5, valign: 'top' });
  }
  if (rows.length === 1 && highlights.length) {
    txt(s, 'All values are from the recorded conversation and the project plan.', { x: 0.6, y: 5.2, w: 3.3, h: 0.5, fontSize: 10, italic: true, color: C.grey, align: 'center' });
  }
  if (!rows.length) txt(s, 'No activity progress was recorded in this conversation.', { x: 4.4, y: 3.2, w: 8, h: 0.5, fontSize: 14, color: C.grey });

  /* ---------- 3. Activity progress ---------- */
  s = content('Activity progress: planned vs actual', 'Progress');
  if (rows.length === 1) {
    const r = rows[0];
    const bars = [
      { label: 'Total scope', value: r.total, color: 'E5E8EB' },
      { label: 'Planned to date', value: r.planned, color: C.bar },
      { label: 'Actual (current)', value: r.current, color: C.orange },
      { label: 'Previous update', value: r.previous, color: 'F6B98A' },
    ];
    const max = Math.max(...bars.map((b) => Number(b.value) || 0), 1);
    bars.forEach((b, i) => {
      const y = 1.5 + i * 0.78;
      txt(s, b.label, { x: 0.6, y, w: 2.2, h: 0.5, fontSize: 13, bold: true, color: C.dark, valign: 'middle' });
      s.addShape(pres.shapes.RECTANGLE, { x: 2.9, y: y + 0.08, w: 5.4, h: 0.34, fill: { color: C.light }, line: { color: C.light } });
      if (b.value) s.addShape(pres.shapes.RECTANGLE, { x: 2.9, y: y + 0.08, w: Math.max(0.04, (5.4 * Number(b.value)) / max), h: 0.34, fill: { color: b.color }, line: { color: b.color } });
      txt(s, b.value == null ? 'not planned' : withUnit(b.value, r.unit), { x: 8.4, y, w: 1.6, h: 0.5, fontSize: 13, bold: i === 2, color: i === 2 ? C.orange : C.grey, valign: 'middle' });
    });
    const facts = [
      ['Previous progress', withUnit(r.previous, r.unit)], ['Today', withUnit(r.today, r.unit)], ['Current progress', `${withUnit(r.current, r.unit)} (${n(r.percent)}%)`],
      ['Planned to date', r.planned == null ? 'No plan dates entered' : withUnit(r.planned, r.unit)],
      ['Variance', r.variance == null ? '—' : `${r.variance >= 0 ? '+' : '−'}${withUnit(Math.abs(r.variance), r.unit)}`], ['Remaining work', withUnit(r.remaining, r.unit)],
      ['Planned finish', fmtDate(r.plannedFinish)],
    ];
    card(s, 10.25, 1.35, 2.45, 5.4);
    facts.forEach(([k, v], i) => {
      txt(s, k, { x: 10.4, y: 1.5 + i * 0.74, w: 2.2, h: 0.26, fontSize: 10.5, color: C.grey });
      txt(s, v, { x: 10.4, y: 1.76 + i * 0.74, w: 2.2, h: 0.36, fontSize: 13, bold: true, color: k === 'Variance' && r.variance < 0 ? C.red : C.dark, fit: 'shrink' });
    });
    txt(s, 'Planned to date uses the admin\'s daily target from the planned start (working days only).', { x: 0.6, y: 4.75, w: 9.4, h: 0.3, fontSize: 10.5, italic: true, color: C.grey });
    pill(s, r.status, r.tone, 0.6, 5.3, 2.6);
  } else if (rows.length > 1) {
    const chartRows = rows.slice(0, 8);
    const planned = chartRows.filter((r) => r.planned != null);
    const useRows = planned.length ? planned : chartRows;
    const series = [{ name: 'Actual (%)', labels: useRows.map((r) => clip(r.name, 18)), values: useRows.map((r) => r.percent || 0) }];
    if (planned.length) series.unshift({ name: 'Planned to date (%)', labels: useRows.map((r) => clip(r.name, 18)), values: useRows.map((r) => (r.qty ? Math.round((r.planned / r.total) * 1000) / 10 : r.planned)) });
    if (planned.length && planned.length < chartRows.length) txt(s, `Chart shows the ${planned.length} activit${planned.length === 1 ? 'y' : 'ies'} with planned dates; the others are in the table.`, { x: 0.6, y: 6.62, w: 6.2, h: 0.28, fontSize: 10.5, italic: true, color: C.grey });
    if (!planned.length) txt(s, 'No planned dates entered, so only actual progress is charted.', { x: 0.6, y: 6.62, w: 6.2, h: 0.28, fontSize: 10.5, italic: true, color: C.grey });
    s.addChart(pres.charts.BAR, series, {
      x: 0.6, y: 1.3, w: 6.2, h: 5.25, barDir: 'col', barGrouping: 'clustered', chartColors: planned.length ? [C.bar, C.orange] : [C.orange],
      showValue: true, dataLabelPosition: 'outEnd', dataLabelFontSize: 10, dataLabelFontFace: FONT_B, dataLabelColor: C.grey,
      catAxisLabelFontSize: 10, catAxisLabelFontFace: FONT_B, catAxisLabelColor: C.grey, valAxisLabelFontSize: 10, valAxisLabelColor: C.grey,
      valAxisMaxVal: 100, valAxisMinVal: 0, valGridLine: { color: 'E5E8EB', size: 0.5 }, catGridLine: { style: 'none' },
      showLegend: true, legendPos: 'b', legendFontSize: 11, legendFontFace: FONT_B,
    });
    const pr = [[hdr('Activity'), hdr('Previous', 'right'), hdr('Current', 'right'), hdr('Planned', 'right'), hdr('Remaining', 'right')]];
    chartRows.forEach((r) => pr.push([
      clip(r.name, 24), { text: withUnit(r.previous, r.unit), options: { align: 'right' } },
      { text: withUnit(r.current, r.unit), options: { align: 'right', bold: true } },
      { text: r.planned == null ? '—' : withUnit(r.planned, r.unit), options: { align: 'right' } },
      { text: withUnit(r.remaining, r.unit), options: { align: 'right' } },
    ]));
    table(s, pr, { x: 7.0, y: 1.35, w: 5.7, colW: [1.9, 0.95, 0.95, 0.95, 0.95], fontSize: 11, rowH: 0.4 });
  } else {
    txt(s, 'No activities were covered in this conversation.', { x: 0.6, y: 1.5, w: 10, h: 0.5, fontSize: 14, color: C.grey });
  }

  /* ---------- 4. Engineer communication ---------- */
  s = content('Engineer communication', 'What the AI asked · what the engineer answered');
  const important = pairs.filter((p) => !/^Summary of all recorded/.test(p.q)).slice(0, 7);
  const comm = [[hdr('AI question'), hdr('Engineer answer')]];
  important.forEach((p) => comm.push([clip(p.q, 150), { text: clip(p.a, 110), options: { bold: true } }]));
  if (important.length) table(s, comm, { w: 8.2, colW: [5.0, 3.2], fontSize: 11, rowH: 0.62 });
  else txt(s, 'No answers were recorded.', { x: 0.6, y: 1.5, w: 8, h: 0.4, fontSize: 14, color: C.grey });
  card(s, 9.05, 1.35, 3.65, 5.45);
  txt(s, 'Key discussion points', { x: 9.25, y: 1.5, w: 3.3, h: 0.35, fontSize: 14, bold: true, color: C.dark });
  const points = (conv.summary || []).filter((l) => !/no issue reported|^Correction/.test(l)).slice(0, 7).map(cap);
  txt(s, points.length ? points.map((p, i) => ({ text: clip(p, 110), options: { bullet: true, breakLine: i < points.length - 1 } })) : 'No issues were raised.', { x: 9.25, y: 1.95, w: 3.3, h: 4.7, fontSize: 11.5, color: C.ink, valign: 'top', paraSpaceAfter: 5 });
  if (pairs.length > important.length) txt(s, `Showing ${important.length} of ${pairs.length} exchanges. The full transcript is in the appendix.`, { x: 0.6, y: 6.6, w: 8.2, h: 0.28, fontSize: 10.5, italic: true, color: C.grey });

  /* ---------- 5. Delay analysis ---------- */
  s = content('Delay analysis', 'Delays · reasons · impact');
  const delayed = rows.filter((r) => r.update && (r.reason || (r.shortfall != null && r.shortfall > 0) || (r.variance != null && r.variance < 0 && r.status === 'Behind plan')));
  if (!delayed.length) {
    card(s, 0.6, 1.4, 12.1, 1.3);
    txt(s, 'No delays were reported in this conversation.', { x: 0.9, y: 1.55, w: 11.5, h: 0.5, fontSize: 18, bold: true, color: C.green });
    txt(s, 'All reported activities met their targets and are not behind the plan.', { x: 0.9, y: 2.05, w: 11.5, h: 0.4, fontSize: 13, color: C.grey });
  } else {
    const dr = [[hdr('Activity'), hdr('Shortfall today', 'right'), hdr('Behind plan', 'right'), hdr('Reason (engineer)'), hdr('Equipment / manpower / material'), hdr('Impact')]];
    delayed.slice(0, 6).forEach((r) => {
      const res = [];
      if (r.equipment && r.equipment.name) res.push(`${cap(r.equipment.name)}: ${r.equipment.operational ? 'operational now' : `not operational${r.equipment.expectedDate ? `, expected ${fmtShort(r.equipment.expectedDate)}` : ''}`}`);
      if (r.manpower && r.manpower.additionalRequired) res.push(`${n(r.manpower.additionalRequired, 0)} more workers needed${r.manpower.expectedDate ? ` by ${fmtShort(r.manpower.expectedDate)}` : ''}`);
      if (r.material && r.material.items) res.push(`${cap(r.material.items)} short${r.material.expectedDate ? `, due ${fmtShort(r.material.expectedDate)}` : ''}`);
      const backlog = r.variance != null && r.variance < 0 ? -r.variance : null;
      const impact = [];
      if (backlog && r.dailyTarget) impact.push(`≈${n(Math.ceil(backlog / r.dailyTarget), 0)} working days of output behind`);
      if (r.recovery) impact.push(`recovery by ${fmtShort(r.recovery)}`);
      if (r.completion) impact.push(`finish forecast ${fmtShort(r.completion)}${r.plannedFinish ? ` (plan ${fmtShort(r.plannedFinish)})` : ''}`);
      dr.push([
        clip(r.name, 26),
        { text: r.shortfall > 0 ? withUnit(r.shortfall, r.unit) : '—', options: { align: 'right', color: r.shortfall > 0 ? C.red : C.ink, bold: true } },
        { text: backlog ? withUnit(backlog, r.unit) : '—', options: { align: 'right', color: backlog ? C.red : C.ink } },
        clip(r.reason || 'Not stated', 70), clip(res.join('; ') || '—', 90), clip(impact.join('; ') || '—', 90),
      ]);
    });
    table(s, dr, { colW: [1.9, 1.35, 1.35, 2.6, 2.6, 2.3], fontSize: 11, rowH: 0.7 });
    const focus = delayed.find((r) => r.qty && r.target != null);
    const tableEnd = 1.35 + 0.45 + 0.7 * Math.min(delayed.length, 6);
    if (focus && tableEnd < 4.2) {
      const hist = (data.previousUpdates || []).filter((u) => String(u.activity) === focus.id && u.todayQuantity != null).sort((a, b) => String(a.date).localeCompare(String(b.date))).slice(-9);
      const points = [...hist.map((u) => ({ date: u.date, actual: u.todayQuantity, target: u.plannedTarget })), { date: reportDate, actual: focus.today, target: focus.target }];
      const labels = points.map((p) => fmtShort(`${p.date}T12:00:00Z`));
      txt(s, `${focus.name}: daily output vs target${hist.length ? ` (last ${points.length} updates)` : ' (first recorded day)'}`, { x: 0.6, y: tableEnd + 0.25, w: 8, h: 0.32, fontSize: 13, bold: true, color: C.dark });
      s.addChart(pres.charts.BAR, [
        { name: `Target (${focus.unit})`, labels, values: points.map((p) => p.target ?? 0) },
        { name: `Actual (${focus.unit})`, labels, values: points.map((p) => p.actual ?? 0) },
      ], {
        x: 0.6, y: tableEnd + 0.6, w: 8.2, h: Math.min(2.7, 6.55 - tableEnd - 0.6), barDir: 'col', barGrouping: 'clustered', chartColors: [C.bar, C.orange],
        showValue: true, dataLabelPosition: 'outEnd', dataLabelFontSize: 10, dataLabelFontFace: FONT_B, dataLabelColor: C.grey,
        catAxisLabelFontSize: 10, catAxisLabelFontFace: FONT_B, catAxisLabelColor: C.grey, valAxisLabelFontSize: 10, valAxisLabelColor: C.grey,
        valGridLine: { color: 'E5E8EB', size: 0.5 }, catGridLine: { style: 'none' }, showLegend: true, legendPos: 'r', legendFontSize: 11, legendFontFace: FONT_B,
      });
    }
    const milestones = (data.milestones || []).filter((m) => m.revisedDate || ['at_risk', 'delayed'].includes(m.status));
    if (milestones.length) txt(s, `Milestones affected: ${milestones.map((m) => `${m.name} (planned ${fmtShort(m.plannedDate)}${m.revisedDate ? `, may shift to ${fmtShort(m.revisedDate)}` : ''})`).join('; ')}`, { x: 0.6, y: 6.45, w: 12.1, h: 0.4, fontSize: 11.5, color: C.red });
  }

  /* ---------- 6. Recovery and action plan ---------- */
  s = content('Recovery and action plan', 'Corrective actions · responsibilities · tomorrow');
  const ar = [[hdr('Corrective action'), hdr('Responsible'), hdr('Expected by'), hdr('Status')]];
  actionItems.slice(0, 6).forEach((o) => ar.push([
    clip(o.description, 80), clip(o.responsible || 'Not assigned', 30), fmtShort(o.dueDate),
    { text: o.status === 'closed' ? 'Closed' : o.escalate ? 'Open · escalate' : 'Open', options: { bold: true, color: o.status === 'closed' ? C.green : o.escalate ? C.red : C.amber } },
  ]));
  if (actionItems.length) table(s, ar, { w: 7.4, colW: [3.7, 1.6, 1.1, 1.0], fontSize: 11, rowH: 0.55 });
  else { card(s, 0.6, 1.35, 7.4, 1.0); txt(s, 'No corrective actions were needed or recorded.', { x: 0.85, y: 1.6, w: 7, h: 0.5, fontSize: 14, color: C.grey }); }
  txt(s, "Tomorrow's targets", { x: 8.3, y: 1.35, w: 4.4, h: 0.35, fontSize: 14, bold: true, color: C.dark });
  const tr = [[hdr('Activity'), hdr('Planned', 'right'), hdr('Engineer', 'right')]];
  rows.filter((r) => r.qty).slice(0, 6).forEach((r) => {
    const planned = P.targetFor({ dailyTarget: r.dailyTarget, dailyTargets: (data.activities.find((a) => String(a._id) === r.id) || {}).dailyTargets }, P.nextWorkingDay(reportDate, data.workingDays), data.workingDays);
    tr.push([clip(r.name, 22), { text: planned != null ? withUnit(planned, r.unit) : '—', options: { align: 'right' } }, { text: r.tomorrow != null ? withUnit(r.tomorrow, r.unit) : '—', options: { align: 'right', bold: true, color: r.tomorrow != null && planned && r.tomorrow < planned ? C.red : C.ink } }]);
  });
  if (tr.length > 1) table(s, tr, { x: 8.3, y: 1.8, w: 4.4, colW: [2.0, 1.2, 1.2], fontSize: 11, rowH: 0.42 });
  else txt(s, 'No quantity targets for tomorrow.', { x: 8.3, y: 1.85, w: 4.4, h: 0.4, fontSize: 12, color: C.grey });
  const recov = rows.filter((r) => r.recovery);
  const need = rows.filter((r) => r.update && r.variance != null && r.variance < 0 && r.status === 'Behind plan').map((r) => {
    if (r.recovery && r.dailyTarget) {
      const days = P.workingDaysBetween(P.nextWorkingDay(reportDate, data.workingDays), P.dayKey(r.recovery), data.workingDays);
      if (days > 0) return `${r.name}: recover ${withUnit(-r.variance, r.unit)} by ${fmtShort(r.recovery)} (${days} working day${days === 1 ? "" : "s"}) → average ${n(Math.ceil(r.dailyTarget + -r.variance / days), 0)} ${r.unit}/day vs target ${n(r.dailyTarget)}.`;
    }
    return `${r.name}: ${withUnit(-r.variance, r.unit)} behind plan; no recovery date given yet.`;
  });
  const ny = 1.35 + 0.45 + 0.55 * Math.max(1, Math.min(actionItems.length, 6)) + 0.4;
  if (need.length && ny < 5.6) {
    card(s, 0.6, ny, 7.4, Math.min(6.3 - ny, 0.5 + 0.34 * need.length));
    txt(s, 'What it takes to recover', { x: 0.8, y: ny + 0.1, w: 7, h: 0.3, fontSize: 13, bold: true, color: C.dark });
    txt(s, need.slice(0, 4).map((t, i) => ({ text: t, options: { bullet: true, breakLine: i < Math.min(need.length, 4) - 1 } })), { x: 0.8, y: ny + 0.45, w: 7.0, h: 0.34 * Math.min(need.length, 4), fontSize: 11.5, valign: 'top' });
  }
  if (recov.length) txt(s, `Recovery commitments: ${recov.map((r) => `${r.name} by ${fmtShort(r.recovery)}`).join('; ')} (engineer's estimate).`, { x: 0.6, y: 6.45, w: 12.1, h: 0.4, fontSize: 11.5, color: C.dark });

  /* ---------- 7. Conclusion ---------- */
  s = content('Conclusion', 'Status · concerns · decisions · recommendations');
  txt(s, 'Current activity status', { x: 0.6, y: 1.3, w: 4, h: 0.35, fontSize: 14, bold: true, color: C.dark });
  rows.slice(0, 6).forEach((r, i) => {
    const y = 1.75 + i * 0.52;
    txt(s, clip(r.name, 26), { x: 0.6, y, w: 2.2, h: 0.36, fontSize: 12, valign: 'middle' });
    pill(s, r.status === "Below today's target" ? 'Below target' : r.status === 'No update in this call' ? 'No update' : r.status, r.tone, 2.85, y + 0.02, 1.55);
  });
  const concerns = [];
  rows.forEach((r) => {
    if (r.status === 'Behind plan') concerns.push(`${r.name} is ${withUnit(-r.variance, r.unit)} behind plan.`);
    if (r.equipment && r.equipment.operational === false) concerns.push(`${cap(r.equipment.name)} for ${r.name} is not operational.`);
    if (r.manpower && r.manpower.additionalRequired) concerns.push(`${r.name} needs ${n(r.manpower.additionalRequired, 0)} more workers.`);
    if (r.material && r.material.items) concerns.push(`${cap(r.material.items)} short for ${r.name}.`);
  });
  (data.records || []).filter((x) => x.category === 'safety' && x.field === 'issue').forEach((x) => concerns.push(`Safety: ${clip(x.value, 80)}`));
  const decisions = [];
  actionItems.filter((o) => o.status === 'open' && !o.responsible).forEach((o) => decisions.push(`Assign an owner: ${clip(o.description, 70)}`));
  actionItems.filter((o) => o.escalate).forEach((o) => decisions.push(`Escalated (postponed twice): ${clip(o.description, 70)}`));
  (data.records || []).filter((x) => x.confirmation === 'verify').slice(0, 3).forEach((x) => decisions.push(`Verify: ${clip(x.summary || `${x.field}: ${x.value}`, 80)}`));
  rows.filter((r) => r.update && r.variance != null && r.variance < 0 && !r.recovery).forEach((r) => decisions.push(`Approve a recovery plan for ${r.name}.`));
  const recs = recommendations(rows, { ...data, reportDate });
  const col = (title, items, x, color) => {
    card(s, x, 1.3, 2.65, 5.5);
    txt(s, title, { x: x + 0.18, y: 1.42, w: 2.35, h: 0.35, fontSize: 13.5, bold: true, color });
    const list = items.slice(0, 6);
    txt(s, list.length ? list.map((t, i) => ({ text: clip(t, 180), options: { bullet: true, breakLine: i < list.length - 1 } })) : 'None', { x: x + 0.18, y: 1.85, w: 2.35, h: 4.8, fontSize: 10.5, color: C.ink, valign: 'top', paraSpaceAfter: 5 });
  };
  col('Major concerns', [...new Set(concerns)], 4.6, C.red);
  col('Pending decisions', [...new Set(decisions)], 7.35, C.amber);
  col('Recommendations', recs, 10.1, C.green);
  txt(s, 'All figures come from the Site database. Dates and targets for the future are the engineer\'s estimates; recommendations are calculated from these figures.', { x: 0.6, y: 6.5, w: 3.8, h: 0.45, fontSize: 9.5, italic: true, color: C.grey });

  /* ---------- Appendix: transcript ---------- */
  chunk(pairs, 8).forEach((group, gi) => {
    s = content(gi ? 'Appendix: conversation transcript (continued)' : 'Appendix: conversation transcript', 'Complete record');
    const tr2 = [[hdr('#'), hdr('Time'), hdr('AI question'), hdr('Engineer answer')]];
    group.forEach((p, i) => tr2.push([String(gi * 8 + i + 1), fmtTime(p.at), clip(p.q, 170), clip(p.a, 120)]));
    table(s, tr2, { colW: [0.45, 0.85, 6.6, 4.2], fontSize: 10.5, rowH: 0.6 });
  });

  const summary = {
    overallPercent: tot.percent, sameUnit: tot.sameUnit, unit: tot.unit || null, target: tot.target, actual: tot.actual, shortfall: tot.shortfall,
    activities: rows.length, delayed: rows.filter((r) => ['Behind plan', "Below today's target"].includes(r.status)).length, actionItems: actionItems.length,
  };
  const out = await pres.write({ outputType: 'arraybuffer' });
  return { data: out, summary };
}

module.exports = { buildReport, activityRows, overall, qaPairs, recommendations };
