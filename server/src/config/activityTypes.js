/**
 * Common site activities offered when the admin assigns work. Each has a default way of measuring progress:
 *  - "percent":  % complete (HVAC, plumbing, wiring, plastering, …) — no quantities needed
 *  - "quantity": total + unit + daily target (piles, excavation, …)
 * The admin can always switch an activity to the other way, or type any other activity name.
 * Concrete work is in m³ (cum) so the construction dashboards can add up a building's concrete over all floors.
 * Edit this list to match your company's activity names.
 */
const ACTIVITY_TYPES = [
  { trade: 'Foundation', items: [
    { name: 'Pile installation', measure: 'quantity', unit: 'piles' },
    { name: 'Excavation', measure: 'quantity', unit: 'cum' },
    { name: 'PCC', measure: 'quantity', unit: 'cum' },
    { name: 'Pile cap / raft concreting', measure: 'quantity', unit: 'cum' },
  ] },
  { trade: 'Structure', items: [
    { name: 'Column', measure: 'percent', unit: 'nos' },
    { name: 'Column concreting', measure: 'quantity', unit: 'cum' },
    { name: 'Shuttering', measure: 'percent', unit: 'sqm' },
    { name: 'Slab reinforcement', measure: 'percent', unit: 'MT' },
    { name: 'Beam & slab concreting', measure: 'quantity', unit: 'cum' },
    { name: 'Staircase', measure: 'percent' },
  ] },
  { trade: 'Masonry & plaster', items: [
    { name: 'Brickwork', measure: 'percent', unit: 'cum' },
    { name: 'Blockwork', measure: 'percent', unit: 'sqm' },
    { name: 'Internal plastering', measure: 'percent', unit: 'sqm' },
    { name: 'External plastering', measure: 'percent', unit: 'sqm' },
  ] },
  { trade: 'MEP services', items: [
    { name: 'Electrical conduiting', measure: 'percent' },
    { name: 'Electrical wiring', measure: 'percent' },
    { name: 'Plumbing', measure: 'percent' },
    { name: 'Drainage', measure: 'percent' },
    { name: 'HVAC ducting', measure: 'percent' },
    { name: 'HVAC piping', measure: 'percent' },
    { name: 'Fire fighting', measure: 'percent' },
    { name: 'Lift installation', measure: 'percent' },
  ] },
  { trade: 'Finishing', items: [
    { name: 'Waterproofing', measure: 'percent', unit: 'sqm' },
    { name: 'Flooring / tiling', measure: 'percent', unit: 'sqm' },
    { name: 'False ceiling', measure: 'percent', unit: 'sqm' },
    { name: 'Painting', measure: 'percent', unit: 'sqm' },
    { name: 'Doors & windows', measure: 'percent', unit: 'nos' },
  ] },
];

module.exports = { ACTIVITY_TYPES };
