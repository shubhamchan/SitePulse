# Site: AI construction site monitoring and automated reporting (MERN)

The admin enters each project's data: activities, quantities, daily targets, planned dates, current progress and the responsible site engineer. Every day the AI contacts each responsible engineer. It does this in the app, on WhatsApp, or by a real phone call through Twilio. It asks **one question at a time, built only from the stored data**. It compares each answer with the previous progress and the target, and asks follow-ups for:
- shortfalls (reason)
- breakdowns (when the equipment will be operational)
- manpower (how many workers, by when)
- backlog (recovery date)
- unclear or implausible answers

It saves every question, answer and extracted figure, and keeps the full history. When the engineer confirms, it generates a **7-slide PowerPoint report**. The report is stored with its metadata, and the admin can download it.

```
Admin data entry ──► AI update round ──► question from DB ──► engineer answer ──► extract + validate ──► save
 (activities,          (per responsible     ("Yesterday … 450 of     ("Today 15 piles")     (15 vs target 20,
  targets, plan)        engineer)            1,216 piles …")                                 shortfall 5)
                                                  ▲                                              │
                                                  └──────── follow-up (reason, machine, …) ◄─────┘
                                                                         │ engineer confirms summary
                                                                         ▼
                              PPT generated ──► file + Report record saved ──► admin dashboard / download
```

The pile-installation example from the brief:

| Speaker | Text |
|---|---|
| AI | Good evening Amit ji. This is Site, the project monitoring assistant for Building Construction Project. I am calling regarding the pile installation activity. Yesterday, the completed progress for Pile Installation was 450 of 1,216 piles. What is the current progress? |
| Engineer | Today, we completed 15 piles. |
| AI | Your planned daily target was 20 piles. Why were only 15 piles completed today? |
| Engineer | One rig machine was under maintenance. |
| AI | Understood. Is the piling rig operational now? |
| Engineer | Yes, it is operational. |
| AI | What is your expected production of pile installation tomorrow? |
| Engineer | 20 piles. |

Saved as a `ProgressUpdate`:
- previous 450, today 15, total 465
- target 20, shortfall 5
- reason "One rig machine was under maintenance." (machinery); rig operational
- tomorrow 20

Every line of the conversation is generated from the database at runtime. There are no scripted conversations.

## Activities without quantities (HVAC, plumbing, wiring, plastering, …)

Not all site work is tracked in quantities. Each activity is measured one of two ways:

- **% complete** (the default): HVAC, plumbing, electrical wiring, slab reinforcement, brickwork, plastering, finishing and similar work. The AI asks *"what % is complete now?"* and understands "34%", "34 percent", "34 pratishat", "current status is basically 34%", "half done" and "complete".
- **Quantity**: total, unit and daily target, for work you count (piles, excavation, PCC).

When adding an activity, pick one of the common activities (list in `server/src/config/activityTypes.js`, which you can edit) or type your own; picking one sets its usual measure. **Add several** on the project page creates many activities at once: choose a building, the floors and the activities, then set the engineer and dates once for all of them. Duplicates are skipped and reported.

## Construction dashboards from the site-engineer chats

Many buildings are built at once (Hospital, Tower A, …) and each site engineer looks after one building. The engineer's daily chat fills a structured daily record. Four dashboards and their PowerPoint/PDF exports are calculated from those records.

**All formulas and default assumptions are in one file: `server/src/config/formulas.js`.** To use your own formulas, change a value in `DEFAULTS` or replace a function there. `docs/FORMULAS.md` has one worked example per formula, and `server/test/formulas.test.js` checks each example.

### A. Daily chat checklist (data capture)

- **Tagging.** Every conversation is tagged with project, building, engineer and date. The building comes from the engineer's assignment; if none is assigned, the chat asks which building.
- **Stage-aware.** The chat asks only what applies to the building's current stage:
  - piling: piles today, cumulative, rigs working
  - concrete: m³ and element
  - slab: cast today? slab no., area, start date
  - manpower by trade
  - P&M per equipment (on site / working / breakdown)
  - invoice (last 2 working days of the month)
  - safety: STS raised and approved, new observations with owner and target date, closures, incidents, near misses
  - procurement: requests, POs, deliveries, shortages, and stock on Mondays or when something is short
  - open hindrances, new issues, plan for tomorrow
- **Read-back before saving.** For example: *"4 piles today, cumulative 182. 2 rigs working. Correct?"* Only confirmed sections are saved to the day's record.
- **Never guesses.** Anything not said, or answered "not sure" / "skip", is saved as `null` and shown as **Not reported**, never 0. "Same as yesterday" works for labour and P&M only when the engineer says it.
- **Conflicts must be confirmed.** The engineer has to confirm a cumulative that goes down, a cumulative that doesn't equal yesterday + today, a figure above the total scope, an unexpected slab number or area, or an unusually large pour.
- **Two ways to answer.** The engineer can send the whole day in their own words (it is read back section by section) or answer item by item. It works the same in the app, by voice, on WhatsApp and by phone.
- **Saved data.** Each day is saved as one `DailyRecord` (structured JSON in the shape of the brief), together with the raw chat text. Safety observations and hindrances become tracked items, which the next day's chat follows up.
- **Who gets the checklist.** For an engineer assigned to a building, the checklist replaces activity questions in update rounds and automatic daily rounds. Projects without buildings work as before.

### Concrete of a whole building (all floors) and where each graph gets its data

- **One concrete total per building.** Concrete activities in m³ (cum) on any floor of a project building are added together in the construction dashboards — e.g. "Slab casting" on the 1st floor + "Column concreting" on the 3rd floor of Hospital 1B = one Hospital 1B concrete figure, S-curve, monthly log and forecast. What each floor contributed is a details table under the building total (no separate graph per floor).
- **One building = all its floors, everywhere.** Every screen shows a building with all its floors counted together:
  - **Project page:** one tab per building ("Hospital 1B · All 9 floors · 45 %") with its graphs; floor chips narrow it down to one floor only when you want that.
  - **Dashboard → Activity progress:** "By building (all floors)" by default, one row per activity per building.
  - **Building progress:** "All activities · all floors together": building % complete, each activity planned vs actual, and % complete over time.
  - **Portfolio:** progress by building (all floors together).
  - **Activity page:** the same activity on all floors of the building as one graph, above the single-floor graph.
  - **How floors are combined:** quantity activities (m³, piles, m²…) are added up across floors (9 floors × 40 m³ = 360 m³). % activities (HVAC, plumbing, brickwork…) are averaged over the floors. The building's % complete is the average of all its activities on all floors.
  - **Building names with a floor:** a building entered with its floor in the name ("Hospital 1B - 1st Floor", "Tower A Floor 3", "Block C (GF)") is counted under the building ("Hospital 1B", "Tower A", "Block C").
- **Which activities count.** An activity counts when its unit is m³ (cum, m3, …) and it isn't excavation, brickwork, plaster etc. Each activity also has a "Building concrete" setting (Auto / Yes / No). Concrete work tracked only in % is listed so it can be switched to cum.
- **Buildings without set-up still show.** Project buildings with activities appear on the dashboards even before they are added on the Buildings page ("from project activities"). Adding them there (same name, or pick the project building) adds the program, slab cycle, manpower, P&M, invoice and the daily site report. **Concrete comes from**: Auto (activities when the building has concrete activities, else the daily report), Activity updates, or Daily site report.
- **Safety and procurement** are still asked in the daily site report and saved with each day's record (and safety observations become action items), but there is **no Safety or Procurement dashboard** any more. Every dashboard has a **Where this data comes from** panel showing, per building, what is set up and what is still missing.

### B–E. Dashboards (menu: Construction dashboards)

