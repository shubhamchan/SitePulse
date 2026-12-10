/** Where an action item belongs: its own building / floor, else those of its activity (populate workItem first). */
const R = require('./buildingRollup');

function placeOf(o) {
  const w = o.workItem && typeof o.workItem === 'object' ? o.workItem : null;
  const building = o.building || (w?.building ? R.baseBuilding(w.building) : '') || null;
  const floor = o.floor || (w ? R.floorOf(w) : '') || null;
  return { building, floor };
}

/** The item with { place } and its reporting engineer as { _id, name } (when populated). */
const withPlace = (o) => ({ ...o, place: placeOf(o) });

module.exports = { placeOf, withPlace };
