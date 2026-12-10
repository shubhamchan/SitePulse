/**
 * PowerPoint export of the four dashboards: a title slide, a summary slide and one slide per chart or
 * table. Charts are native PowerPoint charts (editable), using the dashboard colours:
 * Planned blue/grey, Achieved green, Expected/Forecast orange dashed, Behind red.
 */
const PptxGenJS = require('pptxgenjs');
const F = require('../config/formulas');

const C = {
  planned: '5B7FA6', plannedLight: 'A9B8C9', achieved: '2E9E5B', expected: 'E8862A', behind: 'D64545', watch: 'E0A800',
  ink: '1F2A37', muted: '6B7785', line: 'E3E7EC', light: 'F4F6F8', dark: '17212B', white: 'FFFFFF', greenLight: 'E3F4EA', amberLight: 'FDF3D6', redLight: 'FBE4E4',
};
const FONT = 'Calibri';
const RAG = { green: [C.greenLight, C.achieved], amber: [C.amberLight, 'A87900'], red: [C.redLight, C.behind], on_track: [C.greenLight, C.achieved], watch: [C.amberLight, 'A87900'], behind: [C.redLight, C.behind], completed: [C.greenLight, C.achieved], not_started: [C.light, C.muted] };
const STATUS = { on_track: 'On track', watch: 'Watch', behind: 'Behind', completed: 'Completed', not_started: 'Not started' };
const NR = '—'; // a figure not reported: a quiet dash, as on the dashboards
const n = (v, d = 1) => (v == null || !Number.isFinite(Number(v)) ? NR : Number(v).toLocaleString('en-IN', { maximumFractionDigits: d }));
const inr = (v) => (v == null ? NR : `₹${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`);
const cr = (v) => (v == null ? NR : `₹${(v / 1e7).toLocaleString('en-IN', { maximumFractionDigits: 2 })} cr`);
const pct = (v) => (v == null ? NR : `${n(v)}%`);
const dlong = (k) => (k ? new Date(`${k}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : NR);
const dshort = (k) => (k ? new Date(`${k}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : NR);
const mon = (m) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' });
const val = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));