| Dashboard | Who | What |
|---|---|---|
| **Portfolio** | admin | Filters: date range, project, buildings. KPIs: concrete and slab area (planned vs achieved), average slab cycle vs 15 days, manpower required vs available. Charts: concrete by building (planned till date, achieved, expected at planned finish, total scope marker); concrete S-curves; slab area by building; slab cycle average and per slab with a 15-day line; program Gantt (4 phases, baseline vs expected, today line); CSR manpower table with RAG and required-vs-available chart |
| **Building progress** | **admin only** (engineers do not see it, not even for their own building) | Header (phase, overall %, days elapsed/remaining); for piles, concrete and slab area: KPIs, planned vs achieved, S-curve, monthly bars, monthly log with drill-down to each day (and its chat), 3-month rolling forecast; asking vs strike rate (weekly, status colour); invoice planned vs actual with cumulative lines; labour by trade with CSR gap and trend; P&M table; concrete by element; slab cycle; open hindrances |
| **Constraints** | admin | Every constraint the engineers report, grouped into constraint types ("Cement shortage", "Piling rig breakdown / repair", "Rain", "Power cut", "Drawing / design pending" …) with **how often each comes back: Daily, Every 2–3 days, Weekly, Monthly or Once**. KPIs, constraints by category, by frequency, recurrence timeline (a dot for each day reported), weekly trend, table with the engineers' own words, where (building · floor · activity), first/last seen and still-active flag; drill-down to every report. Group by constraint or by constraint + building |

Every chart shows its title, unit and "Data as of <date>". Colours: planned blue/grey, achieved green, expected/forecast orange dashed, behind red.

### Constraints dashboard: how constraints are collected and characterised

- **Sources:** the reason an engineer gives for a delay or shortfall on an activity ("cement nahi aaya", "rig 3 breakdown", "baarish"), issues raised as action items, and in the daily site report the hindrances, material shortages and P&M breakdowns. "No issue" / "nothing" is not a constraint. The same constraint at the same place on the same day counts once.
- **Constraint type** comes from the engineer's words: category (material, manpower, machinery, weather, drawings, approvals, payment, power/water, site access, quality, safety, other) plus what it is about (which material, trade or machine).
- **How often** = the typical (median) gap in working days between the days the constraint was reported: ≤ 1.5 → Daily, ≤ 3.5 → Every 2–3 days, ≤ 9 → Weekly, more → Monthly; reported on one day only → Once. "Active" = recurring and reported in the last 7 days. Limits in `server/src/config/formulas.js` (`constraintFrequency`).
- **Characterise them your way** (admin): ✎ on a constraint to rename it, change its category, merge it into another constraint or add a note; ☰ to see every report and move one report to another constraint; **keyword rules** ("when the engineer says *shuttering, plate, props* → *Shuttering material shortage*, Material"). Rules apply to past and future reports and can be deleted to undo.

### F. Export

- **Export to PPT** on every dashboard downloads a native, editable PowerPoint: a title slide (project, building, date), a summary slide and one slide per chart or table.
- **Export to PDF** opens the browser's print dialog ("Save as PDF"), using a print layout.
- Exports are admin-only, like all reports.
- The deck uses the brief's colours; it can be matched to your own PowerPoint template once you share it.

### Building master data (menu: Buildings)

Entered once per building:
- name, project, site engineer, start date and planned finish
- program phases (the default 24-month, 4-phase program is filled from the start date)
- total piles, concrete m³, number of slabs, area per slab
- progress before the chats started (baseline, including slabs already completed)
- monthly targets (piles, concrete, slab area, invoice)
- CSR labour norms, planned P&M, procurement plan (quantity per m³, lead time, opening stock)
- holidays and optional actual start dates

Each building has one main site engineer here. More engineers can give the daily site report for their own floors (see below).

### Buildings, floors and engineer assignments

**Enter a building once.** In **Projects → New project / Edit**, type the building name and how many floors it has:
- basements;
- ground floor;
- floors above ground;
- terrace.

The floor list is made for you, e.g. "Basement 2, Basement 1, Ground Floor, 1st Floor … 6th Floor, Terrace". Use **Edit floor names** for other names such as Stilt or Podium. There is no need to add the same building once per floor.

**Assign engineers floor-wise and work-wise.** Open the project, click the building, then use the card **Engineers on <building>** → **Assign engineers**. Each row has:
- an engineer;
- floors (none chosen = all floors);
- work (none chosen = all work, e.g. Brickwork, HVAC);
- **Gives the daily site report for these floors**.

The most specific row wins:

| Row | Example | Priority |
|---|---|---|
| Work on some floors | Brickwork on the 1st–2nd floor | 1 (highest) |
| Work on all floors | HVAC | 2 |
| All work on some floors | Everything on the 3rd–5th floor | 3 |
| Everything | The building's main engineer | 4 |

What follows from the assignments:
- **New activities** get the right engineer automatically. This applies to one activity or **Add several** across floors, and the form shows who it will be.
- **Save + give activities without engineer** fills in existing activities that have no engineer. **Save + re-assign all activities** re-assigns every activity.
- **AI rounds** ask each engineer about their own activities. The round dialog lists the daily site reports one by one: the building engineer for the whole building, and floor engineers for their floors.
- **Daily site report:** an engineer with *gives the daily site report* sees a card for that building with "Your floors: …" and reports only for those floors. Several reports for the same building and day are kept separately and **added up** on the dashboards:
  - labour per trade, STS raised and approved, concrete pours, piles today and invoice are summed;
  - cumulative piles takes the highest figure;
  - issues are listed together.

  The building needs its master entry on the Buildings page for daily reports.

**Questions by work (structure, finishing, PHE, HVAC, electrical, fire fighting).** The daily site report asks each engineer about their own work:

| Work | Piles / concrete / slab | Labour asked by trade | P&M | Procurement (shortages, stock) |
|---|---|---|---|---|
| Civil / structure | yes | mason, carpenter, bar bender, helper, welder, operator | piling rig, excavator, cranes, concrete pump, hoist, DG | cement, steel, RMC, sand, aggregate |
| Finishing | no | mason, tile fixer, painter, POP worker, carpenter, helper | mixer, hoists, RSP, MFP, cutting machine, drill | bricks, blocks, cement, sand, tiles, paint, putty, POP |
| PHE / plumbing | no | plumber, pipe fitter, welder, helper | pipe threading machine, pressure test pump, core cutting, welding machine, drill | CPVC, UPVC / SWR, GI pipe, fittings, sanitary ware |
| HVAC | no | duct fitter, technician, insulator, welder, helper | scissor lift, duct fabrication machine, welding machine, hydra, drill | GI sheet, ducts, insulation, copper pipe, AHU / FCU |
| Electrical | no | electrician, helper | scissor lift, cable pulling winch, drill, DG | conduit, cables, wires, DB / panels, light fittings |
| Fire fighting | no | pipe fitter, welder, helper | welding machine, threading machine, pressure test pump, scissor lift | MS pipe, sprinklers, valves, hydrant items |

- **Safety is the same for everyone:** STS raised and approved, observations, incidents and near misses.
- **Which kind of work an engineer has:** the row's **Questions** box. *From the work* reads it from the works you entered ("Plumbing" → PHE, "Brickwork" → finishing, "HVAC ducting" → HVAC). You can also choose the kind directly, or **all** for every question.
- **Who gets every question:** a row without works, and a building engineer without a row, get all questions, as before.
- **Yesterday's figures:** the "same as yesterday" reminder uses the engineer's **own** last report, not the structure engineer's.
- **Work first, then the report:** if the engineer has activities that still need today's update, the AI asks about that work first. The site report starts by itself afterwards, in the same channel: the app moves on, and on WhatsApp the next question simply arrives.
- **AI round:** an engineer with activities and a daily report gets **one** conversation (work, then report) instead of two.

