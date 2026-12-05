/* Test fixture only: sample projects and records used by the automated tests. The app itself never adds this data. */
/**
 * Sample data used by `npm run seed` and the browser demo.
 * Everything here is example data and is labelled as such; the app never invents project data.
 */
const P = require('../../src/services/planning');
const { seedBuildings } = require('./buildingSample');

const dayAt = (key, hourUtc = 12) => new Date(`${key}T${String(hourUtc).padStart(2, '0')}:00:00.000Z`);

async function seedSample(M, { hash, adminEmail = 'admin@site.local', adminPassword = 'Admin@12345', engineerPassword = 'Engineer@123' } = {}) {
  const today = P.dayKey();
  const wd = [1, 2, 3, 4, 5, 6];
  const prevWorking = (k, n) => { let x = k; for (let i = 0; i < n; i++) x = P.previousWorkingDay(x, wd); return x; };

  const bcp = await M.Project.create({
    code: 'BCP-01', name: 'Building Construction Project', client: 'Sample Developers Pvt Ltd', location: 'Pune, Maharashtra',
    description: 'Sample project: residential tower on bored piles.',
    plannedStart: dayAt(prevWorking(today, 40)), plannedFinish: dayAt(P.addDaysKey(today, 420)),
    buildings: [{ name: 'Tower A', floors: ['Foundation', 'Ground Floor', 'First Floor'] }, { name: 'Tower B', floors: ['Foundation', 'Ground Floor'] }, { name: 'Site', floors: ['General'] }],
    settings: { workingDays: wd, checks: 'combined', autoRound: { enabled: false, time: '18:00', channel: 'chat' } },
  });
  const mc = await M.Project.create({
    code: 'MC-01', name: 'Medical College', client: 'State Health Department', location: 'Nagpur',
    buildings: [{ name: 'Hospital', floors: ['Ground Floor', 'First Floor', 'Second Floor'] }, { name: 'Academic Block', floors: ['Ground Floor', 'First Floor'] }],
    settings: { workingDays: wd, checks: 'combined' },
  });

  const [admin, amit, rahul, priya] = await M.User.create([
    { name: 'Anil Mehta', email: adminEmail, role: 'admin', designation: 'Project Manager', passwordHash: await hash(adminPassword), approvedAt: new Date() },
    { name: 'Amit Kumar', email: 'amit@site.local', phone: '+91 98000 00003', role: 'engineer', designation: 'Site Engineer (Piling)', language: 'english', projects: [bcp._id], passwordHash: await hash(engineerPassword), approvedAt: new Date() },
    { name: 'Rahul Sharma', email: 'rahul@site.local', phone: '+91 98000 00001', role: 'engineer', designation: 'Site Engineer', language: 'english', projects: [mc._id, bcp._id], passwordHash: await hash(engineerPassword), approvedAt: new Date() },
    { name: 'Priya Verma', email: 'priya@site.local', phone: '+91 98000 00002', role: 'engineer', designation: 'Site Engineer', language: 'hindi', projects: [mc._id], passwordHash: await hash(engineerPassword), approvedAt: new Date() },
  ]);

  // ----- Building Construction Project: quantity activities with targets -----
  const pileStart = prevWorking(today, 24);
  const pileHistory = [18, 21, 20, 17, 20, 22, 19]; // last 7 working days (sample)
  const pileBefore = 450 - pileHistory.reduce((a, b) => a + b, 0);
  const pile = await M.WorkItem.create({
    project: bcp._id, building: 'Tower A', floor: 'Foundation', activity: 'Pile Installation', code: 'PIL-01', category: 'structure',
    measure: 'quantity', quantity: 1216, unit: 'piles', completedQuantity: 450, dailyTarget: 20, progress: 37,
    plannedStart: dayAt(pileStart), plannedDate: dayAt(P.addDaysKey(today, 50)), status: 'in_progress',
    responsibleEngineer: amit._id, responsiblePerson: 'Piling subcontractor: Sample Foundations',
    lastUpdateAt: dayAt(prevWorking(today, 1)), progressUpdatedAt: dayAt(prevWorking(today, 1)), lastDailyQuantity: 19, tomorrowTarget: 20,
  });
  let cum = pileBefore;
  for (let i = 0; i < pileHistory.length; i++) {
    const key = prevWorking(today, pileHistory.length - i);
    const prev = cum;
    cum += pileHistory[i];
    await M.ProgressUpdate.create({
      project: bcp._id, activity: pile._id, engineer: amit._id, source: 'admin', date: key, reportedAt: dayAt(key, 13), activityName: 'Pile Installation',
      measure: 'quantity', unit: 'piles', totalQuantity: 1216, previousQuantity: prev, todayQuantity: pileHistory[i], cumulativeQuantity: cum, remainingQuantity: 1216 - cum,
      plannedTarget: 20, shortfall: 20 - pileHistory[i], delayed: pileHistory[i] < 20, delayReason: pileHistory[i] < 20 ? 'Sample: rig shifting between pile groups' : undefined,
      delayCategory: pileHistory[i] < 20 ? 'machinery' : undefined, confirmation: 'confirmed', notes: 'Sample history',
    });
  }
  await M.WorkItem.create([
    {
      project: bcp._id, building: 'Tower A', floor: 'Foundation', activity: 'Pile Cap Excavation', code: 'EXC-02', measure: 'quantity', quantity: 900, unit: 'cum',
      completedQuantity: 210, dailyTarget: 30, progress: 23.3, plannedStart: dayAt(prevWorking(today, 8)), plannedDate: dayAt(P.addDaysKey(today, 30)), status: 'in_progress',
      responsibleEngineer: amit._id, lastUpdateAt: dayAt(prevWorking(today, 1)), lastDailyQuantity: 28,
    },
    {
      project: bcp._id, building: 'Site', floor: 'General', activity: 'Site Office & Labour Camp', measure: 'percent', progress: 60, status: 'in_progress',
      plannedStart: dayAt(prevWorking(today, 20)), plannedDate: dayAt(P.addDaysKey(today, 10)), responsibleEngineer: rahul._id, progressUpdatedAt: dayAt(prevWorking(today, 2)),
    },
  ]);
  await M.OpenItem.create({
    project: bcp._id, building: 'Tower A', floor: 'Foundation', engineer: amit._id, workItem: pile._id, category: 'machinery',
    description: 'Arrange a standby piling rig for the north pile group', responsible: 'Plant & Machinery team', dueDate: dayAt(P.addDaysKey(today, 2)), confirmation: 'confirmed',
  });

  // ----- Medical College: % activities (original example) -----
  const loc = { project: mc._id, building: 'Academic Block', floor: 'First Floor' };
  const slab = await M.Milestone.create({ ...loc, name: 'Slab casting', plannedDate: dayAt(P.addDaysKey(today, 3)) });
  await M.WorkItem.create([
    { ...loc, activity: 'Shuttering', quantity: 1200, unit: 'sqm', progress: 70, status: 'in_progress', progressUpdatedAt: dayAt(prevWorking(today, 1)), plannedDate: dayAt(P.addDaysKey(today, 1)), milestone: slab._id, responsibleEngineer: rahul._id },
    { ...loc, activity: 'Reinforcement', quantity: 1200, unit: 'sqm', progress: 50, status: 'in_progress', progressUpdatedAt: dayAt(prevWorking(today, 1)), plannedDate: dayAt(P.addDaysKey(today, 2)), milestone: slab._id, responsibleEngineer: rahul._id },
  ]);

  await M.Message.create([
    { engineer: amit._id, sender: admin._id, senderRole: 'admin', text: 'Amit, please keep the pile rig maintenance schedule ready for this week.', readByAdminAt: new Date(), readByEngineerAt: new Date() },
    { engineer: amit._id, sender: amit._id, senderRole: 'engineer', text: 'Yes sir, maintenance of rig 2 is planned on Saturday.', readByEngineerAt: new Date() },
  ]);

  // ----- Dashboards: Hospital, Tower A, Tower B with four months of daily checklist records -----
  const buildings = await seedBuildings(M, { hash, engineerPassword, projects: { bcp, mc }, today });

  // ----- A building tracked only through activities: concrete in m³ on several floors -----
  // (shows on the construction dashboards as one building: all floors added together)
  const ext = await M.Project.create({
    name: 'Hospital Extension', code: 'HX-01', client: 'State Health Dept', location: 'Pune',
    buildings: [{ name: 'Hospital 1B', floors: ['1st Floor', '2nd Floor', '3rd Floor'] }],
  });
  const conc = [
    // [day offset, m³ poured, what the engineer said held it up]
    ['1st Floor', 'Beam & slab concreting', 220, -75, -45, [[-70, 60], [-62, 55, 'RMC late aaya, pour 3 ghante late'], [-55, 50, 'baarish ki wajah se pour roka'], [-48, 55]]],
    ['2nd Floor', 'Beam & slab concreting', 220, -45, -10, [[-40, 45, 'concrete pump breakdown'], [-33, 50], [-26, 40, 'RMC late aaya'], [-19, 35, 'RMC late aaya, plant mein breakdown']]],
    ['3rd Floor', 'Column concreting', 90, -15, 25, [[-12, 15, 'shuttering plate kam hai'], [-8, 12, 'RMC late aaya'], [-4, 10, 'labour kam hai, carpenters nahi aaye']]],
  ];
  for (const [floor, activity, quantity, s0, f0, hist] of conc) {
    let cum = 0;
    const days = hist.map(([d, q, why]) => { cum += q; return { date: P.previousWorkingDay(P.addDaysKey(today, d + 1)), q, cum, why }; });
    const wi = await M.WorkItem.create({
      project: ext._id, building: 'Hospital 1B', floor, activity, measure: 'quantity', quantity, unit: 'cum', completedQuantity: cum,
      progress: Math.round((cum / quantity) * 100), status: cum >= quantity ? 'completed' : 'in_progress',
      plannedStart: dayAt(P.addDaysKey(today, s0)), plannedDate: dayAt(P.addDaysKey(today, f0)), progressUpdatedAt: dayAt(days[days.length - 1].date),
    });
    await M.ProgressUpdate.insertMany(days.map((x, i) => ({
      project: ext._id, activity: wi._id, source: 'ai_conversation', date: x.date, reportedAt: dayAt(x.date), activityName: activity, measure: 'quantity', unit: 'cum',
      totalQuantity: quantity, previousQuantity: i ? days[i - 1].cum : 0, todayQuantity: x.q, cumulativeQuantity: x.cum, remainingQuantity: quantity - x.cum, confirmation: 'confirmed',
      ...(x.why ? { delayed: true, delayReason: x.why } : {}),
    })));
  }
  await M.WorkItem.create({ project: ext._id, building: 'Hospital 1B', floor: '2nd Floor', activity: 'HVAC ducting', measure: 'percent', progress: 20, status: 'in_progress' });
  await M.OpenItem.create({ project: ext._id, building: 'Hospital 1B', floor: '3rd Floor', category: 'safety', description: 'No edge protection at slab edge', responsible: 'Safety officer', raisedOn: P.addDaysKey(today, -5), createdAt: dayAt(P.addDaysKey(today, -5)), dueDate: dayAt(P.addDaysKey(today, -2)), status: 'open', confirmation: 'confirmed' });

  return { admin, engineers: [amit, rahul, priya], buildingEngineers: buildings.map((b) => b.engineer), buildings: buildings.map((b) => b.building), projects: [bcp, mc, ext], adminEmail, adminPassword, engineerPassword };
}

module.exports = { seedSample };
