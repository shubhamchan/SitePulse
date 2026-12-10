/**
 * Planning maths shared by the question engine, dashboard and reports.
 * Pure functions: everything comes from the activity data stored by the admin.
 */
const DAY_MS = 864e5;
const tz = () => process.env.APP_TIMEZONE || 'Asia/Kolkata';
const DEFAULT_WORKING_DAYS = [1, 2, 3, 4, 5, 6]; // Mon–Sat

/** 'YYYY-MM-DD' for a date in the app time zone. */
function dayKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz(), year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(date));
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
const keyToDate = (key) => new Date(`${key}T00:00:00Z`);
const weekday = (key) => keyToDate(key).getUTCDay();
const addDaysKey = (key, n) => new Date(keyToDate(key).getTime() + n * DAY_MS).toISOString().slice(0, 10);

function isWorkingDay(key, workingDays = DEFAULT_WORKING_DAYS) {
  return (workingDays && workingDays.length ? workingDays : DEFAULT_WORKING_DAYS).includes(weekday(key));
}

/** Working days from startKey to endKey, both included (0 if end < start). */
function workingDaysBetween(startKey, endKey, workingDays) {
  if (!startKey || !endKey || endKey < startKey) return 0;
  let n = 0;
  for (let k = startKey; k <= endKey; k = addDaysKey(k, 1)) if (isWorkingDay(k, workingDays)) n += 1;
  return n;
}

/** Previous working day before `key`. */
function previousWorkingDay(key, workingDays) {
  let k = addDaysKey(key, -1);
  for (let i = 0; i < 14 && !isWorkingDay(k, workingDays); i++) k = addDaysKey(k, -1);
  return k;
}
function nextWorkingDay(key, workingDays) {
  let k = addDaysKey(key, 1);
  for (let i = 0; i < 14 && !isWorkingDay(k, workingDays); i++) k = addDaysKey(k, 1);
  return k;
}

const isQuantity = (a) => a && a.measure === 'quantity' && Number(a.quantity) > 0;
const num = (v) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));

/** The admin's target for a given day (date-specific target first, then the default daily target). */
function targetFor(activity, key, workingDays) {
  if (!activity) return null;
  const specific = (activity.dailyTargets || []).find((t) => t.date === key);
  if (specific) return num(specific.quantity);
  if (!isWorkingDay(key, workingDays)) return 0;
  return num(activity.dailyTarget);
}

function percentOf(activity) {
  if (isQuantity(activity)) return Math.min(100, Math.round(((num(activity.completedQuantity) || 0) / Number(activity.quantity)) * 1000) / 10);
  return num(activity.progress) || 0;
}

/**
 * Planned cumulative progress by the end of `key` (quantity for quantity activities, % otherwise).
 * Uses the daily target from the planned start when available, otherwise a straight line from
 * planned start to planned finish. Returns null when the admin has not entered enough plan data.
 */
function plannedToDate(activity, key, workingDays) {
  if (!activity) return null;
  const startKey = activity.plannedStart ? dayKey(activity.plannedStart) : null;
  const finishKey = activity.plannedDate ? dayKey(activity.plannedDate) : null;
  if (isQuantity(activity)) {
    const total = Number(activity.quantity);
    if (startKey && key < startKey) return 0;
    if (startKey && num(activity.dailyTarget)) {
      let planned = 0;
      for (let k = startKey; k <= key && planned < total; k = addDaysKey(k, 1)) planned += targetFor(activity, k, workingDays) || 0;
      return Math.min(total, planned);
    }
    if (startKey && finishKey) {
      const all = workingDaysBetween(startKey, finishKey, workingDays) || 1;
      return Math.min(total, Math.round((total * workingDaysBetween(startKey, key, workingDays)) / all));
    }
    return null;
  }
  if (startKey && finishKey) {
    if (key < startKey) return 0;
    const all = workingDaysBetween(startKey, finishKey, workingDays) || 1;
    return Math.min(100, Math.round((100 * workingDaysBetween(startKey, key, workingDays)) / all));
  }
  return null;
}

/** Schedule position of an activity on a day. */
function scheduleStatus(activity, key = dayKey(), workingDays) {
  const actual = isQuantity(activity) ? num(activity.completedQuantity) || 0 : num(activity.progress) || 0;
  const planned = plannedToDate(activity, key, workingDays);
  const variance = planned === null ? null : Math.round((actual - planned) * 10) / 10;
  const daily = num(activity.dailyTarget);
  const daysBehind = variance !== null && variance < 0 && daily ? Math.ceil(-variance / daily) : variance !== null && variance < 0 && !isQuantity(activity) ? null : 0;
  const finishKey = activity.plannedDate ? dayKey(activity.plannedDate) : null;
  const completed = activity.status === 'completed' || (isQuantity(activity) && actual >= Number(activity.quantity));
  const overdue = !completed && finishKey && key > finishKey;
  // "behind" when more than one day of work (or 5 %) behind plan
  const tolerance = isQuantity(activity) ? (daily || Number(activity.quantity) * 0.02) : 5;
  const behind = !completed && (overdue || (variance !== null && variance < -tolerance));
  return { actual, planned, variance, daysBehind, behind: Boolean(behind), overdue: Boolean(overdue), completed: Boolean(completed), percent: percentOf(activity) };
}

/** Expected finish date from the remaining work and a production rate. */
function forecastFinish(activity, ratePerDay, fromKey = dayKey(), workingDays) {
  if (!isQuantity(activity) || !ratePerDay || ratePerDay <= 0) return null;
  let remaining = Number(activity.quantity) - (num(activity.completedQuantity) || 0);
  if (remaining <= 0) return fromKey;
  let k = fromKey;
  for (let i = 0; i < 3650 && remaining > 0; i++) {
    k = nextWorkingDay(k, workingDays);
    remaining -= ratePerDay;
  }
  return k;
}

/**
 * The engineer gave a date for something (a completion date, a recovery date, an issue's resolution date).
 * It is not asked about every day; it is asked:
 *  - on the date, and every time after it;
 *  - in between, to see how far it has got: every 6 days (5–7) when the date was more than a month away,
 *    every 3 days (2–4) when it was 10–30 days away; a date less than 10 days away is asked on the date only.
 * givenAt = when the date was given; lastAt = when it was last asked about (whichever is later counts).
 */
const CHECK_IN = { longDays: 30, longEvery: 6, midDays: 10, midEvery: 3 };
const daysApart = (a, b) => Math.round((keyToDate(b) - keyToDate(a)) / DAY_MS);
function checkInEvery(givenKey, dueKey) {
  const span = daysApart(givenKey, dueKey);
  return span > CHECK_IN.longDays ? CHECK_IN.longEvery : span >= CHECK_IN.midDays ? CHECK_IN.midEvery : null;
}
function checkInDue({ date, givenAt, lastAt, today }) {
  if (!date) return true;
  const todayKey = today || dayKey();
  const due = dayKey(date);
  if (todayKey >= due) return true;
  const given = dayKey(givenAt || lastAt || todayKey);
  const every = checkInEvery(given, due);
  if (!every) return false;
  const last = [givenAt, lastAt].filter(Boolean).map((d) => dayKey(d)).sort().pop() || given;
  return daysApart(last, todayKey) >= every;
}

module.exports = {
  dayKey, keyToDate, addDaysKey, isWorkingDay, workingDaysBetween, previousWorkingDay, nextWorkingDay,
  isQuantity, targetFor, percentOf, plannedToDate, scheduleStatus, forecastFinish, DEFAULT_WORKING_DAYS,
  checkInDue, checkInEvery, CHECK_IN, daysApart,
};