The lists of trades, equipment, materials and the words that decide the kind of work are in `server/src/config/formulas.js` (`workProfiles`, `trades`, `pmTypes`, `workMaterials`). Change them there for your site.

**Productivity floor by floor. Manpower, P&M, quality and safety stay for the whole building.** The AI asks how much work was done floor by floor, from the engineer's activities on each floor:

```
Your work, floor by floor:
Tower A, Basement: Wall putty 80% done
Tower A, Ground Floor: Brickwork 10% done; Internal plastering 0% done
Tower A, 1st Floor: Brickwork 10% done
```

The engineer can answer in one message, e.g. "basement complete; ground floor brickwork 30%, plastering 10%; 1st floor brickwork 25%". The floor they name decides which floor's activity it is.

When going one by one, the questions follow the floors (basement → ground → upper floors → terrace), and the AI says "Now Tower A, 1st Floor." when it moves to the next floor. The summary names the floor, e.g. "Brickwork (Ground Floor): 10% → 30%".

**Saying a floor is complete:** "ground floor complete" or "1st floor ka sab kaam pura ho gaya" records all of the engineer's open work on that floor as complete (100%, or the full quantity). This works even for activities asked earlier in the call. If it is said while the AI is asking about another floor, that question is then asked again.

**A complete floor is not asked about any more** from the next day:
- not in the work questions;
- not in the AI round;
- not in "your floors" of the daily report.

The project page's engineer card shows each engineer's open work floor by floor, and the floors that are complete.

The daily site report itself (manpower, P&M, safety, procurement, issues) is asked for the building as one, as before.

**How a conversation goes.**

1. **A short opening, then one question at a time.**
   - *"Thanks Sanjay for updating. Let's start today's report one by one."* when the engineer starts it.
   - *"Good morning Sanjay ji. This is Site for <project>. Let's do today's report one by one."* when the office or a round starts it.

   There is no list of activities or topics up front.
2. **First the work going on, floor by floor.**
   - Each activity is asked with its own measure: shuttering in m² or %, reinforcement in MT, PCC / concreting in m³, piles in numbers, brickwork in %.
   - The building engineer's activities are asked too, structure work included.
3. **Then the daily site report for the building**, starting with *"Thanks. Now today's site report for Tower A, one by one."*

**Shortcuts while answering:**
- **"All work complete"** (or *"sab kaam complete ho gaya"*) records every open activity in the conversation as complete (100 %, or its full quantity). None of them is asked again.
- **"Ground floor complete"** does the same for one floor.
- **An answer covering several activities** — *"brickwork 30%, plastering 1st floor 20%"* — gives each activity its figure. Those activities are not asked again.

**Questions about the work actually going on.** Piles, concrete and slab are not asked as fixed daily questions when the building's structure work is entered as activities (piling, excavation, PCC, shuttering, reinforcement, column / slab concreting …). That is the case when any activity of the building is structure work.
- The AI asks about the activities that are open and started. If column shuttering is going on, it asks about column shuttering, not about m³ of concrete or a slab cast.
- When the work moves on (shuttering complete → concreting starts), the questions move with it.
- On the dashboards, piles come from the piling activity and concrete from the concrete activities. Concrete already worked this way; piles are new.
- A building without structure activities is asked piles / concrete / slab from its Buildings-page set-up, as before.
- To keep asking concrete in the report anyway, set the building's **Concrete comes from** to *Daily site report*.

**Already entered a building once per floor?**
- **Project page:** the building tab shows **Make it one building**. The floors are kept, and activities, milestones, action items and conversations are renamed to building + floor.
- **Buildings page:** a banner shows **Combine into one building**. Daily reports, observations and conversations move to one building. Scope and monthly targets are added up. The other floors' engineers keep giving the daily report for their floor. The old entries are archived, not deleted.

Until you combine them, the dashboards already show such entries as one building ("Hospital 1A - 1st Floor" and "Hospital 1A - 2nd Floor" → Hospital 1A).

## What changed from the previous version

| Area | Before | Now |
|---|---|---|
| Activities | % complete per building/floor | Also **quantity activities**: total, unit, completed, daily target, date-specific targets, planned start/finish, responsible engineer and person. Validation covers completed > total, missing unit, finish before start and duplicates. Edits are recorded as history |
| AI conversation | One call per location, started manually | **AI update rounds**: activities needing today's update are grouped by responsible engineer, with one conversation each (no duplicates). Automatic daily rounds per project |
| Questions | Percent progress, issues, milestones | Adds questions about quantity vs target: reason for a shortfall, equipment status and ETA, workers needed, backlog recovery date and tomorrow's output. It also catches an answer in the wrong unit, a figure lower than the last record, more than the total scope, or over 3× the daily target |
| Storage | Records and work items | Adds **ProgressUpdate**, one per activity per conversation. It holds previous, today and total quantity, target, shortfall, achievement %, plan variance, reason and category, equipment, manpower and material, recovery date, tomorrow's target and action items. History is never overwritten |
| Channels | App chat, WhatsApp | Adds **real phone calls (Twilio Voice)**: questions are spoken and answers are transcribed (en-IN / hi-IN). Browser voice (STT/TTS) works in English and Hindi |
| Reports | PPT per call | **Report** collection (file, size, version, summary). Generated automatically once per conversation; regenerating creates a new version, not a duplicate. Fixed 7-slide structure with charts |
| Admin | Dashboard of calls/issues | Planned-vs-actual dashboard, delayed activities with reasons, delay-reason breakdown, today's conversations, activity detail (S-curve + daily output vs target + history), Reports page, Action items page, project automation settings, service status |
| Ops | – | Structured JSON logs, full-workflow integration test |

The rest stays as it was: authentication, engineers, chat, WhatsApp, location-based calls and the original percent-based questions.

## Quick start

Prerequisites: Node 18+ and MongoDB (local or a free Atlas cluster).

```bash
cd site
cp server/.env.example server/.env      # set MONGO_URI and JWT_SECRET (see "Credentials")
npm run install:all
npm run check                           # verifies packages, .env and the database connection
npm run dev                             # API :5000 + web app http://localhost:5173
```

The app starts **empty**: no sample projects, engineers or records are added. Everything you see comes from what you and your engineers enter.

## Setting up your own data

| Step | Where (admin) | What to enter |
|---|---|---|
| 1. Admin account | Sign-in page → **Create account** | The first account on a new database becomes the admin |
| 2. Engineers | **Engineers → Add engineer** (or engineers sign up and you click **Approve**) | Full name, email (used to sign in), WhatsApp number (for WhatsApp/calls), conversation language, designation, password |
| 3. Project | **Projects → New project** | Project name, code, client, location, and each **building once** with basements / ground / floors above ground / terrace |
| 3b. Engineers per building | **Projects → your project → building → Engineers on …** | Who works on which floors and which work, and who gives the daily site report for which floors |
| 4. Buildings for the dashboards | **Buildings → Add building** | Project building, site engineer, start date, total scope (piles, concrete m³, slabs, slab area), progress already done before you start (baseline), monthly targets, planned P&M, material plan and opening stock |
| 5. Activities | **Projects → your project → Add activity** (or **Add several** for many floors at once) | Building, floor, activity, % complete or quantity (total, unit, daily target), planned start/finish, responsible engineer |
| 6. Daily reporting | Engineer: **Start today's site report** (building engineer) or **Start my site update** (activities); admin: **Run AI update round** or automatic daily rounds | The engineer answers in their own words (English / Hindi / Hinglish), by app chat, WhatsApp or phone call |
| 7. Results | **Dashboard**, **Construction dashboards** (Portfolio, Building progress, **Constraints**), **Reports**, **Action items** | Filled from what was reported. Anything not reported shows as "Not reported", never as 0 |