function deck(kind, data, titleText, subtitle) {
  const pres = new PptxGenJS();
  pres.layout = 'LAYOUT_WIDE';
  pres.title = titleText;
  pres.company = 'Site';
  pres.theme = { headFontFace: FONT, bodyFontFace: FONT };
  pres.defineSlideMaster({
    title: 'CONTENT',
    background: { color: C.white },
    objects: [
      { placeholder: { options: { name: 'title', type: 'title', x: 0.55, y: 0.35, w: 12.2, h: 0.6, fontFace: FONT, fontSize: 24, bold: true, color: C.dark, margin: 0, valign: 'middle' }, text: '' } },
      { text: { text: `Site · ${titleText}`, options: { x: 0.55, y: 7.05, w: 10, h: 0.25, fontFace: FONT, fontSize: 9, color: C.muted, margin: 0 } } },
    ],
    slideNumber: { x: 12.3, y: 7.05, w: 0.5, h: 0.25, fontFace: FONT, fontSize: 9, color: C.muted, align: 'right' },
  });
  const txt = (s, t, o) => s.addText(t, { fontFace: FONT, color: C.ink, isTextBox: true, margin: 0, ...o });
  const asOf = `Data as of ${dlong(data.asOf)}`;
  let section = null;
  const sec = (name) => { if (name !== section) { pres.addSection({ title: name }); section = name; } };
  const slide = (title, { unit, note } = {}) => {
    const s = pres.addSlide({ masterName: 'CONTENT', sectionTitle: section || undefined });
    s.addText(title, { placeholder: 'title' });
    txt(s, [unit ? `Unit: ${unit}` : null, asOf, note].filter(Boolean).join('  ·  '), { x: 0.55, y: 0.95, w: 12.2, h: 0.3, fontSize: 11, color: C.muted });
    return s;
  };
  // title slide
  sec('Overview');
  const t = pres.addSlide({ sectionTitle: 'Overview' });
  t.background = { color: C.dark };
  t.addShape(pres.shapes.RECTANGLE, { x: 0, y: 0, w: 0.18, h: 7.5, fill: { color: C.achieved }, line: { color: C.achieved } });
  txt(t, 'SITE · CONSTRUCTION DASHBOARD', { x: 0.8, y: 1.0, w: 11, h: 0.4, fontSize: 13, bold: true, color: 'A9B8C9', charSpacing: 2 });
  txt(t, titleText, { x: 0.8, y: 1.7, w: 11.5, h: 1.4, fontSize: 40, bold: true, color: C.white, valign: 'top' });
  txt(t, subtitle, { x: 0.8, y: 3.4, w: 11.5, h: 1.2, fontSize: 18, color: 'D5DCE4', valign: 'top' });
  txt(t, asOf, { x: 0.8, y: 6.3, w: 8, h: 0.4, fontSize: 14, color: 'A9B8C9' });
  const legend = [['Planned', C.planned], ['Achieved', C.achieved], ['Expected / forecast', C.expected], ['Behind', C.behind]];
  legend.forEach(([label, col], i) => {
    t.addShape(pres.shapes.RECTANGLE, { x: 0.8 + i * 2.6, y: 5.55, w: 0.3, h: 0.18, fill: { color: col }, line: { color: col } });
    txt(t, label, { x: 1.2 + i * 2.6, y: 5.47, w: 2.2, h: 0.34, fontSize: 12, color: 'D5DCE4', valign: 'middle' });
  });

  const kpiCards = (s, cards, y = 1.5) => {
    const w = (12.2 - (cards.length - 1) * 0.25) / cards.length;
    cards.forEach((k, i) => {
      const x = 0.55 + i * (w + 0.25);
      s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h: 1.65, rectRadius: 0.08, fill: { color: C.light }, line: { color: C.line } });
      txt(s, k.label, { x: x + 0.2, y: y + 0.15, w: w - 0.4, h: 0.3, fontSize: 11, bold: true, color: C.muted });
      txt(s, k.value, { x: x + 0.2, y: y + 0.48, w: w - 0.4, h: 0.6, fontSize: 24, bold: true, color: k.tone || C.dark, fit: 'shrink' });
      txt(s, k.sub || '', { x: x + 0.2, y: y + 1.1, w: w - 0.4, h: 0.45, fontSize: 10.5, color: C.muted, valign: 'top' });
    });
  };
  const bullets = (s, items, y = 3.45) => {
    if (!items.length) return;
    txt(s, 'Key points', { x: 0.55, y, w: 12, h: 0.35, fontSize: 14, bold: true, color: C.dark });
    s.addText(items.map((it, i) => ({ text: it, options: { bullet: true, breakLine: i < items.length - 1 } })), { x: 0.55, y: y + 0.4, w: 12.2, h: 3.0, fontFace: FONT, fontSize: 13, color: C.ink, valign: 'top', paraSpaceAfter: 6, isTextBox: true, margin: 0 });
  };
  const chartBase = (title) => ({
    x: 0.55, y: 1.35, w: 12.2, h: 5.55, showTitle: false, title, showLegend: true, legendPos: 'b', legendFontFace: FONT, legendFontSize: 11,
    catAxisLabelColor: C.muted, valAxisLabelColor: C.muted, catAxisLabelFontFace: FONT, valAxisLabelFontFace: FONT, catAxisLabelFontSize: 11, valAxisLabelFontSize: 10,
    valGridLine: { color: C.line, size: 0.75 }, catGridLine: { style: 'none' }, dataLabelFontFace: FONT, dataLabelFontSize: 9, dataLabelColor: C.ink,
  });
  const bar = (s, labels, series, colors, opts = {}) => s.addChart(pres.charts.BAR, series.map((x) => ({ name: x.name, labels, values: x.values.map((v) => val(v) ?? 0) })), {
    ...chartBase(), barDir: 'col', barGrouping: 'clustered', barGapWidthPct: 60, chartColors: colors, showValue: true, dataLabelPosition: 'outEnd', dataLabelFormatCode: '#,##0', valAxisLabelFormatCode: '#,##0', valAxisMinVal: 0, ...opts,
  });
  const line = (s, labels, solid, dashed, opts = {}) => {
    const parts = [];
    if (solid.length) parts.push({ type: pres.charts.LINE, data: solid.map((x) => ({ name: x.name, labels, values: x.values.map(val) })), options: { chartColors: solid.map((x) => x.color), lineSize: 2.25, lineDataSymbol: 'circle', lineDataSymbolSize: 5, lineDash: 'solid' } });
    if (dashed.length) parts.push({ type: pres.charts.LINE, data: dashed.map((x) => ({ name: x.name, labels, values: x.values.map(val) })), options: { chartColors: dashed.map((x) => x.color), lineSize: 2.25, lineDataSymbol: 'none', lineDash: 'dash' } });
    s.addChart(parts, { ...chartBase(), displayBlanksAs: 'gap', valAxisLabelFormatCode: '#,##0', ...opts });
  };
  const hdr = (h) => ({ text: h, options: { bold: true, color: C.white, fill: { color: C.dark }, align: 'center' } });
  const cell = (v, o = {}) => ({ text: v == null ? NR : String(v), options: { color: v == null || v === NR ? C.muted : C.ink, italic: v == null || v === NR, ...o } });
  const ragCell = (v, rag) => { const [bg, fg] = RAG[rag] || [C.white, C.ink]; return { text: v == null ? NR : String(v), options: { fill: { color: bg }, color: v == null ? C.muted : fg, bold: Boolean(rag), align: 'center' } }; };
  const table = (s, head, rows, opts = {}) => {
    if (!rows.length) { txt(s, 'Nothing to show for this period.', { x: 0.55, y: 1.6, w: 12, h: 0.4, fontSize: 13, color: C.muted, italic: true }); return; }
    s.addTable([head.map(hdr), ...rows], { x: 0.55, y: 1.4, w: 12.2, fontFace: FONT, fontSize: 11, color: C.ink, valign: 'middle', border: { type: 'solid', pt: 0.5, color: C.line }, margin: [0.03, 0.08, 0.03, 0.08], autoPage: true, autoPageRepeatHeader: true, autoPageSlideStartY: 1.4, ...opts });
  };
  const gantt = (s, rows, today) => {
    // rows: [{ label, phases: [{ name, start, finish, expectedStart, expectedFinish }] }]
    const all = rows.flatMap((r) => r.phases.flatMap((p) => [p.start, p.finish, p.expectedStart, p.expectedFinish])).filter(Boolean).sort();
    if (!all.length) return;
    const from = `${all[0].slice(0, 7)}-01`;
    const to = F.monthEnd(all[all.length - 1].slice(0, 7));
    const span = F.daysBetween(from, to) + 1;
    const X0 = 2.3; const W = 10.4; const Y0 = 1.75;
    const xOf = (k) => X0 + (F.daysBetween(from, k) / span) * W;
    const rowH = Math.min(1.25, 4.9 / rows.length);
    // quarter grid
    for (let m = from.slice(0, 7); `${m}-01` <= to; m = F.nextMonth(m)) {
      const x = xOf(`${m}-01`);
      if (Number(m.slice(5)) % 3 === 1) {
        s.addShape(pres.shapes.LINE, { x, y: Y0 - 0.1, w: 0, h: rows.length * rowH + 0.1, line: { color: C.line, width: 0.75 } });
        txt(s, mon(m), { x: x - 0.4, y: Y0 - 0.42, w: 0.8, h: 0.28, fontSize: 9, color: C.muted, align: 'center' });
      }
    }
    const phaseCol = ['5B7FA6', '3E6A8F', '7F98B4', '9FB2C8'];
    rows.forEach((r, i) => {
      const y = Y0 + i * rowH;
      txt(s, r.label, { x: 0.55, y: y + 0.08, w: 1.7, h: rowH - 0.16, fontSize: 12, bold: true, color: C.dark, valign: 'middle' });
      r.phases.forEach((p, j) => {
        const bx = xOf(p.start); const bw = Math.max(0.05, xOf(F.addDays(p.finish, 1)) - bx);
        s.addShape(pres.shapes.RECTANGLE, { x: bx, y: y + 0.12, w: bw, h: rowH * 0.32, fill: { color: phaseCol[j % 4] }, line: { color: C.white, width: 0.5 } });
        if (bw > 0.5) txt(s, `P${p.phase}`, { x: bx, y: y + 0.12, w: bw, h: rowH * 0.32, fontSize: 9, bold: true, color: C.white, align: 'center', valign: 'middle' });
        const ex = xOf(p.expectedStart); const ew = Math.max(0.05, xOf(F.addDays(p.expectedFinish, 1)) - ex);
        const late = p.delayDays > 0;
        const ey = y + 0.16 + rowH * 0.34; const eh = rowH * 0.24;
        s.addShape(pres.shapes.RECTANGLE, { x: ex, y: ey, w: ew, h: eh, fill: { color: late ? 'FBE4E2' : C.greenLight }, line: { color: late ? C.behind : C.achieved, width: 1, dashType: p.finished ? 'solid' : 'dash' } });
        // the days beyond the baseline finish in red, with "+N d"
        if (late) {
          const ox = Math.max(ex, xOf(F.addDays(p.finish, 1))); const ow = ex + ew - ox;
          if (ow > 0.02) s.addShape(pres.shapes.RECTANGLE, { x: ox, y: ey, w: ow, h: eh, fill: { color: C.behind }, line: { color: C.behind, width: 0.5 } });
          const right = ex + ew + 0.7 < 12.9;
          txt(s, `${p.finished ? '✓ ' : ''}+${p.delayDays} d`, { x: right ? ex + ew + 0.04 : ex + ew - 0.74, y: ey - 0.04, w: 0.7, h: eh + 0.08, fontSize: 9, bold: true, color: right ? C.behind : C.white, align: right ? 'left' : 'right', valign: 'middle' });
        }
      });
    });
    if (today && today >= from && today <= to) {
      const x = xOf(today);
      s.addShape(pres.shapes.LINE, { x, y: Y0 - 0.15, w: 0, h: rows.length * rowH + 0.2, line: { color: C.behind, width: 1.5 } });
      txt(s, 'Today', { x: x - 0.4, y: Y0 + rows.length * rowH + 0.08, w: 0.8, h: 0.25, fontSize: 9, bold: true, color: C.behind, align: 'center' });
    }
    // legend
    const ly = 6.55;
    s.addShape(pres.shapes.RECTANGLE, { x: 2.3, y: ly, w: 0.35, h: 0.16, fill: { color: C.planned }, line: { color: C.planned } });
    txt(s, 'Baseline program (P1 piling/foundation · P2 structure · P3 PHE/MEP · P4 finishing)', { x: 2.75, y: ly - 0.06, w: 6.5, h: 0.28, fontSize: 10, color: C.muted });
    s.addShape(pres.shapes.RECTANGLE, { x: 9.3, y: ly, w: 0.35, h: 0.16, fill: { color: C.greenLight }, line: { color: C.achieved, dashType: 'dash' } });
    txt(s, 'Expected', { x: 9.75, y: ly - 0.06, w: 1.0, h: 0.28, fontSize: 10, color: C.muted });
    s.addShape(pres.shapes.RECTANGLE, { x: 10.8, y: ly, w: 0.35, h: 0.16, fill: { color: C.behind }, line: { color: C.behind } });
    txt(s, 'Days late', { x: 11.25, y: ly - 0.06, w: 1.4, h: 0.28, fontSize: 10, color: C.muted });
  };
  return { pres, slide, sec, txt, kpiCards, bullets, bar, line, table, hdr, cell, ragCell, gantt };
}

