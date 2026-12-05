# Dashboard formulas and worked examples

Every formula and default assumption is in **`server/src/config/formulas.js`**. To use your own formulas, change a value in `DEFAULTS` or replace the body of a function there. The chat, the four dashboards and the PPT/PDF exports all call that module. Each example below is checked automatically by `server/test/formulas.test.js` (`npm test`).

**Conventions**
- A value that was not reported is stored as `null` and shown as **Not reported**, never as 0. A formula that needs a missing value returns "Not reported" too.
- *Working days elapsed* run from the start date up to and including the as-of date. *Working days left* run from the day after the as-of date up to and including the planned finish.

## Example building used below

| Item | Value |
|---|---|
| Start date | 1 Jan 2026, default 24-month program |
| Calendar | Sundays off, no holidays |
| Total piles | 600 |
| Concrete | 20,000 m³ total, 1,000 m³ already done before the chats started (baseline) |
| Slabs | 12 slabs × 1,000 m² |

Daily records from the chat:

| Date | Reported |
|---|---|
| 30 Mar | 3 piles, cumulative 178; 38 m³ pile concrete |
| 31 Mar | 4 piles (no cumulative given); 20 m³ pile concrete |
| 16 Jul, 2 Aug, 16 Aug | slabs 1, 2 and 3 completed |

## Defaults