**Constraints:** every reason an engineer gives ("cement nahi aaya", "rig breakdown", "baarish") is counted under a constraint type. After a few weeks of daily reporting the dashboard shows which constraints come back **daily, every 2–3 days, weekly or monthly**. A constraint reported on consecutive working days is Daily; with gaps of 2–3 working days, Every 2–3 days; 4–9, Weekly; more, Monthly.

## Credentials and external services

| Service | Needed for | Variables (`server/.env`) | Without it |
|---|---|---|---|
| **MongoDB** | everything | `MONGO_URI` | app does not start |
| **JWT secret** | sign-in | `JWT_SECRET` (long random string) | server refuses to start |
| **AI service: Gemini, Groq, Claude (Anthropic) or Perplexity** | better understanding of free-form / Hindi / Hinglish answers (strict JSON extraction, validated before saving); questions phrased in Hindi/Hinglish; **answers that do not fit are questioned** ("why?") | Gemini: `GEMINI_API_KEY`, `GEMINI_MODEL` (default `gemini-3.5-flash-lite`). Groq: `GROQ_API_KEY`, `GROQ_MODEL` (default `openai/gpt-oss-120b`). Claude: `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` (default `claude-sonnet-5-5`). Perplexity: `PERPLEXITY_API_KEY`, `PERPLEXITY_MODEL` (default `sonar`), optional `PERPLEXITY_BASE_URL`. With several keys set, `LLM_PROVIDER` chooses. `AI_REVIEW=off` turns the AI questioning off | built-in rule-based extractor (numbers, Hindi number words, units, reasons, dates, yes/no in English/Hinglish/Devanagari); questions in English |
| **Twilio Voice** | real phone calls | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`, `PUBLIC_BASE_URL` (public https URL of this server), optional `TWILIO_VOICE` | *Phone call* option is disabled |
| **WhatsApp Cloud API** (Meta) | questions/messages on WhatsApp | `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, template settings | *WhatsApp* option is disabled |
| Public URL | Twilio and WhatsApp webhooks | deploy, or `ngrok http 5000` locally | webhooks cannot reach your server |

API keys are read only by the server. The browser never receives them; *Settings → Services* shows only whether each one is configured.

**Using Gemini:** get a key at aistudio.google.com (*Get API key → Create API key*, it starts with `AIza`), then put it in `server/.env`:

```
GEMINI_API_KEY=AIza...
GEMINI_MODEL=gemini-3.5-flash-lite   # or gemini-3.8-flash for harder answers
LLM_PROVIDER=gemini                  # only needed when another AI key is also set
```

Restart the server and click *Settings → Services → Test AI connection*. Set the engineers' language to Hinglish or Hindi on the Engineers page if they prefer it. On Gemini's free tier, Google may use the data to improve its products, so use a billing-enabled key for confidential site data.

**Using Groq:** get a key at console.groq.com (*API Keys → Create API Key*, it starts with `gsk_`), then put it in `server/.env`:

```
GROQ_API_KEY=gsk_...
GROQ_MODEL=openai/gpt-oss-120b       # default; openai/gpt-oss-20b is faster, qwen/qwen3.8-27b also works
LLM_PROVIDER=groq                    # only needed when another AI key (e.g. Gemini) is also set
```

Restart the server and click *Settings → Services → Test AI connection*. Groq is very fast and does not train on API data. Its free plan is small (about 8,000 tokens a minute and 200,000 a day for gpt-oss-120b — check *Settings → Limits* in the Groq console): every answer is checked by the AI, so that is enough to try it out or for a few engineers a day. When a limit is hit, the chatbot waits a moment and tries once more; if the limit is still hit, that answer is checked by the rules only, and the error shows in *Settings*.

**Switching between Gemini and Groq:** keep both keys in `server/.env` and set `LLM_PROVIDER=gemini` or `LLM_PROVIDER=groq`, then restart. **Turning the AI off:** remove (or put `#` before) the key lines and restart — nothing else needs deleting, saved data stays, and the chatbot goes back to the rule checks. `AI_REVIEW=off` keeps the AI for reading answers but stops it judging every answer.

**Is my AI working? Check these in order:**

1. The key is in **`server/.env`** — the same folder as `server/package.json`. Not in `server/.env.example` (only an example), and not only in the project root (a root `.env` is read too, but `server/.env` is the right place).
2. The line looks like `GEMINI_API_KEY=AIza...` — no spaces around `=`, no quotes needed.
3. **Restart** the server after changing `.env` (stop `npm run dev`, start it again). The key is read only at start.
4. The server prints one line at start: `AI thinking: ON — Gemini (Google), model gemini-3.5-flash-lite …` or `AI thinking: OFF — <the reason>`.
5. `npm run check --prefix server` sends one real test request and says whether the key works.
6. *Settings → Services* shows **AI thinking is ON / OFF**. *Test AI connection* checks that a figure is understood **and that a nonsense answer is refused**. A wrong key, a wrong model name or a used-up free quota is explained there in plain words.
7. In a conversation, the header shows **"AI checking answers · Gemini"** (or "Rule checks only"), and under each engineer answer you see what was understood.

### The chatbot thinks about every answer before noting it down

The questions stay fixed (yours). What changed is that **no answer is noted down without being understood first**:

| The engineer says | What happens |
|---|---|
| `hmm`, `asdf`, `hello`, `kuch bhi`, `!!!`, `ok` (to a "why?" or "plan for tomorrow?") | Not an answer. Nothing is saved. "Sorry, I could not understand "asdf". <the same question>" |
| Something else, not the question (with AI): "aaj mausam accha tha" to "What is the status of Brickwork?" | The AI asks again in its own words: "Thanks. And how much of the Brickwork on the Ground Floor is done now, in percent?" |
| Nonsense again, twice | "I could not understand that, so I have marked it as not reported — the project office will follow up." The item is **Not reported** (never a made-up value), and the chat moves on |
| A real answer | Saved. With AI, the conversation page shows "Understood: Brickwork is at 30%" under the answer |
| A figure or reason that does not fit | "Please confirm / why?" — see the next section. A nonsense reply to the "why?" is asked again; after two tries the figure is kept but marked **to be verified** by the office |

- **Without an AI key** the rules catch the obvious cases (gibberish, greetings, filler, "ok" as a reason) and the figure checks below.
- **With an AI key** (`AI_REVIEW` on, the default) every answer is also read by the AI against the question and the record: is it an answer, what did the engineer actually say, does it make sense? The AI only judges and asks; it never sets a figure, and its question may only use numbers already in the question, the answer or the record.
- Each answer's check is stored with the message (`messages[].check`: verdict, what was understood, rule or AI), so the office can see why something was asked again.

### Spoken answers are understood, not just transcribed

Engineers speak Indian English, Hindi or Hinglish, on site, with noise. Before any question reads an answer, it is understood (`server/src/services/spoken.js`, `understanding.js`):

| Heard | Understood as |
|---|---|
| "ab tak fourty five percent ho gya shattering ka" | "ab tak 45 percent ho gaya shuttering ka" → 45% (before: read as "ho gaya" = 100%) |
| "need nine additional workers" · "teen sau piles" · "saade teen MT" · "dedh sau bags" | 9 · 300 · 3.5 · 150 |
| "slap casting", "kolam", "P C C", "concreat", "cubic meters" | slab casting, column, PCC, concrete, cum |
| "umm 40 percent 40 percent" (recogniser repeated it) | "40 percent" |
| "नौ मजदूर चाहिए" | 9 labour chahiye |
| "need to workers" (browser also heard "need two workers") | the recogniser's other guess with the number is used |
| "need to workers" (no other guess) | **asked again**: "Sorry, I may have misheard the number — I heard "to workers". How many additional workers are required? Please say the number again, or type it." |