const statusTone = (st) => ({ on_track: C.achieved, completed: C.achieved, watch: 'A87900', behind: C.behind }[st] || C.dark);

/* ---------------- Portfolio ---------------- */
function portfolioDeck(d) {
  const names = d.concreteByBuilding.map((b) => b.building);
  const k = deck('portfolio', d, 'Portfolio dashboard', `${names.join(', ') || 'No buildings'} · ${d.filters.buildings.map((b) => b.project).filter((v, i, a) => v && a.indexOf(v) === i).join(', ')}`);
  const { kpis } = d;
  let s = k.slide('Summary');
  k.kpiCards(s, [
    { label: 'Concrete till date', value: `${n(kpis.concrete.achieved, 0)} m³`, sub: `Planned ${n(kpis.concrete.planned, 0)} m³ · ${pct(kpis.concrete.pct)} of plan`, tone: kpis.concrete.pct == null ? undefined : kpis.concrete.pct >= 100 ? C.achieved : C.behind },
    { label: 'Slab area till date', value: `${n(kpis.slab.achieved, 0)} m²`, sub: `Planned ${n(kpis.slab.planned, 0)} m² · ${pct(kpis.slab.pct)} of plan`, tone: kpis.slab.pct == null ? undefined : kpis.slab.pct >= 100 ? C.achieved : C.behind },
    { label: 'Average slab cycle', value: `${n(kpis.slabCycle.average)} days`, sub: `Planned ${kpis.slabCycle.planned} days · variance ${kpis.slabCycle.variance == null ? NR : `${kpis.slabCycle.variance > 0 ? '+' : ''}${n(kpis.slabCycle.variance)}`}`, tone: kpis.slabCycle.variance == null ? undefined : kpis.slabCycle.variance > 0 ? C.behind : C.achieved },
    { label: 'Manpower (CSR)', value: `${n(kpis.manpower.available, 0)} / ${n(kpis.manpower.required, 0)}`, sub: `Available / required · ${pct(kpis.manpower.pct)}`, tone: kpis.manpower.pct == null ? undefined : kpis.manpower.pct >= 95 ? C.achieved : C.behind },
  ]);
  const points = [];
  for (const x of d.status || []) points.push(statusLine(x));
  for (const b of d.concreteByBuilding) if (b.status === 'behind' || b.status === 'watch') points.push(`${b.building}: concrete ${STATUS[b.status].toLowerCase()} — ${n(b.achieved, 0)} of ${n(b.planned, 0)} m³ planned till date; at the current rate ${n(b.expected, 0)} of ${n(b.total, 0)} m³ by the planned finish.`);
  for (const c of d.slabCycle.byBuilding) if (c.variance > 0) points.push(`${c.building}: average slab cycle ${n(c.average)} days (+${n(c.variance)}); structure expected ${dlong(c.expectedStructureCompletion)} vs planned ${dlong(c.plannedStructureCompletion)}.`);
  for (const r of d.manpower.rows.filter((x) => x.rag === 'red').slice(0, 4)) points.push(`${r.building}: ${r.tradeLabel.toLowerCase()} short by ${n(r.gap)} (${pct(r.availablePct)} of CSR requirement).`);
  k.bullets(s, points.slice(0, 8));
  statusSlide(k, d.status);

  if (d.activityProgress?.length) {
    k.sec('Progress by building');
    s = k.slide('Progress by building: all activities, all floors together', { unit: '% complete', note: 'each building = average of all its activities on all floors' });
    k.bar(s, d.activityProgress.map((b) => b.building), [{ name: 'Planned till date', values: d.activityProgress.map((b) => b.plannedPct) }, { name: 'Actual', values: d.activityProgress.map((b) => b.actualPct) }], [C.planned, C.achieved]);
  }
  k.sec('Concrete');
  s = k.slide('Concrete by building: planned, achieved and expected', { unit: 'm³', note: 'Total scope shown as a marker' });
  s.addChart([
    { type: k.pres.charts.BAR, data: [
      { name: 'Planned till date', labels: names, values: d.concreteByBuilding.map((b) => val(b.planned) ?? 0) },
      { name: 'Achieved', labels: names, values: d.concreteByBuilding.map((b) => val(b.achieved) ?? 0) },
      { name: 'Expected at planned finish', labels: names, values: d.concreteByBuilding.map((b) => val(b.expected) ?? 0) },
    ], options: { barDir: 'col', barGrouping: 'clustered', chartColors: [C.planned, C.achieved, C.expected], barGapWidthPct: 60, showValue: true, dataLabelPosition: 'outEnd', dataLabelFormatCode: '#,##0' } },
    { type: k.pres.charts.LINE, data: [{ name: 'Total scope', labels: names, values: d.concreteByBuilding.map((b) => val(b.total) ?? 0) }], options: { chartColors: [C.dark], lineSize: 0, lineDataSymbol: 'dash', lineDataSymbolSize: 28 } },
  ], { x: 0.55, y: 1.35, w: 12.2, h: 5.55, showLegend: true, legendPos: 'b', legendFontFace: 'Calibri', valGridLine: { color: C.line, size: 0.75 }, catGridLine: { style: 'none' }, valAxisLabelFormatCode: '#,##0', catAxisLabelColor: C.muted, valAxisLabelColor: C.muted, dataLabelFontSize: 9 });
  for (const c of d.concreteSCurves) {
    if (!c.points.length) continue;
    s = k.slide(`Concrete S-curve — ${c.building}`, { unit: 'm³ cumulative', note: `${STATUS[c.summary.status] || ''}${c.summary.expectedFinish ? ` · expected finish ${dlong(c.summary.expectedFinish)}` : ''}` });
    const labels = c.points.map((p) => (p.date === d.asOf ? 'As of' : mon(p.date.slice(0, 7))));
    k.line(s, labels, [{ name: 'Planned', color: C.planned, values: c.points.map((p) => p.planned) }, { name: 'Achieved', color: C.achieved, values: c.points.map((p) => p.achieved) }], [{ name: 'Expected', color: C.expected, values: c.points.map((p) => p.expected) }]);
  }

  k.sec('Slabs');
  s = k.slide('Slab area by building', { unit: 'm²' });
  k.bar(s, names, [
    { name: 'Planned till date', values: d.slabByBuilding.map((b) => b.planned) }, { name: 'Achieved', values: d.slabByBuilding.map((b) => b.achieved) },
    { name: 'Expected at planned finish', values: d.slabByBuilding.map((b) => b.expected) }, { name: 'Total scope', values: d.slabByBuilding.map((b) => b.total) },
  ], [C.planned, C.achieved, C.expected, C.plannedLight]);
  s = k.slide('Slab cycle: planned vs actual average', { unit: 'days per slab' });
  const cyc = d.slabCycle.byBuilding.filter((c) => c.average != null);
  k.bar(s, cyc.map((c) => c.building), [{ name: `Planned (${d.slabCycle.planned} days)`, values: cyc.map(() => d.slabCycle.planned) }, { name: 'Actual average', values: cyc.map((c) => c.average) }], [C.planned, C.achieved], { dataLabelFormatCode: '0.0' });
  for (const b of cyc) {
    const per = d.slabCycle.perSlab.filter((p) => p.building === b.building);
    s = k.slide(`Slab cycle per slab — ${b.building}`, { unit: 'days', note: `Average ${n(b.average)} days · 15-day reference line` });
    const labels = per.map((p) => `Slab ${p.slab ?? '?'}`);
    s.addChart([
      { type: k.pres.charts.BAR, data: [{ name: 'Actual cycle', labels, values: per.map((p) => p.days) }], options: { barDir: 'col', chartColors: [C.achieved], showValue: true, dataLabelPosition: 'outEnd', barGapWidthPct: 50 } },
      { type: k.pres.charts.LINE, data: [{ name: `Planned ${d.slabCycle.planned} days`, labels, values: per.map(() => d.slabCycle.planned) }], options: { chartColors: [C.behind], lineSize: 2, lineDataSymbol: 'none', lineDash: 'dash' } },
    ], { x: 0.55, y: 1.35, w: 12.2, h: 5.55, showLegend: true, legendPos: 'b', valAxisMinVal: 0, valGridLine: { color: C.line, size: 0.75 }, catGridLine: { style: 'none' }, catAxisLabelColor: C.muted, valAxisLabelColor: C.muted });
  }

  if (d.gantt.length) {
    k.sec('Program');
    const lateOnes = d.gantt.filter((g) => g.delay && g.delay.days > 0).map((g) => `${g.building} +${g.delay.days} d`);
    s = k.slide('Program: baseline vs expected', { note: `Red = days late · red line = today${lateOnes.length ? ` · handover late: ${lateOnes.join(', ')}` : ''}` });
    k.gantt(s, d.gantt.map((g) => ({ label: g.building, phases: g.phases })), d.programDate || d.today);
  }

  k.sec('Manpower');
  s = k.slide('CSR manpower', { unit: 'workers per day', note: `Period ${dshort(d.manpower.period.from)} – ${dshort(d.manpower.period.to)}` });
  k.table(s, ['Building', 'Trade', 'Planned work qty', 'CSR norm', 'Required', 'Available', 'Gap', 'Available %'],
    d.manpower.rows.map((r) => [k.cell(r.building), k.cell(r.tradeLabel), k.cell(r.plannedQtyText), k.cell(r.normText), k.cell(n(r.required)), k.cell(n(r.available)), k.cell(r.gap == null ? NR : n(r.gap)), k.ragCell(r.availablePct == null ? null : pct(r.availablePct), r.rag)]),
    { colW: [1.3, 1.3, 2.6, 2.6, 1.0, 1.0, 0.9, 1.5], fontSize: 10 });
  s = k.slide('Manpower: required vs available by building', { unit: 'workers per day (trades with a CSR norm)' });
  k.bar(s, d.manpower.byBuilding.map((b) => b.building), [{ name: 'Required (CSR)', values: d.manpower.byBuilding.map((b) => b.required) }, { name: 'Available', values: d.manpower.byBuilding.map((b) => b.available) }], [C.planned, C.achieved]);
  return k;
}