| Setting | Default |
|---|---|
| Working days | 26 per month; Sundays off (`weeklyOff: [0]`) plus holidays (company list + each building's own) |
| Program | Phase 1 months 1–6 piling/foundation · Phase 2 months 7–12 structure · Phase 3 months 13–18 PHE/MEP · Phase 4 months 19–24 finishing. Editable per building |
| Planned spread | Piles over phase 1; concrete over phases 1–2; slab area by the slab cycle in phase 2. Monthly targets, when entered, replace this |
| Planned slab cycle | 15 days. Slab *n* completes on calendar day *n* × 15 of the structure phase |
| Status | Asking ≤ Strike → On track (green); up to 10 % higher → Watch (amber); more → Behind (red) |
| Safety targets | STS approval 100 %, on-time compliance 95 %. Amber within 10 points below the target |
| Manpower | Available ≥ 95 % of required green, ≥ 80 % amber, else red |
| P&M utilisation | ≥ 80 % green, ≥ 60 % amber, else red |
| CSR norms, P&M types, trades, materials | Lists in `DEFAULTS` (replace with your own) |

## Formulas, each with a worked example

| Formula | Definition | Worked example | Result |
|---|---|---|---|
| Working days | Days that are not weekly-off or holidays | January 2026: 31 days − 4 Sundays | **27** |
| Program dates | Phase from month *a* to *b* runs start + (*a*−1) months … start + *b* months − 1 day | Phase 2 = months 7–12 | **1 Jul – 31 Dec 2026** |
| Planned till date (even spread) | Total × working days elapsed in the phase ÷ working days of the phase | 600 × 77 ÷ 155 (31 Mar) | **298.06 piles** |
| Planned till date (monthly targets) | Full months + current month's target × working days elapsed in the month ÷ working days in the month | 100 + 120 + 150 × 12 ÷ 26 (14 Mar) | **289.23 piles** |
| Achieved till date | Latest cumulative reported, plus daily values reported after it; otherwise baseline + sum of daily values | Piles: 178 + 4 · Concrete: 1,000 + 38 + 20 | **182 piles · 1,058 m³** |
| Balance | Total scope − Achieved | 600 − 182 | **418 piles** |
| Strike rate | Achieved ÷ working days elapsed since activity start | 182 ÷ 77 | **2.36 piles/day** |
| Asking rate | Balance ÷ working days left until planned finish | 418 ÷ 78 (1 Apr – 30 Jun) | **5.36 piles/day** |
| Status | Compare asking with strike | 5.36 is 127 % above 2.36 | **Behind (red)** |
| Expected finish | As-of date + Balance ÷ Strike working days | 31 Mar + ⌈418 ÷ 2.36⌉ = 178 working days | **24 Oct 2026** |
| Expected quantity at a date | Achieved + Strike × working days until that date (max = total) | At 30 Jun: 182 + 2.36 × 78 | **366.08 piles** |
| Planned slab area | Slabs planned complete by the date × area per slab | 10 Aug is day 41 of the structure phase → 2 slabs | **2,000 m²** |
| Actual slab cycle | Days between completion of slab *n*−1 and slab *n* (slab 1 from the structure start) | 30 Jun→16 Jul, 16 Jul→2 Aug, 2 Aug→16 Aug | **16, 17, 14 days** |
| Average actual slab cycle | Mean of the actual cycles | (16 + 17 + 14) ÷ 3 | **15.7 days** |
| Slab cycle variance | Average actual − 15 | 15.7 − 15 | **+0.7 days** |
| Expected structure completion | Last completion + remaining slabs × average cycle | 16 Aug + 9 × 15.7 (141 days) | **4 Jan 2027** |
| CSR required manpower | Planned qty in period × CSR norm ÷ working days in period | 104 piles × 4 man-days ÷ 26 | **16 helpers** |
| Manpower gap / available % | Required − Available; Available ÷ Required × 100 | 16 − 12; 12 ÷ 16 | **4 short · 75 % (red)** |
| P&M utilisation | Working ÷ On site × 100 | 2 ÷ 3 | **66.7 % (amber)** |
| STS approval | Approved by section in-charge ÷ raised × 100 | 5 ÷ 6 | **83.3 % (red vs 100 %)** |
| STS rejected / not approved (saved with the daily record; there is no Safety dashboard) | Raised − approved (never below 0) | 6 − 5 | **1** |
| Planned STS approvals | Raised × STS target (100 %) | 6 × 100 % | **6** |
| Planned closed on time | Observations due × compliance target (95 %) | 20 × 95 % | **19** |
| On-time observation compliance | Closed by target date ÷ due × 100 | 19 ÷ 20 | **95 % (green)** |
| On-time delivery | Delivered on time ÷ delivered × 100 | 9 ÷ 10 | **90 %** |
| Material requirement (3 months) | Forecast concrete × quantity per m³ | 1,200 m³ × 8 bags | **9,600 bags cement** |
| POs pending | Requests raised − POs issued (to date, never below 0) | 12 − 9 | **3** |
| Days of cover | Stock ÷ (requirement for 3 months ÷ working days in those months) | 2,400 bags ÷ (9,600 ÷ 78) | **19.5 working days** |
| Order-by date | Stock runs out (as-of + days of cover) − lead time; red if already past, amber if within 7 days | 31 Mar + 19 working days = 22 Apr; − 7 days | **15 Apr (green)** |
| 3-month forecast | Planned (program) · Forecast = strike × working days · Required = asking × working days, both capped at the open balance | April 2026 (26 working days) | **Planned 100.6 · Forecast 61.4 · Required 139.4** |

The same planned / achieved / expected / strike / asking logic is applied to piles, concrete (m³) and slab area (m²).

**Other rules used on the dashboards (same file):**

| Rule | Definition |
|---|---|
| Activity on all floors of a building | Quantity activity: total = Σ floors' quantities, done = Σ floors' completed, % = done ÷ total; planned = Σ floors' planned till date (floors with plan dates). % activity: % = average of the floors' % complete; planned % = average of the floors' planned % (floors with plan dates). Worked example: Column concreting 40 m³ on 4 floors with 40, 20, 0, 10 m³ done → 70 / 160 m³ = **43.8 %**; HVAC 30 % and 60 % → **45 %** |
| Building % complete (activities) | Average % complete of all the building's activities on all floors, each activity counting the same. Worked example: 100, 50, 0, 25 (column concreting, 4 floors) and 30, 60 (HVAC, 2 floors) → 265 ÷ 6 = **44.2 %**. Planned % = average planned % of the activities that have plan dates. Over time: the same average each week, from the activities' progress updates |
| Several daily reports for one building and day | One report per engineer (building engineer for the whole building, floor engineers for their floors). Dashboards add them up: piles today, rigs, invoice, labour per trade, P&M per type, STS raised/approved, observations, procurement counts are summed; concrete pours are listed together; cumulative piles = the highest reported; slab cast if any report says cast. Worked example: STS 6/5 (building engineer) + 4/2 (1st–2nd floor engineer) → **10 raised, 7 approved, 3 rejected, 70 %** |
| Engineer for a new activity | From the building's assignments: the most specific matching row wins — work + floors (3) > work on all floors (2) > all work on these floors (1) > everything (0). No matching row → no engineer (choose one in the form) |
| Questions by work | Kind of work of an engineer in a building = the row's chosen kind, else the kinds whose words appear in the row's works (Brickwork → finishing, CPVC piping → PHE, HVAC ducting → HVAC); a row without works, "all", or no row (building engineer) → all questions. Not structure → no piles / concrete / slab / invoice questions; labour, P&M and procurement use that work's trades, equipment and materials (`workProfiles`); safety is the same for everyone. Several kinds → their lists together |
| Questions about the work going on | Building has any structure activity (kind "structure": piling, excavation, PCC, shuttering, reinforcement, concreting …) → the daily report does not ask piles / concrete / slab (unless Concrete comes from = Daily site report); every engineer's open, started activities are asked one by one, floor by floor, each with its own measure. Piles on the dashboards = Σ the piling activities' daily quantities (earlier progress counted on its own day); concrete = Σ the concrete activities (as before). Without structure activities: piles / concrete / slab asked from the building set-up, as before |
| Answer questioned | % jump ≥ 30 points and > 20 points per calendar day since the last update; piles > 0 with 0 rigs; rigs > 0 with 0 piles; workers 0 with piles or concrete done; workers vs last report changed by ≥ 50 % (last report ≥ 20 workers); piles ≥ 5 and > 2.5 × the average of the last 7 reported days (≥ 3 days); concrete ≥ 50 m³ and > 3 × that average. With an AI key also: contradiction / implausible / not answered (the AI's question may only use numbers from the facts or the answer). One per activity or section, at most 4 per conversation |
| "All work complete" | Every open activity in the conversation = 100 % (percentage) or its full quantity (quantity) → status completed; none is asked again |
| Productivity floor by floor | An engineer's open activities are asked floor by floor (building, then basement → ground → upper floors → terrace). In a free update, the floor named last decides which floor's activity a clause is about. "<floor> complete" → every open activity of the engineer on that floor = 100 % (percentage) or its full quantity (quantity) → status completed. A completed activity is not asked again (rounds and work questions skip status completed); a floor where all the engineer's activities are completed is left out of "your floors". Manpower, P&M, quality and safety are not split by floor |
| Work first | Engineer of one kind of work with open, started activities in that building (their floors) not updated today → the work conversation first; when it is finished the site report starts in the same channel. One active conversation at a time |
| Floors from counts | Basements (one → "Basement", several → "Basement 2, Basement 1"), "Ground Floor", "1st Floor" … "Nth Floor", "Terrace". Floors are always ordered basement → ground → upper floors → terrace |
| Building name with a floor | "Hospital 1B - 1st Floor", "Tower A Floor 3", "Block C (GF)", "Wing B Terrace" belong to "Hospital 1B", "Tower A", "Block C", "Wing B" (the floor is taken from the name). Names without a floor word ("Hospital 2-B-1", "Block F1") are left as they are |
| Building concrete from activities | Achieved = Σ completed m³ of the building's concrete activities on all floors; total = Σ their quantities (unless the Buildings page has a total); planned per month = Σ of each activity's planned quantity (daily target from planned start, else straight line from planned start to planned finish); day-by-day history from the activities' progress updates. Activity "counts as concrete": unit m³ and not excavation / brickwork / plaster …, or set explicitly |
| Constraint frequency | Days a constraint type was reported (one per place and day) → gaps in working days between consecutive days → median gap: ≤ 1.5 Daily, ≤ 3.5 Every 2–3 days, ≤ 9 Weekly, more Monthly; one day only Once. Worked example: reported on Mon 2, Wed 4, Fri 6, Tue 10 Mar (Sunday off) → gaps 2, 2, 3 → median **2 → Every 2–3 days** |
| Constraint type | Category from the engineer's words (or the category the conversation already gave it) + subject: material name ("Cement shortage", RMC → "RMC delay"), trade ("Carpenters short"), machine ("Piling rig breakdown / repair"), weather ("Rain"), or a fixed name (Power cut, Drawing / design pending, Approval pending, Payment pending, Site access / space, Quality issue / rework, Safety issue). Admin keyword rules are applied first; rename / merge / move rules after |
| Not started | Before the program start of a quantity, with nothing reported, the quantity is shown as not started (0 achieved, no strike or asking rate) |
| Overall % complete | Weighted: piles 20 %, concrete 40 %, slab area 40 % (`overallWeights`); the chat checklist measures these three |
| Expected program (Gantt) | Phase 1 ends at the later of its planned finish and the expected piling finish. Phase 2 ends at the expected structure completion once slabs have started; until then it shifts by the piling delay. Phases 3–4 shift by the phase-2 delay. Expected dates are never earlier than the baseline |
| CSR period | The dashboard date range (default: last 30 days to the as-of date). Available = average reported per trade on the days labour was reported |
| Material requirement source | The "forecast at current strike rate" column of the 3-month concrete forecast; RMC is ordered per pour (lead time only) |
| RAG | Manpower: ≥ 95 % green, ≥ 80 % amber. P&M utilisation: ≥ 80 % green, ≥ 60 % amber. Safety: at or above target green, within 10 points amber |

**Activity start** for the strike rate is the start of the quantity's first program phase. To use the real start date, enter it under *Actual start* in the building's master data.