- Everyday words are never turned into numbers ("mere saath log", "do it", "one by one"); a reason or note keeps the engineer's own words.
- The browser microphone now sends the recogniser's other guesses and its confidence; phone calls get construction words as speech hints.
- The conversation page shows the words said and, under them, **"Understood as: …"** when that differs.
- **With an AI key**, a spoken, Hindi/Hinglish, long or unreadable answer is also read by the AI **with the conversation so far** (last 10 messages and what is already recorded). It returns the meaning in clear English, whether it answers the question (answer / partial / unclear / unrelated / new topic) and a polite question when it is unclear. **It may not add a number or a month** that the engineer (or the question) did not say — such a reading is thrown away and the words are used as said. Small talk gets "I understand. Coming back to my question — …".

### The conversation keeps its context — and the engineer can change the topic

- **Answers are connected and said back.** "We need nine additional workers." → "By when will the 9 additional workers be available?" → "Tomorrow morning." → "Understood — so you need 9 more workers for Slab reinforcement, and they should be on site tomorrow (5 Dec). …" (the same for machines and material: what, how much, by when, who).
- **What was already said is not asked again.** "we need 9 additional workers by tomorrow morning" answers "by when?" too; "50 bags, kal tak aa jayega" answers "when will it arrive?"; a date said instead of a quantity is kept for the date question.
- **A new topic at any time.** "Actually, a worker fell while working at height." in the middle of "How many additional workers are required?":
  1. Safety comes first: "I'm sorry to hear that — the worker's safety comes first. Is the worker getting medical attention, and how serious is the injury?" → where → how it happened (harness, edge protection) → is the area safe — one question at a time, skipping what was already said, with a short human reaction to each answer.
  2. The project office gets an **urgent alert at once** (on screen, red), and an escalated action item with all the details.
  3. Then: "Now, coming back to what I asked earlier: How many additional workers are required?" — the open question was parked, so the next answer goes exactly where it belongs.
- An answer and an incident in one reply ("9 workers chahiye aur ek worker upar se gir gaya") — the 9 is taken, the incident is talked through, then the next question.
- Other new topics (material, machinery, drawings, approvals, …): noted, one or two questions (which work, by when), added to the action items, then back to the question. Without an AI key only a clear change of subject counts ("actually …", "ek aur baat …", a full sentence on another subject); with a key, the AI recognises it.
- In the **daily report**, an incident is also counted in today's safety figures (or answers "Any incidents or near misses today?" directly).
- The office sees a **Conversation memory** panel: topics raised (open / talked through) and the question the chatbot will come back to. "Apart from this, is there any other issue?" becomes "Apart from the safety incident you told me about, …".
- **Related information instead of the answer** (for every question that needs a figure, a date or a yes / no — work updates and the daily report): "yes, due to piling not completed…" to "how much excavation tomorrow?", "mistri log dusri site pe gaye hain" to "how many workers?", "mechanic kal subah aayega" to "is the rig working?", "aaj labour union ki strike thi" to the manpower question.
  - The question engine tries the answer first; only when it would have said "Sorry, I didn't catch…" is it treated as related information.
  - It is noted with the item (record `related_info` / `reason_detail`, and a line in the read-back), a reason in it answers the later "why?" question, and a date in it is mentioned when that date is asked ("You mentioned "mechanic kal subah aayega…". When will the piling rig be operational?").
  - The question then follows on from it: "Thanks — I've noted that: "…". Just to confirm — is the piling rig operational now? (yes or no)" / "… If nobody came, you can say 0 or "not sure"." With an AI key, the AI writes the follow-on itself ("Understood — the piling has to finish first. Will any excavation be possible tomorrow, and if so roughly how many cum?").
  - A second related answer to the same question is noted too, and the question is left for now — it is never asked a third time.
  - Not a new topic: only a clear change of subject ("Actually, …", "Ek aur baat …") or a safety incident is talked through separately.
- **Never stuck:** every question is asked at most three times in a row; after that it is noted as not reported and the conversation moves on.

### "Last time you said …" — dates and promises are held against earlier answers

What the engineer said in an **earlier conversation** is remembered and put in front of them the next time:

| Earlier conversation | Later conversation | The chatbot |
|---|---|---|
| "Brickwork will be complete by 12 Dec" | (asks again) | "On 3 Dec you said Brickwork would be completed by 12 Dec. Is that still the date?" |
| | "30 Dec" | "On 3 Dec you said Brickwork would be completed by 12 Dec. Now you say 30 Dec, 18 days later. What is the reason for this delay?" |
| 12 Dec → 30 Dec | "5 Jan" | "… This date has already moved once before (first given as 12 Dec). What is the reason for this delay?" (flagged for escalation) |
| promised date already passed | (asks again) | "On 3 Dec you said Brickwork would be completed by 2 Dec, but it is not complete yet (it is at 60%). What is the new expected completion date?" |
| "backlog recovered by 15 Dec" | "20 Dec" | the same "why?" for the backlog recovery date |
| "tomorrow 10 piles" | "7 piles today" | "On 3 Dec you said you would complete 10 piles of piling today; 7 piles were done. What held back the rest?" (if it is also below the planned target, the normal "why only 7?" question mentions the promise) |
| follow-up item due 2 Dec | "20 Dec tak" (no reason) | ""Arrange sand" was expected by 2 Dec. Now you say 20 Dec, 18 days later. What is the reason for this delay?" — a date given *with* its reason is not asked again |

- The new date is saved immediately; the reason is added to it (`Record` field `date_moved_reason` / `promise_missed_reason`, the activity's `lastDelayReason`, the follow-up item's updates) and shows in the read-back: "Brickwork: completion date moved 12 Dec → 30 Dec (18 days) — reason: …".
- "No, 13 Dec" instead of a reason is taken as a corrected date (and held against the earlier promise again). An earlier or the same date needs no reason. "ok" / "haan" / nonsense is asked again; "pata nahi" is noted as *reason not known yet — to be verified*.
- Only earlier conversations count (never an answer from the same conversation). Dates the office sets are not "promises"; the engineer's own words are.
- **With an AI key** the AI judges the reason with the earlier promise and the last delay reason in front of it, e.g. "Rain for one day cannot move the date by 20 days. What else is holding up the Brickwork?"

### Answers that do not fit are questioned

The chatbot does not simply accept every answer. When something does not fit, it asks the engineer to confirm or to give the reason before saving.

| Check | Example question |
|---|---|
| A % jump far beyond a normal day (≥ 30 points and more than 20 points a day) | "Brickwork (Ground Floor) went from 10% to 90% in one day … is 90% correct? If yes, what made it possible?" |
| Piles with no rig working | "You said 5 piles today but no rig was working. How were the piles done — or is one of the figures wrong?" |
| Rigs working but no pile | "2 rigs were working but no pile was completed today. What held the piling up?" |
| Work done but no workers | "No workers on site, but 4 piles was done today. Who did the work …?" |
| Manpower up or down by half (from 20 workers) | "Manpower is 25 today against 60 on the last report. Why the big drop?" |
| Piles / concrete far above the usual day | "18 piles today is much more than your usual 6 a day. Is 18 correct? What made it possible?" |
| **With an AI key:** a contradiction, an implausible figure or a reply that does not answer the question | "You said more labour was on site, yet progress was lower. What was the actual reason?" |

**How the engineer's reply is handled:**
- **A reason** ("haan sahi hai, do extra gang lagayi thi"): the figure is kept, and the reason is saved with it. It goes into the conversation summary and the records for activities, and into the day's record ("Reasons given") for the daily report.
- **A new figure** ("nahi, 30%" / "no, 2 rigs working"): the figure is corrected.
- **"Galat hai" without a figure:** the question is asked again.