/* where a building stands today, from its progress (shared by both decks) */
const planText = (x) => (!x.planned ? 'not started' : x.planned.handover ? 'handed over' : `Phase ${x.planned.phase}`);
function statusLine(x) {
  if (x.completed) return `${x.building}: all phases finished.`;
  const pg = x.now.progress ? ` (${pct(x.now.progress.pct)} of ${x.now.progress.unit})` : '';
  const late = x.delayDays > 0 ? `handover expected ${dlong(x.expectedHandover)}, ${n(x.delayDays, 0)} days late${x.change?.week > 0 ? ` (+${n(x.change.week, 0)} in the last 7 days)` : x.change?.week < 0 ? ` (recovered ${n(-x.change.week, 0)} in the last 7 days)` : ''}` : 'on plan';
  return `${x.building}: in Phase ${x.now.phase} · ${x.now.name}${pg} while the plan says ${planText(x)}; day ${n(x.dayOfProject, 0)} of ${n(x.plannedDays, 0)}; ${late}.`;
}
function statusSlide(k, rows) {
  if (!rows?.length) return;
  const s = k.slide('Where each building stands today', { note: 'current phase from the progress (piles, slabs, phases marked finished), not from the baseline calendar' });
  k.table(s, ['Building', 'Now (from progress)', 'Progress', 'Plan for today', 'Day of project', 'Days left · planned', 'Days left · expected', 'Late by', 'Last 7 days'],
    rows.map((x) => [
      k.cell(x.building), k.cell(x.completed ? 'All finished' : `Phase ${x.now.phase} · ${x.now.name}`),
      k.cell(x.now?.progress ? `${pct(x.now.progress.pct)} · ${n(x.now.progress.done, 0)} / ${n(x.now.progress.total, 0)} ${x.now.progress.unit}` : x.completed ? '' : 'none reported'),
      k.ragCell(planText(x), x.behindBy > 0 ? 'red' : 'green'), k.cell(`${n(x.dayOfProject, 0)} of ${n(x.plannedDays, 0)}`),
      k.ragCell(x.daysLeftPlanned < 0 ? `due ${dshort(x.plannedHandover)} (−${n(-x.daysLeftPlanned, 0)})` : `${n(x.daysLeftPlanned, 0)} (${dshort(x.plannedHandover)})`, x.daysLeftPlanned < 0 ? 'red' : 'green'),
      k.cell(`${n(x.daysLeftExpected, 0)} (${dshort(x.expectedHandover)})`), k.ragCell(x.delayDays > 0 ? `${n(x.delayDays, 0)} days` : 'On plan', x.delayDays > 0 ? 'red' : 'green'),
      k.cell(x.change?.week == null ? NR : x.change.week > 0 ? `+${n(x.change.week, 0)} d` : x.change.week < 0 ? `−${n(-x.change.week, 0)} d` : 'no change'),
    ]), { colW: [1.3, 1.9, 1.6, 1.2, 1.1, 1.5, 1.4, 1.1, 1.1], fontSize: 10 });
}