**Limits and safeguards:**
- At most one such question per activity or report section, and four per conversation, so it never turns into an interrogation.
- The AI only asks. It never sets a figure, and its question may only use numbers already in the facts or the answer; anything else is dropped.
- Without an AI key the rule checks still run.

**Using Perplexity instead of Claude:** set `PERPLEXITY_API_KEY` (and leave `ANTHROPIC_API_KEY` empty, or set `LLM_PROVIDER=perplexity`). Restart the server, then click *Settings → Services → Test AI connection*, which sends one real test answer and shows whether it was understood.
- Web search is switched off for these requests, because reading an engineer's answer doesn't need it.
- Perplexity ended its original Sonar chat API on 27 September 2026 and is moving everything to newer endpoints. If the test fails with the default endpoint, set `PERPLEXITY_BASE_URL=https://api.perplexity.ai/orchestrator/v1/chat/completions` and `PERPLEXITY_MODEL=perplexity/auto`. Check Perplexity's documentation for the current endpoint and model names.
- If the AI service fails for any reason, the app keeps working with the built-in rules. The last error is shown in Settings.

### Phone calls (Twilio)

Browser voice is not a phone call. In the app, the engineer speaks into the browser: the mic button uses the browser's speech recognition, and questions can be read aloud. That only works while they have the app open. A **real phone call** rings the engineer's mobile, and needs Twilio:

1. Create a Twilio account, buy a voice-capable number, and copy the Account SID and Auth Token.
2. Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` (E.164, e.g. `+1415…`) and `PUBLIC_BASE_URL` (e.g. `https://site.yourcompany.com`, or your ngrok https URL). Restart.
3. On a **trial** account, verify each engineer's number in *Twilio console → Verified Caller IDs*. Trial calls also start with a short Twilio message.
4. Calling Indian mobile numbers may need *Voice → Settings → Geo permissions → India* enabled.

What happens during a call:
- `POST Calls.json` starts the call.
- Twilio fetches `/api/voice/twilio/answer`, and the AI speaks the first question.
- `<Gather input="speech" language="en-IN|hi-IN">` sends each spoken answer to `/api/voice/twilio/gather`. The same engine as the chat processes it, and the next question is spoken back.
- `/api/voice/twilio/status` records ringing, no-answer, busy, completed and duration.

Every webhook is checked two ways: the `X-Twilio-Signature` (HMAC-SHA1 with your auth token) and a per-conversation token. If the engineer hangs up early, the conversation is marked *interrupted*, and the answers given so far are kept.

### WhatsApp

Setup is shown step by step in *Admin → Settings*:
1. Create a Meta Business app with WhatsApp.
2. Copy the token and phone number ID.
3. Verify the recipient numbers.
4. Set the webhook `https://<your-domain>/api/webhooks/whatsapp` with your verify token, and subscribe to **messages**.

Outside the 24-hour window, Site sends the approved template first. The questions start when the engineer replies. For production, create a Utility template and set `WHATSAPP_TEMPLATE*`.

## Daily automatic rounds

In *Project → AI automation*, set:
- automatic rounds on or off
- the time (in `APP_TIMEZONE`, default Asia/Kolkata)
- the channel
- the working days (targets and "yesterday" skip non-working days)
- how many site checks the AI asks after the progress questions

The scheduler checks every minute and claims each project's round once per day, atomically, so a restart never starts it twice. Disable it with `SCHEDULER_ENABLED=false`.

## When the engineer starts the update

Who opens the conversation changes how the AI talks:

| Started by | How the AI behaves |
|---|---|
| Admin, AI update round, daily schedule | The AI acts as the caller: "Good evening Amit ji. This is Site… I am calling regarding…", then asks one question at a time. |
| The engineer (*Start my site update* in the app) | The AI receives the report like the project office does. It greets ("Hi Amit, thanks for sending your update"), lists the engineer's activities with today's targets, and invites them to describe the day in their own words. |

In the engineer-started case, the engineer can cover several activities in one message, for example "Pile installation 15 piles today, rig was under maintenance. Excavation 25 cum". The AI then:
1. works out which part belongs to which activity, using the activity names and units;
2. says back what it understood ("Noted: Pile Installation: 15 piles today against the target of 20 (5 short); reason noted: rig was under maintenance. I'll come to Pile Cap Excavation next.");
3. asks only for what is still missing: machine status, recovery date, tomorrow's target, and so on.

Hinglish and worker counts are understood too, for example "aaj 18 piles hue kyunki labour kam tha, 4 log chahiye". If nothing can be recognised, it goes through the activities one by one. The same validation, storage and history apply.

## Message alerts

Whenever someone messages you, an alert shows **who** (name and role), **where it came from** and **what they said**, with a Reply / Open button:
- **Messages** from an engineer or an admin, in the Site app or on WhatsApp ("Ravi Kumar · Site engineer · Messages · WhatsApp").
- **Site conversations:** an engineer's answer, for the admins ("Site conversation · Green Heights · Tower 1 · 3rd Floor · WhatsApp").
- **Typing:** "Ravi Kumar is typing a message…".

When the Site tab is in the background you also get a short sound and the unread count in the tab title ("(2) Site"). If you allow it (the link in the alert), you also get a desktop notification. No alert is shown for the chat or conversation you are already reading.

## No question asked again and again

- **Read-back confirmations:** a read-back ("12 piles today. Correct?") is confirmed by yes/haan and also by "bilkul", "sab sahi hai", "koi change nahi", "galti nahi", "no change", or by repeating the same figures ("haan 12 sahi hai"). "Galat hai" / "change karo" is a correction.
- **Unclear answers:** an unclear answer is asked again at most once or twice. Then the item is saved as Not reported and the conversation moves on. A figure that was given up on is not asked again.
- **"Nothing" and totals:** "koi pile nahi hua" means 0 piles. A manpower total without the trade split is asked once for the split, then kept as the total.
- **Same issue for several activities:** the same issue for a second activity (e.g. the same cement shortage) is not asked again (quantity, arrival date, responsible). It is noted as "same as reported for …".
- **Follow-ups:** only items from earlier days, the most overdue first, at most 3 per conversation.
- **Safety net:** if the same question would still be sent a third time in a row, it is noted as not reported and the conversation moves on. If an answer cannot be processed three times, the conversation stops politely and the admin is told.

## How the AI decides what to ask

`services/questionEngine.js` is pure and deterministic, and is unit tested. For each conversation it builds an agenda from the database:
1. open action items from earlier conversations (overdue first)
2. each assigned activity:
   - **quantity activity**: "Yesterday … 450 of 1,216 piles", or "On 21 Nov…" after a holiday, or "Earlier today…"
   - **percent activity**: last % and date
3. milestones (location calls)
4. site checks: material, manpower, equipment, quality and safety
5. a confirmation summary

Follow-ups depend on the answer:

| Answer shows | Next question |
|---|---|
| Below today's target | Why were only N completed? (mentions the previous reason if the shortfall repeats) |
| Machinery reason | Is the {rig/excavator} operational now? → when? → who is responsible (creates an action item) |
| Manpower reason | How many additional workers? → by when? (action item) |
| Material / drawing / approval | Which / how much / by when / who (action item) |
| Behind the plan to date | By when will you recover the backlog? |
| Daily vs total unclear | "Is 15 the quantity today or the total so far?" |
| Lower than the last record, more than total scope, wrong unit, > 3× target | asks to confirm / correct before saving |
| Vague or bare "yes" where a name, quantity or date is needed | asks again once, then records it as a gap |