/* ---------------- Building progress ---------------- */
function buildingDeck(d) {
  const b = d.building;
  const k = deck('building', d, `Building progress — ${b.name}`, `${b.project || ''} · Engineer: ${b.engineer || NR} · Start ${dlong(b.startDate)} · Planned finish ${dlong(b.plannedFinish)}`);
  const h = d.header;
  const st = h.status; // where the building stands today, from its progress
  let s = k.slide('Summary');
  k.kpiCards(s, [
    { label: 'Current phase (from progress)', value: st?.completed ? 'All finished' : h.phase ? `Phase ${h.phase.phase}` : b.auto ? 'From activities' : 'Not started', sub: st && !st.completed ? `${st.now.name}${st.now.progress ? ` · ${pct(st.now.progress.pct)} of ${st.now.progress.unit}` : ''} · plan: ${planText(st)}` : h.phase?.name || '', tone: st?.behindBy > 0 ? C.behind : undefined },
    { label: 'Overall % complete', value: pct(h.overallPct), sub: h.overallBasis === 'activities' ? `all activities, all floors · planned ${pct(h.overallPlannedPct)}` : 'Piles 20 % · concrete 40 % · slab area 40 %' },
    { label: 'Day of project', value: h.daysElapsed == null ? NR : `Day ${n(h.daysElapsed, 0)}`, sub: `${st ? `of ${n(st.plannedDays, 0)} planned · ` : ''}since ${dshort(b.startDate)}` },
    { label: 'Days left · planned', value: h.overdueDays > 0 ? `−${n(h.overdueDays, 0)}` : n(h.daysRemaining, 0), sub: h.overdueDays > 0 ? `handover was due ${dshort(b.plannedFinish)}` : `${n(h.workingDaysRemaining, 0)} working days to ${dshort(b.plannedFinish)}`, tone: h.overdueDays > 0 ? C.behind : undefined },
    ...(h.daysToExpected != null ? [{ label: 'Days left · expected', value: n(h.daysToExpected, 0), sub: `to ${dlong(h.expectedFinish)}${st?.delayDays > 0 ? ` · ${n(st.delayDays, 0)} days late` : ' · on plan'}`, tone: st?.delayDays > 0 ? C.behind : C.achieved }] : []),
  ]);
  const rows = Object.entries(d.metrics).filter(([, m]) => m.summary.total != null).map(([key, m]) => {
    const x = m.summary;
    const u = x.unit;
    return [k.cell({ piles: 'Piles', concrete: 'Concrete', slab: 'Slab area' }[key]), k.cell(`${n(x.total, 0)} ${u}`), k.cell(`${n(x.planned, 0)}`), k.cell(`${n(x.achieved, 0)}`), k.cell(`${n(x.balance, 0)}`), k.cell(n(x.strike, 2)), k.cell(x.asking === Infinity ? 'No days left' : n(x.asking, 2)), k.ragCell(STATUS[x.status] || NR, x.status), k.cell(dshort(x.expectedFinish))];
  });
  if (rows.length) s.addTable([['Quantity', 'Total', 'Planned till date', 'Achieved', 'Balance', 'Strike / day', 'Asking / day', 'Status', 'Expected finish'].map(k.hdr), ...rows], { x: 0.55, y: 3.45, w: 12.2, fontFace: FONT, fontSize: 11, border: { type: 'solid', pt: 0.5, color: C.line }, colW: [1.4, 1.4, 1.5, 1.2, 1.2, 1.2, 1.3, 1.4, 1.6] });

  // all activities of the building, all floors counted together
  const A = d.activities;
  if (A?.byType?.length) {
    // one table, the most behind first, each reason kept short; the chart over time only when there is a history
    k.sec('Activities (all floors)');
    const order = (a, z) => (z.behindFloors || 0) - (a.behindFloors || 0) || (a.variancePts ?? 0) - (z.variancePts ?? 0) || (a.actualPct ?? 0) - (z.actualPct ?? 0);
    const clip = (t, max) => (t && t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t || '');
    s = k.slide('Activities, all floors together', { note: `${A.overall.activities} activities on ${A.overall.floorCount} floor(s) · building ${pct(A.overall.actualPct)} done vs ${pct(A.overall.plannedPct)} planned · the most behind first` });
    k.table(s, ['Activity', 'Floors', 'Done', '% complete', 'Planned %', 'Behind', 'Last reason'],
      [...A.byType].sort(order).map((t) => [k.cell(t.activity), k.cell(n(t.floors, 0)), k.cell(t.measure === 'quantity' ? `${n(t.done)} / ${n(t.total)} ${t.unit || ''}` : 'avg of floors'), k.cell(pct(t.actualPct)), k.cell(pct(t.plannedPct)), k.ragCell(`${t.behindFloors} of ${t.floors}`, t.behindFloors ? 'red' : 'green'), k.cell(clip(t.lastReason?.text, 70))]),
      { colW: [2.4, 0.8, 1.8, 1.1, 1.1, 1.0, 4.0], fontSize: 10 });
    if (A.timeline?.length > 1) {
      s = k.slide('Building % complete over time (all activities, all floors)', { unit: '% complete' });
      k.line(s, A.timeline.map((p) => dshort(p.date)), [{ name: 'Planned', color: C.planned, values: A.timeline.map((p) => p.plannedPct) }, { name: 'Actual', color: C.achieved, values: A.timeline.map((p) => p.actualPct) }], []);
    }
  }
  if (d.concreteByFloor?.length) {
    k.sec('Concrete');
    s = k.slide('Concrete: where it was poured (building total = all floors)', { unit: 'm³' });
    const tot = (f) => d.concreteByFloor.reduce((x, r) => x + (Number(r[f]) || 0), 0);
    k.table(s, ['Floor', 'Concrete activities', 'Total m³', 'Planned till date', 'Achieved'],
      [...d.concreteByFloor.map((f) => [k.cell(f.floor), k.cell(f.activities.map((a) => a.activity).join(', ')), k.cell(n(f.total)), k.cell(f.planned == null ? 'no dates' : n(f.planned)), k.cell(n(f.achieved))]),
        [k.cell('Building total'), k.cell(''), k.cell(n(tot('total'))), k.cell(n(tot('planned'))), k.cell(n(tot('achieved')))]],
      { colW: [2.0, 4.6, 1.8, 1.9, 1.9], fontSize: 10 });
  }
  const label = { piles: 'Piling', concrete: 'Concrete (all floors)', slab: 'Slab area' };
  for (const [key, m] of Object.entries(d.metrics)) {
    if (!m.applicable || m.summary.notStarted) continue;
    if (m.summary.status === 'completed' && !m.monthly.some((r) => r.achieved)) continue; // finished before the daily records began
    const x = m.summary;
    const u = x.unit;
    k.sec(label[key]);
    s = k.slide(`${label[key]}: planned vs achieved`, { unit: u, note: `${STATUS[x.status] || ''}` });
    k.bar(s, ['Total', 'Planned till date', 'Achieved', 'Balance', 'Planned this month', 'Achieved this month'], [{ name: label[key], values: [x.total, x.planned, x.achieved, x.balance, m.plannedThisMonth, m.achievedThisMonth] }], [C.planned], { showLegend: false, chartColors: [C.plannedLight, C.planned, C.achieved, C.behind, C.planned, C.achieved], invertedColors: undefined });
    if (m.sCurve.length) {
      s = k.slide(`${label[key]}: S-curve`, { unit: `${u} cumulative`, note: x.expectedFinish ? `Expected finish ${dlong(x.expectedFinish)}` : '' });
      k.line(s, m.sCurve.map((p) => (p.date === d.asOf ? 'As of' : mon(p.date.slice(0, 7)))), [{ name: 'Planned', color: C.planned, values: m.sCurve.map((p) => p.planned) }, { name: 'Achieved', color: C.achieved, values: m.sCurve.map((p) => p.achieved) }], [{ name: 'Expected', color: C.expected, values: m.sCurve.map((p) => p.expected) }]);
    }
    if (m.monthly.length) {
      s = k.slide(`${label[key]}: monthly planned vs achieved`, { unit: u });
      k.bar(s, m.monthly.map((r) => mon(r.month)), [{ name: 'Planned', values: m.monthly.map((r) => r.planned) }, { name: 'Achieved', values: m.monthly.map((r) => r.achieved) }], [C.planned, C.achieved]);
    }
    if (m.rateTrend.length) {
      s = k.slide(`${label[key]}: asking rate vs strike rate`, { unit: `${u} per working day`, note: `Now: ${STATUS[x.status] || ''}` });
      k.line(s, m.rateTrend.map((p) => dshort(p.date)), [{ name: 'Strike rate (actual)', color: C.achieved, values: m.rateTrend.map((p) => p.strike) }, { name: 'Asking rate (required)', color: C.behind, values: m.rateTrend.map((p) => p.asking) }], [], { valAxisLabelFormatCode: '#,##0.0' });
    }
    if (m.monthly.length) {
      s = k.slide(`${label[key]}: monthly log`, { unit: u });
      k.table(s, ['Month', 'Planned', 'Achieved', '%', 'Strike', 'Asking', 'Status', 'Key remarks from chats'], m.monthly.map((r) => [k.cell(mon(r.month)), k.cell(n(r.planned)), k.cell(n(r.achieved)), k.cell(pct(r.pct)), k.cell(n(r.strike, 2)), k.cell(n(r.asking, 2)), k.ragCell(STATUS[r.status] || NR, r.status), k.cell(r.remarks.join('; ') || '—')]), { colW: [1.0, 1.1, 1.1, 0.8, 0.9, 0.9, 1.1, 5.3], fontSize: 10 });
    }
    if (m.forecast.length) {
      s = k.slide(`${label[key]}: 3-month rolling forecast`, { unit: u });
      k.table(s, ['Month', 'Working days', 'Planned (program)', 'Forecast at current strike rate', 'Required to finish on time'], m.forecast.map((f) => [k.cell(mon(f.month)), k.cell(n(f.workingDays, 0)), k.cell(n(f.planned)), k.cell(n(f.forecast)), k.cell(n(f.required))]), { colW: [2, 1.8, 2.6, 3.0, 2.8] });
      s.addChart(k.pres.charts.BAR, [{ name: 'Planned', labels: m.forecast.map((f) => mon(f.month)), values: m.forecast.map((f) => val(f.planned) ?? 0) }, { name: 'Forecast', labels: m.forecast.map((f) => mon(f.month)), values: m.forecast.map((f) => val(f.forecast) ?? 0) }, { name: 'Required', labels: m.forecast.map((f) => mon(f.month)), values: m.forecast.map((f) => val(f.required) ?? 0) }],
        { x: 0.55, y: 3.3, w: 12.2, h: 3.6, barDir: 'col', barGrouping: 'clustered', chartColors: [C.planned, C.expected, C.behind], showLegend: true, legendPos: 'b', showValue: true, dataLabelPosition: 'outEnd', dataLabelFormatCode: '#,##0', valGridLine: { color: C.line, size: 0.75 }, catGridLine: { style: 'none' }, dataLabelFontSize: 9 });
    }
  }

  if (!b.auto) {
  k.sec('Invoice');
  const inv = d.invoice;
  s = k.slide('Invoice: planned vs actual', { unit: '₹ crore', note: `This month ${cr(inv.thisMonth)} · cumulative ${cr(inv.cumulative)} vs planned ${cr(inv.plannedCumulative)}` });
  const ml = inv.monthly.map((r) => mon(r.month));
  const toCr = (v) => (v == null ? null : Math.round((v / 1e7) * 100) / 100);
  s.addChart([
    { type: k.pres.charts.BAR, data: [{ name: 'Planned', labels: ml, values: inv.monthly.map((r) => toCr(r.planned) ?? 0) }, { name: 'Actual', labels: ml, values: inv.monthly.map((r) => toCr(r.actual) ?? 0) }], options: { barDir: 'col', barGrouping: 'clustered', chartColors: [C.planned, C.achieved], barGapWidthPct: 60 } },
    { type: k.pres.charts.LINE, data: [{ name: 'Cumulative planned', labels: ml, values: inv.monthly.map((r) => toCr(r.cumPlanned)) }, { name: 'Cumulative actual', labels: ml, values: inv.monthly.map((r) => toCr(r.cumActual)) }], options: { chartColors: [C.plannedLight, C.achieved], lineSize: 2, lineDataSymbol: 'circle', secondaryValAxis: true, secondaryCatAxis: true } },
  ], { x: 0.55, y: 1.35, w: 12.2, h: 5.55, showLegend: true, legendPos: 'b', displayBlanksAs: 'gap', valGridLine: { color: C.line, size: 0.75 }, catGridLine: { style: 'none' },
    valAxes: [{ showValAxisTitle: true, valAxisTitle: 'Monthly (₹ cr)', valAxisLabelFormatCode: '0.0' }, { showValAxisTitle: true, valAxisTitle: 'Cumulative (₹ cr)', valAxisLabelFormatCode: '0.0', valGridLine: { style: 'none' } }],
    catAxes: [{ catAxisTitle: 'Month' }, { catAxisHidden: true }] });

  k.sec('Resources');
  const mep = d.labourMep?.shown ? d.labourMep : null; // MEP labour is shown apart from the civil labour
  s = k.slide(mep ? 'Civil labour by trade' : 'Labour by trade', { unit: 'workers', note: d.labour.latestDate ? `Today = ${dshort(d.labour.latestDate)}` : 'No report for today yet' });
  k.table(s, ['Trade', 'Today', 'Average this month', 'Required (CSR)', 'Gap', 'Available %'], d.labour.rows.map((r) => [k.cell(r.tradeLabel), k.cell(r.today == null ? NR : n(r.today, 0)), k.cell(n(r.avgMonth)), k.cell(r.required == null ? 'No CSR norm' : n(r.required)), k.cell(r.gap == null ? '—' : n(r.gap)), k.ragCell(r.availablePct == null ? '—' : pct(r.availablePct), r.rag)]), { colW: [2.4, 1.6, 2.2, 2.2, 1.6, 2.2] });
  const trend = d.labour.trend.filter((t) => t.total != null);
  if (trend.length) {
    s = k.slide(mep ? 'Civil labour trend (last 60 days)' : 'Labour trend (last 60 days)', { unit: 'workers per day' });
    k.line(s, trend.map((t) => dshort(t.date)), [{ name: 'Total workers', color: C.achieved, values: trend.map((t) => t.total) }], [], { showLegend: false });
  }
  if (mep) {
    const who = mep.todayBy.map((x) => `${x.name} (${x.work}) ${n(x.total, 0)}`).join(' · ');
    s = k.slide('MEP labour by trade (HVAC · fire fighting · PHE · electrical)', { unit: 'workers', note: mep.latestDate ? `Today = ${dshort(mep.latestDate)} · ${n(mep.today, 0)} workers${who ? ` · ${who}` : ''}` : 'No MEP labour given today yet' });
    k.table(s, ['Trade', 'Today', 'Average this month'], mep.rows.map((r) => [k.cell(r.tradeLabel), k.cell(r.today == null ? NR : n(r.today, 0)), k.cell(r.avgMonth == null ? NR : n(r.avgMonth))]), { colW: [5, 3.5, 3.7] });
    const mt = mep.trend.filter((t) => t.total != null);
    if (mt.length) {
      s = k.slide('MEP labour trend (last 60 days)', { unit: 'workers per day' });
      k.line(s, mt.map((t) => dshort(t.date)), [{ name: 'MEP workers', color: C.achieved, values: mt.map((t) => t.total) }], [], { showLegend: false });
    }
  }
  s = k.slide('Plant & machinery', { note: d.pm.date ? `Latest report ${dshort(d.pm.date)}` : 'No report yet' });
  k.table(s, ['Equipment', 'Planned', 'On site', 'Working', 'Breakdown', 'Utilisation %'], d.pm.rows.map((r) => [k.cell(r.type), k.cell(r.planned == null ? '—' : n(r.planned, 0)), k.cell(r.onSite == null ? NR : n(r.onSite, 0)), k.cell(r.working == null ? NR : n(r.working, 0)), k.cell(r.breakdown == null ? NR : n(r.breakdown, 0)), k.ragCell(r.utilisation == null ? '—' : pct(r.utilisation), r.rag)]), { colW: [3, 1.8, 1.8, 1.8, 1.8, 2] });

  if (d.concreteByElement.length) {
    s = k.slide('Concrete by element (from daily records)', { unit: 'm³' });
    k.bar(s, d.concreteByElement.map((e) => e.element), [{ name: 'Concrete', values: d.concreteByElement.map((e) => e.qty) }], [C.achieved], { showLegend: false });
  }
  if (d.slabCycle.cycles.length) {
    s = k.slide('Slab cycle per slab', { unit: 'days', note: `Average ${n(d.slabCycle.average)} days · planned ${d.slabCycle.planned} · expected structure completion ${dlong(d.slabCycle.expectedStructureCompletion)}` });
    const labels = d.slabCycle.cycles.map((c) => `Slab ${c.slab ?? '?'}`);
    s.addChart([
      { type: k.pres.charts.BAR, data: [{ name: 'Actual cycle', labels, values: d.slabCycle.cycles.map((c) => c.days) }], options: { barDir: 'col', chartColors: [C.achieved], showValue: true, dataLabelPosition: 'outEnd' } },
      { type: k.pres.charts.LINE, data: [{ name: `Planned ${d.slabCycle.planned} days`, labels, values: labels.map(() => d.slabCycle.planned) }], options: { chartColors: [C.behind], lineSize: 2, lineDataSymbol: 'none', lineDash: 'dash' } },
    ], { x: 0.55, y: 1.35, w: 12.2, h: 5.55, showLegend: true, legendPos: 'b', valAxisMinVal: 0, valGridLine: { color: C.line, size: 0.75 }, catGridLine: { style: 'none' } });
  }
  }
  if (d.gantt.length) {
    const pd = d.programDelay;
    s = k.slide('Program: baseline vs expected', { note: `Red = days late · red line = today${pd ? ` · handover planned ${dshort(pd.plannedHandover)}, expected ${dshort(pd.expectedHandover)}${pd.days > 0 ? ` (+${pd.days} days${pd.change?.week > 0 ? `, +${pd.change.week} in the last 7 days` : ''})` : ' (on plan)'}` : ''}` });
    k.gantt(s, [{ label: b.name, phases: d.gantt }], d.programDate || d.today);
  }
  s = k.slide('Open hindrances');
  k.table(s, ['Hindrance', 'Raised on', 'Days open', 'Responsible'], d.hindrances.map((x) => [k.cell(x.description), k.cell(dlong(x.raisedOn)), k.cell(n(x.daysOpen, 0)), k.cell(x.responsible || '—')]), { colW: [6.5, 2, 1.5, 2.2] });
  return k;
}