When `ANTHROPIC_API_KEY` is set, each answer is also sent to Claude with the exact field expected, for example `{type: 'quantity', unit: 'piles', previousQuantity: 450, …}`. Claude must return strict JSON. That JSON is validated by `services/validation.js` (ranges, enums, dates) before the engine uses it. If the call fails or the JSON is invalid, the rule-based extractor takes over.

## Data model (MongoDB)

| Collection | Key fields |
|---|---|
| `projects` | name, location, client, buildings/floors, plannedStart/Finish, `settings {workingDays, checks, autoRound {enabled, time, channel}}` |
| `workitems` (activities) | activity, code, building/floor, `measure` quantity\|percent, quantity, unit, completedQuantity, dailyTarget, dailyTargets[], plannedStart, plannedDate, responsibleEngineer, responsiblePerson, progress, status, lastDailyQuantity, tomorrowTarget, expectedRecoveryDate, lastDelayReason, history[] |
| `progressupdates` | project, activity, engineer, conversation, source (ai_conversation/admin), date, previous/today/cumulative/remaining quantity, plannedTarget, shortfall, achievementPct, plannedToDate, scheduleVariance, delayed, delayReason, delayCategory, equipment, manpower, material, tomorrowTarget, expectedRecoveryDate, actionItems[], confirmation, flags |
| `conversations` | project, engineer, scope (engineer/location), activities[], channel (chat/whatsapp/voice), status, communicationStatus (pending, initiated, ringing, in_progress, completed, no_answer, busy, failed, interrupted, abandoned), trigger (manual/round/schedule), messages[] (role, text, at, via), voice {callSid, status, durationSec}, report |
| `records` | every extracted fact with category, field, value, previous value, confirmation (confirmed/unconfirmed/verify), flags |
| `openitems` (action items) | category, description, responsible, dueDate, workItem, status, escalate |
| `reports` | conversation (unique), project, engineer, activities, fileName, storageKey, sizeBytes, version, status, summary, generatedAt |
| `buildings` | project, name, engineer, startDate, plannedFinish, phases[], totals {piles, concreteM3, slabs, slabAreaM2}, baseline {asOf, piles, concreteM3, slabAreaM2, invoiceInr, slabsCompleted[]}, actualStart, monthlyTargets[], csrNorms[], plannedPM[], procurementPlan[], holidays[] |
| `dailyrecords` | one per building per day (unique): building, engineer, date, piles_today, piles_cumulative, rigs_working, concrete[{element, qty_m3}], slab{cast, slab_no, area_m2, start_date, completed_on}, labour{trade: n}, pm[{type, on_site, working, breakdown}], invoice_inr, safety{sts_raised, sts_approved, obs_raised, obs_closed, obs_closed_on_time, incidents, near_misses}, procurement{requests, pos_issued, deliveries, deliveries_on_time, shortages[], stock{}}, issues, plan_tomorrow, raw_text, conversation. Missing = null ("Not reported") |
| `constraintrules` | admin characterisation of constraints: kind keyword/type/occurrence, pattern, key, occurrenceId, label, category, mergeInto, note |
| `users`, `messages`, `milestones`, `notifications` | as before. `openitems` also hold building safety observations (category safety) and hindrances (category hindrance), with `buildingId`, `raisedOn`, `closedOn` |

## The PowerPoint report

Generated automatically when the engineer confirms the summary, by `services/reportJob.js` and `services/reportService.js` (pptxgenjs). It uses only stored data.

1. Project information
2. Executive summary (progress doughnut, KPI cards, activity table, highlights)
3. Activity progress (planned vs actual chart and table)
4. Engineer communication (questions and answers, key points)
5. Delay analysis (reasons, equipment/manpower/material, impact, daily output vs target chart)
6. Recovery and action plan (actions, owners, dates, tomorrow's targets, required run-rate)
7. Conclusion (status, concerns, pending decisions, recommendations)
8. Appendix: the full transcript

Files are saved under `REPORT_DIR` (default `server/reports`); `services/storage.js` is the place to switch to S3/Azure. **Reports are for the project office only:** admins see and download them from *Reports*, the conversation page and the project page. Site engineers never see or download a PowerPoint: every `/api/reports` route is admin-only, and engineers get no report details in any API response.

## API

All routes except auth, health and webhooks need `Authorization: Bearer <token>`.

| Method | Path | Who | Purpose |
|---|---|---|---|
| GET | `/api/health` | public | server, database, AI, WhatsApp, voice, scheduler status |
| POST | `/api/auth/register`, `/api/auth/login` | public | sign up (first = admin), sign in |
| GET/POST/PATCH/DELETE | `/api/activities[/:id]` | read any · write admin | activities with schedule status, today's target, last update; `/:id` adds history, action items and the planned-vs-actual curve. `progressAsOf` sets the date the entered progress refers to |
| GET | `/api/rounds/plan?project=` | admin | which activities need an update, grouped by engineer, with reachability per channel |
| POST | `/api/rounds` | admin | `{project, channel, engineers?}` → one conversation per engineer (skips engineers already in a conversation) |
| PATCH | `/api/rounds/settings/:projectId` | admin | automation, working days, checks |
| GET/POST | `/api/conversations[/:id]`, `/:id/reply`, `/:id/abandon` | admin, or own | start (scope `engineer` with activities, or `location`), answer, transcript with progress updates and report info |
| GET | `/api/analytics/overview?project=`, `/api/analytics/actions` | admin | dashboard data; action items |
| GET | `/api/reports`, `/api/reports/file/:id`, `/api/reports/:conversationId` | admin only | list, download |
| POST | `/api/reports/:conversationId/regenerate` | admin | new version from stored data |
| GET | `/api/progress-updates`, `/api/records` | any | raw stored data (read-only) |
| GET | `/api/activities/types` | any | common activities with their default measure (% complete or quantity) |
| POST | `/api/activities/bulk` | admin | `{project, building, floors[], items[{activity, measure, progress \| quantity, unit, completedQuantity, dailyTarget}], plannedStart, plannedDate, responsibleEngineer, …}` → several activities; duplicates skipped |
| GET/POST/PATCH/DELETE | `/api/buildings[/:id]`, `/defaults`, `/program?start=`, `/:id/records?month=\|date=` | read: admin, or own building · write: admin | building master data (validated), daily records with the raw chat |
| GET / POST | `/api/buildings/tools/combine-suggestions`, `/api/buildings/combine {ids, name?}` | admin | buildings entered once per floor → one building (records moved, scope added up, old entries archived) |
| GET / PUT / POST | `/api/projects/floors?basements&ground&upperFloors&terrace`, `/api/projects/:id/team`, `/:id/assignee?building&floor&activity`, `PUT /:id/buildings/:name/assignments {assignments: [{engineer, floors, works, dailyReport, discipline}], apply?}` (discipline: "" = from the works, "all", structure / finishing / phe / hvac / electrical / fire), `POST /:id/buildings/:name/apply-assignments {mode}`, `POST /:id/buildings/:name/merge-floors` | read: signed in · write: admin | floors from counts; floor-wise / work-wise engineers; engineer for an activity; project building entered once per floor → one building |
| POST | `/api/conversations` `{scope:"building"}` | engineer (own) or admin `{engineer, buildingId}` | start the daily checklist |
| GET | `/api/dashboards/meta`, `/portfolio` (admin), `/building[/:id]` (admin), `/safety`, `/procurement` | engineers: own building (safety, procurement) | dashboard data; filters `from`, `to`, `project`, `buildings` |
| GET | `/api/dashboards/:kind/export.pptx` | admin only | PowerPoint export (`kind` = portfolio, building, safety, procurement) |
| GET | `/api/constraints?from&to&project&buildings&groupBy=type\|building`, `/api/constraints/occurrences?key=`, `/api/constraints/export.pptx` | admin only | constraints dashboard (default: last 90 days), reports of one constraint type, PowerPoint |
| GET/POST/DELETE | `/api/constraints/rules[/:id]` | admin only | characterise: `{kind:"keyword", pattern, label, category}`, `{kind:"type", key, label?, category?, mergeInto?, note?}`, `{kind:"occurrence", occurrenceId, key}` |
| GET | `/api/settings/integrations`, `/api/settings/whatsapp` | admin | service status (no secrets) |
| POST | `/api/voice/twilio/answer`, `/gather`, `/status` | Twilio (signed) | phone call webhooks |
| GET/POST | `/api/webhooks/whatsapp` | Meta (signed) | WhatsApp webhook |

The other routes (engineers, chats, projects, workitems, milestones, openitems, dashboard) are unchanged. Socket.IO events: `call:new`, `call:update`, `report:ready`, `conv:message`, `chat:*`, `presence`, `user:*`. `POST /api/rounds` also takes `reports: ["<buildingId>|<engineerId>"]` to choose daily site reports one by one.

## Tests

```bash
npm test --prefix server      # 170 tests
```

- `test/workflow.test.js` runs the **real Express app and routes over HTTP**, with an in-memory database:
  - admin sign-up, project, engineer
  - activity validation errors and duplicates
  - AI round (and duplicate protection)
  - engineer conversation
  - stored ProgressUpdate and history, analytics
  - report generated once, downloaded as a valid .pptx, and regenerated as version 2 without duplicates
  - role permissions
  - the Twilio call flow with signed webhooks
- `test/formulas.test.js`: one worked example per dashboard formula (same numbers as `docs/FORMULAS.md`)
- `test/dashboards.test.js` (over HTTP):
  - the engineer's free-text daily report, read back and saved as a structured record with the chat
  - a cumulative that goes down, which must be confirmed
  - "Not reported" saved as null
  - all four dashboards with permissions
  - PowerPoint exports
  - rounds that start building checklists
  - master-data validation
- `test/checklist.test.js`: parsing of piles, concrete, labour, P&M, STS, procurement and ₹ amounts; stage-aware sections; slab confirmation; asking for the building when none is assigned
- `test/quantity.test.js`: the pile scenario, behind-plan recovery, machine down, manpower, clarification, wrong unit, implausible figures, Hindi answers
- `test/engine.test.js`, `whatsapp.test.js`, `notifier.test.js`, `report.test.js`: the original flows, WhatsApp, and PPT generation
- Tests use their own sample projects (`server/test/fixtures`) in an in-memory database; they never touch your MongoDB.

When `express`, `mongoose` and the other packages are not installed, the test harness uses small stand-ins from `test/support`. In your project, after `npm install`, the integration test uses the real Express (and the in-memory Mongoose stand-in).

## Deploying

1. Get a MongoDB Atlas connection string.
2. On Render, Railway or a VPS:
   - build: `npm run install:all && npm run build`
   - start: `npm start`
3. Set the environment variables: `MONGO_URI`, `JWT_SECRET`, `NODE_ENV=production`, `CLIENT_URL`. Optionally also set:
   - `ANTHROPIC_API_KEY`
   - the Twilio variables, plus `PUBLIC_BASE_URL` = your https domain
   - the WhatsApp variables
4. Use a persistent disk for `REPORT_DIR`, or implement `services/storage.js` for S3.
5. Create the admin account, then set `ALLOW_SIGNUP=false` if engineers should only be added by the admin.

One Node process serves the API, Socket.IO, the webhooks, the scheduler and the React build. For several instances:
- add the Socket.IO Redis adapter
- keep `SCHEDULER_ENABLED=true`; the daily claim is atomic

## Troubleshooting

| What you see | Fix |
|---|---|
| Windows: `An Application Control policy has blocked this file … rollup.win32-x64-msvc.node` (or `esbuild.exe`) | Windows Smart App Control / company policy blocks unsigned native files. The web app now uses the WebAssembly builds of Rollup and esbuild (`overrides` in `client/package.json`), so nothing native is loaded. Run `npm run reinstall:client` once, then `npm run dev`. Tip: keep the project outside OneDrive (e.g. `C:\projects\site`), so OneDrive does not sync `node_modules` |
| "Cannot reach the Site server" | run `npm run dev` from the project root and read the `[api]` lines |
| "The server cannot connect to the database" | start MongoDB or fix `MONGO_URI` (Atlas: allow your IP) |
| Phone call option greyed out | set all four Twilio variables incl. `PUBLIC_BASE_URL`, restart; check *Settings → Services* |
| Call fails "Twilio rejected the call … verified numbers" | trial account: verify the engineer's number in Twilio |
| Call rings but nothing is spoken | `PUBLIC_BASE_URL` is not reachable from the internet, or not https |
| WhatsApp option greyed out | set `WHATSAPP_TOKEN` and `WHATSAPP_PHONE_NUMBER_ID` |
| "The AI is not working" / the chatbot accepts anything | see **Is my AI working?** above: key in `server/.env`, restart, read the `AI thinking:` line at start, *Settings → Test AI connection*. Even without a key, gibberish is now refused and asked again |
| `AI key is set … but the test failed: … (model not found …)` | remove `GEMINI_MODEL` from `server/.env` to use the default, or use a model name listed in Google AI Studio |
| `… (too many requests or the free quota is used up …)` | wait a minute; for daily use, enable billing on the Google AI Studio key |
| AI round says "No activity needs an update" | activities need a responsible engineer, must be started (planned start ≤ today) and not already updated today |

## Project structure

```
server/src
  app.js                      Express app (routes, webhooks, auth guard, errors)
  index.js                    HTTP server, Socket.IO, DB connection, scheduler
  models/index.js             all Mongoose models
  routes/                     auth, activities, rounds, analytics, reports, conversations, voice, whatsappWebhook, …
  services/questionEngine.js  agenda + one-question-at-a-time flow (pure)
  services/planning.js        working days, targets, planned-to-date, schedule status
  services/extractor.js       numbers (incl. Hindi), units, reasons, dates, yes/no, equipment
  services/validation.js      validates LLM JSON, progress updates and activity input
  services/llm.js             Claude: strict JSON extraction, Hindi/Hinglish phrasing
  services/callService.js     start conversation / process answer (app, WhatsApp, voice)
  services/roundService.js    plan and start AI update rounds
  services/scheduler.js       daily automatic rounds
  services/twilioVoice.js     Twilio REST call, TwiML, signature check
  services/reportJob.js       collect data → build PPT → store file + Report record
  services/reportService.js   7-slide PowerPoint builder
  config/formulas.js          ALL dashboard formulas and default assumptions (one place to replace them)
  services/checklistEngine.js daily building checklist: stage-aware, read-back, conflicts, Not reported (pure)
  services/checklistParse.js  parsing of checklist answers (piles, m³ + element, trades, P&M, STS, ₹, observations)
  services/dailyRecords.js    loads checklist context, saves confirmed sections to DailyRecord
  services/dashboards.js      data for the 4 dashboards
  services/dashboardPpt.js    dashboard PowerPoint export (native charts, Gantt, tables)
  services/storage.js         report file storage (local folder; swap for S3)
client/src
  pages/                      Dashboard, ProjectDetail, ActivityDetail, Calls, CallPage, Reports, ActionItems, Engineers, Messages, Settings, Buildings, …
  pages/dashboards/           Portfolio, BuildingProgress, Constraints
  components/dashCharts.jsx   grouped bars with markers / reference line, S-curves with dashed forecast, combo bar+line, Gantt
  components/                 ActivityModal, RoundModal, StartCallModal, charts (SVG), UI kit
  lib/                        api client, auth, realtime, progress formatting
```