/* ---------------- Constraints ---------------- */
function constraintsDeck(d) {
  const k = deck('constraints', d, 'Constraints dashboard', `Constraints reported by the site engineers · ${dlong(d.from)} – ${dlong(d.to)}`);
  const q = d.kpis;
  let s = k.slide('Summary');
  k.kpiCards(s, [
    { label: 'Constraints reported', value: n(q.reports, 0), sub: `${n(q.types, 0)} constraint types` },
    { label: 'Recurring daily', value: n(q.daily, 0), sub: `${n(q.every23, 0)} every 2–3 days · ${n(q.weekly, 0)} weekly`, tone: q.daily ? C.behind : C.achieved },
    { label: 'Still active', value: n(q.active, 0), sub: 'reported in the last 7 days and recurring', tone: q.active ? C.behind : C.achieved },
    { label: 'Top category', value: q.topCategory ? q.topCategory.label : '—', sub: q.topCategory ? `${q.topCategory.reports} reports` : '' },
  ]);
  k.bullets(s, d.types.filter((t) => t.frequency !== 'once').slice(0, 8).map((t) => `${t.label} (${t.categoryLabel}) — ${t.frequencyLabel.toLowerCase()}: ${t.days} days, last ${dshort(t.lastSeen)}${t.buildings.length ? ` · ${t.buildings.join(', ')}` : ''}`));
  s = k.slide('Constraints by category', { unit: 'times reported' });
  k.bar(s, d.byCategory.map((c) => c.label), [{ name: 'Times reported', values: d.byCategory.map((c) => c.reports) }], [C.behind]);
  s = k.slide('How often constraints come back', { unit: 'constraint types', note: 'Daily · Every 2–3 days · Weekly · Monthly · Once' });
  k.bar(s, d.byFrequency.map((b) => b.label), [{ name: 'Constraint types', values: d.byFrequency.map((b) => b.types) }, { name: 'Reports', values: d.byFrequency.map((b) => b.reports) }], [C.behind, C.plannedLight]);
  if (d.trend.series.length) {
    s = k.slide('Weekly trend by category', { unit: 'reports per week' });
    const pal = [C.behind, C.expected, C.planned, C.achieved, '8E6BB8'];
    k.line(s, d.trend.weeks.map((w) => dshort(w)), d.trend.series.map((x, i) => ({ name: x.label, color: pal[i % pal.length], values: x.values })), []);
  }
  s = k.slide('Constraint types and how often they recur', { note: 'sorted: daily first' });
  k.table(s, ['Constraint', 'Category', 'How often', 'Days', 'Reports', 'First', 'Last', 'Where', 'What the engineers said'],
    d.types.map((t) => [k.cell(t.label + (t.building ? ` · ${t.building}` : '')), k.cell(t.categoryLabel), k.ragCell(t.frequencyLabel, { daily: 'red', every_2_3_days: 'red', weekly: 'amber', monthly: 'green' }[t.frequency]), k.cell(n(t.days, 0)), k.cell(n(t.reports, 0)), k.cell(dshort(t.firstSeen)), k.cell(dshort(t.lastSeen)),
      k.cell([t.buildings.join(', '), t.floors.length ? t.floors.join(', ') : ''].filter(Boolean).join(' · ') || '—'), k.cell(t.examples.slice(-1)[0] || '')]),
    { colW: [2.0, 1.3, 1.2, 0.6, 0.7, 0.8, 0.8, 1.9, 2.9], fontSize: 9.5 });
  return k;
}

const BUILDERS = { portfolio: portfolioDeck, building: buildingDeck, constraints: constraintsDeck };

async function buildDashboardPpt(kind, data) {
  const k = BUILDERS[kind](data);
  const buffer = Buffer.from(await k.pres.write({ outputType: 'arraybuffer' }));
  const tag = kind === 'building' ? data.building.name.replace(/[^\w-]+/g, '-') : kind;
  return { buffer, fileName: `Site-${tag}-dashboard-${data.asOf}.pptx` };
}

module.exports = { buildDashboardPpt };
