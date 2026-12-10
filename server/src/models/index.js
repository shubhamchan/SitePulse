const mongoose = require('mongoose');
const { Schema, Types } = mongoose;
const ObjectId = Types.ObjectId;

const CONFIRMATION = ['confirmed', 'unconfirmed', 'verify'];

/* ---------------- Project ---------------- */
const ProjectSchema = new Schema(
  {
    code: { type: String, trim: true },
    name: { type: String, required: true, trim: true },
    client: String,
    location: String,
    buildings: [
      {
        name: { type: String, required: true },
        floors: [String], // e.g. Basement 1, Ground Floor, 1st Floor … Terrace
        // how the floor list was generated (to edit it again): basements, ground floor, upper floors, terrace
        basements: Number,
        ground: Boolean,
        upperFloors: Number,
        terrace: Boolean,
        // who works where: floor-wise and work-wise engineer assignment
        assignments: [
          {
            engineer: { type: Schema.Types.ObjectId, ref: 'User', required: true },
            floors: [String], // empty = all floors
            works: [String], // activity names (Brickwork, Plastering, Column concreting …); empty = all work
            dailyReport: { type: Boolean, default: false }, // also gives the daily site report for these floors
            discipline: { type: String, default: '' }, // kind of work the daily report asks about: '' = from the works, 'all', or a work profile key
          },
        ],
      },
    ],
    status: { type: String, enum: ['active', 'on_hold', 'completed'], default: 'active' },
    description: String,
    plannedStart: Date,
    plannedFinish: Date,
    settings: {
      workingDays: { type: [Number], default: [1, 2, 3, 4, 5, 6] }, // 0 = Sunday … 6 = Saturday
      // Extra questions after activity progress: one combined question, five separate ones, or none
      checks: { type: String, enum: ['combined', 'detailed', 'none'], default: 'combined' },
      autoRound: {
        enabled: { type: Boolean, default: false },
        time: { type: String, default: '18:00' }, // HH:mm in APP_TIMEZONE
        channel: { type: String, enum: ['chat', 'whatsapp', 'voice'], default: 'chat' },
      },
      lastAutoRoundDate: String, // YYYY-MM-DD of the last automatic round
      lastAutoRoundKey: String, // "YYYY-MM-DD@HH:mm": one automatic round per day for each configured time
      lastAutoRound: {
        at: Date,
        date: String,
        time: String,
        started: Number,
        skipped: Number,
        failed: Number,
        message: String, // what happened, shown to the admin
      },
      // after an engineer gives the day's labour, the AI asks what the crew got done (services/productivity.js)
      productivityAsk: {
        enabled: { type: Boolean, default: true },
        eveningAt: { type: String, default: '18:00' }, // day shift: asked at this time (HH:mm, APP_TIMEZONE)
        nightFrom: { type: String, default: '20:00' }, // labour given from this time = a night shift …
        morningAt: { type: String, default: '09:00' }, // … asked the next morning at this time
        channel: { type: String, enum: ['chat', 'whatsapp', 'voice'], default: 'chat' },
      },
    },
  },
  { timestamps: true }
);

/* ---------------- User (admin / engineer) ---------------- */
const UserSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true, unique: true },
    phone: { type: String, trim: true },
    passwordHash: { type: String, select: false },
    role: { type: String, enum: ['admin', 'engineer'], default: 'engineer', index: true },
    designation: { type: String, default: 'Site Engineer' },
    // working shift: the day engineer is asked their crew's work in the evening, the night engineer the next morning
    // (not set = from the time of their labour report, see services/productivity.js)
    shift: { type: String, enum: ['day', 'night'] },
    // engineers of the other shift on the same building and work: each is asked about the other's activities too
    shiftPartners: [{ type: ObjectId, ref: 'User' }],
    language: { type: String, enum: ['english', 'hinglish', 'hindi'], default: 'english' },
    projects: [{ type: ObjectId, ref: 'Project' }],
    active: { type: Boolean, default: true },
    pendingApproval: { type: Boolean, default: false }, // self sign-up waiting for an admin
    approvedAt: Date,
    approvedBy: { type: ObjectId, ref: 'User' },
    deletedAt: Date,
    deletedEmail: String, // original email of a deleted account (email is freed for reuse)
    whatsappOptIn: { type: Boolean, default: true },
    whatsappLastInboundAt: Date, // last message received from this user on WhatsApp (opens the 24 h window)
    lastLoginAt: Date,
    // forgot password: the user asks, an admin gives a one-time code, the user sets a new password with it
    resetRequestedAt: Date,
    resetCodeHash: { type: String, select: false },
    resetCodeExpires: Date,
    resetAttempts: { type: Number, default: 0 },
  },
  { timestamps: true }
);
UserSchema.set('toJSON', { transform: (doc, ret) => { delete ret.passwordHash; delete ret.resetCodeHash; return ret; } });

/* ---------------- Work item = project activity ---------------- */
// measure "quantity": tracked as completed quantity against a total (e.g. 450 of 1216 piles) with a daily target.
// measure "percent":  tracked as % complete.
const WorkItemSchema = new Schema(
  {
    project: { type: ObjectId, ref: 'Project', required: true, index: true },
    building: { type: String, default: '' },
    floor: { type: String, default: '' },
    activity: { type: String, required: true, trim: true }, // e.g. Pile Installation
    code: { type: String, trim: true },
    description: String,
    category: { type: String, default: 'structure' }, // structure | finishing | mep | other
    measure: { type: String, enum: ['quantity', 'percent'], default: 'percent' },
    countsAsConcrete: { type: Boolean, default: null }, // construction dashboards: null = decide from the unit (m³) and name
    quantity: { type: Number, min: 0 }, // total scope, e.g. 1216
    unit: { type: String, trim: true }, // e.g. piles
    completedQuantity: { type: Number, default: 0, min: 0 },
    dailyTarget: { type: Number, min: 0 },
    dailyTargets: [{ date: String, quantity: Number }], // date-specific targets (YYYY-MM-DD) override dailyTarget
    plannedStart: Date,
    plannedDate: Date, // planned completion
    responsibleEngineer: { type: ObjectId, ref: 'User', index: true },
    responsiblePerson: { type: String, trim: true }, // e.g. subcontractor / foreman
    progress: { type: Number, default: 0, min: 0, max: 100 },
    progressUpdatedAt: Date,
    progressConfirmation: { type: String, enum: CONFIRMATION, default: 'confirmed' },
    status: { type: String, enum: ['not_started', 'in_progress', 'completed', 'on_hold'], default: 'not_started' },
    forecastDate: Date, // engineer's latest completion forecast
    lastDailyQuantity: Number,
    tomorrowTarget: Number, // engineer's expected production for the next working day
    expectedRecoveryDate: Date,
    lastDelayReason: String,
    lastUpdateAt: Date,
    milestone: { type: ObjectId, ref: 'Milestone' }, // milestone this activity feeds into
    history: [
      {
        at: { type: Date, default: Date.now },
        progress: Number,
        previous: Number,
        completedQuantity: Number,
        forecastDate: Date,
        source: String,
        confirmation: { type: String, enum: CONFIRMATION },
        conversation: { type: ObjectId, ref: 'Conversation' },
      },
    ],
  },
  { timestamps: true }
);

/* ---------------- Progress update: one historical record per activity per conversation ---------------- */
const ProgressUpdateSchema = new Schema(
  {
    project: { type: ObjectId, ref: 'Project', required: true, index: true },
    activity: { type: ObjectId, ref: 'WorkItem', required: true, index: true },
    engineer: { type: ObjectId, ref: 'User', index: true },
    conversation: { type: ObjectId, ref: 'Conversation', index: true },
    source: { type: String, enum: ['ai_conversation', 'admin'], default: 'ai_conversation' },
    date: { type: String, index: true }, // reporting day, YYYY-MM-DD (APP_TIMEZONE)
    reportedAt: { type: Date, default: Date.now },
    activityName: String,
    measure: { type: String, enum: ['quantity', 'percent'] },
    unit: String,
    totalQuantity: Number,
    previousQuantity: Number,
    todayQuantity: Number, // quantity reported for the day
    cumulativeQuantity: Number,
    remainingQuantity: Number,
    plannedTarget: Number, // admin's target for the day
    shortfall: Number, // plannedTarget - todayQuantity (negative = excess)
    achievementPct: Number, // todayQuantity / plannedTarget * 100
    plannedToDate: Number, // planned cumulative quantity (or %) by this date
    scheduleVariance: Number, // actual - planned to date (negative = behind)
    previousPercent: Number,
    currentPercent: Number,
    delayed: Boolean,
    delayReason: String,
    delayCategory: String, // machinery | manpower | material | weather | drawing | approval | other
    equipment: { name: String, operational: Boolean, expectedDate: Date },
    manpower: { additionalRequired: Number, trade: String, expectedDate: Date },
    material: { items: String, quantity: String, expectedDate: Date },
    alternativeArrangement: String,
    tomorrowTarget: Number,
    expectedRecoveryDate: Date,
    expectedCompletionDate: Date,
    actionItems: [{ type: ObjectId, ref: 'OpenItem' }],
    confirmation: { type: String, enum: CONFIRMATION, default: 'unconfirmed' },
    flags: [String],
    notes: String,
  },
  { timestamps: true }
);
// one update per activity per conversation; updates imported without a conversation are not covered
ProgressUpdateSchema.index({ conversation: 1, activity: 1 }, { unique: true, partialFilterExpression: { source: 'ai_conversation', conversation: { $exists: true } } });
ProgressUpdateSchema.index({ activity: 1, reportedAt: -1 });

/* ---------------- Milestone ---------------- */
const MilestoneSchema = new Schema(
  {
    project: { type: ObjectId, ref: 'Project', required: true, index: true },
    building: { type: String, required: true },
    floor: { type: String, required: true },
    name: { type: String, required: true }, // e.g. Slab casting
    plannedDate: { type: Date, required: true },
    revisedDate: Date,
    status: { type: String, enum: ['planned', 'on_track', 'at_risk', 'delayed', 'completed'], default: 'planned' },
    delayReason: String,
    history: [
      {
        at: { type: Date, default: Date.now },
        revisedDate: Date,
        status: String,
        note: String,
        confirmation: { type: String, enum: CONFIRMATION },
        conversation: { type: ObjectId, ref: 'Conversation' },
      },
    ],
  },
  { timestamps: true }
);

/* ---------------- Open item (issue / action / follow-up) ---------------- */
const OpenItemSchema = new Schema(
  {
    project: { type: ObjectId, ref: 'Project', required: true, index: true },
    building: String,
    floor: String,
    buildingId: { type: ObjectId, ref: 'Building', index: true }, // set for building safety observations and hindrances
    engineer: { type: ObjectId, ref: 'User' },
    workItem: { type: ObjectId, ref: 'WorkItem', index: true },
    category: {
      type: String,
      enum: ['material', 'manpower', 'machinery', 'quality', 'safety', 'delay', 'approval', 'drawing', 'action', 'hindrance', 'other'],
      default: 'action',
    },
    description: { type: String, required: true },
    responsible: String,
    dueDate: Date,
    status: { type: String, enum: ['open', 'closed'], default: 'open', index: true },
    confirmation: { type: String, enum: CONFIRMATION, default: 'unconfirmed' },
    postponeCount: { type: Number, default: 0 },
    escalate: { type: Boolean, default: false },
    updates: [{ at: { type: Date, default: Date.now }, text: String, conversation: { type: ObjectId, ref: 'Conversation' } }],
    sourceConversation: { type: ObjectId, ref: 'Conversation' },
    raisedOn: String, // site date YYYY-MM-DD the item was raised
    closedOn: String, // site date YYYY-MM-DD it was closed
    closedAt: Date,
    closedInConversation: { type: ObjectId, ref: 'Conversation' },
    lastAskedAt: Date, // the last time the engineer was asked about it (check-ins are spaced from here)
    // not resolved by its date: escalated to the project office, not asked again until the office replies
    awaitingOffice: { type: Boolean, default: false },
    escalatedAt: Date,
    officeReply: String, // the office's reason / plan, passed on to the engineer
    officeReplyAt: Date,
    officeReplyBy: String,
  },
  { timestamps: true }
);


/* ---------------- Building master data (dashboards) ---------------- */
// Entered once per building by the admin. Dates are site dates 'YYYY-MM-DD'. Empty values fall back to
// the defaults in config/formulas.js.
const BuildingSchema = new Schema(
  {
    project: { type: ObjectId, ref: 'Project', required: true, index: true },
    name: { type: String, required: true, trim: true },
    projectBuilding: { type: String, trim: true }, // the project's building name its activities use (default: same as name)
    concreteSource: { type: String, enum: ['auto', 'checklist', 'activities'], default: 'auto' }, // where concrete m³ comes from
    engineer: { type: ObjectId, ref: 'User', index: true }, // the site engineer who reports for this building
    startDate: { type: String, required: true },
    plannedFinish: String,
    // finishedOn: the phase's actual finish (until then a phase past its baseline finish is late, more each day)
    phases: [{ phase: Number, name: String, work: String, start: String, finish: String, finishedOn: String }],
    totals: { piles: Number, concreteM3: Number, slabs: Number, slabAreaM2: Number, invoiceInr: Number },
    // progress done before daily chat records started
    baseline: {
      asOf: String,
      piles: Number,
      concreteM3: Number,
      slabAreaM2: Number,
      invoiceInr: Number,
      slabsCompleted: [{ slab_no: Number, completed_on: String, area_m2: Number }],
    },
    actualStart: { piles: String, concrete: String, slab: String }, // optional real start dates (strike rate)
    // the monthly plan, entered by the admin at the start of each month: piles / concrete / slab area / invoice, and
    // items: the plan of the building's other work quantities (scopeItems), by key
    monthlyTargets: [{
      month: String, piles: Number, concreteM3: Number, slabAreaM2: Number, invoiceInr: Number,
      items: [{ _id: false, key: String, qty: Number }], note: String, setBy: { type: ObjectId, ref: 'User' }, setAt: Date,
    }],
    // work quantities besides piles, concrete and slabs (raft area, raft concrete, brickwork …): the total, and where the
    // work done comes from: an activity of the building (all floors), or a concrete element (raft, column …)
    scopeItems: [{ _id: false, key: String, name: String, unit: String, total: Number, activity: String, element: String }],
    csrNorms: [{ trade: String, metric: String, manDaysPerUnit: Number }],
    plannedPM: [{ type: { type: String }, planned: Number }],
    procurementPlan: [{ material: String, label: String, unit: String, perConcreteM3: Number, leadTimeDays: Number, openingStock: Number }],
    holidays: [String],
    weeklyOff: [Number],
    active: { type: Boolean, default: true },
  },
  { timestamps: true, minimize: false } // keep empty objects (conversation state / "no workers" = {})
);

/* ---------------- Daily record (one building, one day) ---------------- */
// Saved from the daily chat checklist. null / missing = "Not reported" (never 0).
const DailyRecordSchema = new Schema(
  {
    project: { type: ObjectId, ref: 'Project', required: true, index: true },
    building: { type: ObjectId, ref: 'Building', required: true, index: true },
    buildingName: String,
    engineer: { type: ObjectId, ref: 'User' },
    engineerName: String,
    floors: [String], // the floors this engineer reports for (empty = the whole building)
    date: { type: String, required: true }, // YYYY-MM-DD
    piles_today: Number,
    piles_cumulative: Number,
    rigs_working: Number,
    concrete: Schema.Types.Mixed, // [{ element, qty_m3 }]; [] = no concrete today; null = not reported
    slab: { cast: Boolean, slab_no: Number, area_m2: Number, start_date: String, completed_on: String },
    labour: Schema.Types.Mixed, // { mason: 12, carpenter: 8, … }; null = not reported
    pm: Schema.Types.Mixed, // [{ type, on_site, working, breakdown }]
    invoice_inr: Number,
    safety: {
      sts_raised: Number,
      sts_approved: Number,
      obs_raised: Number,
      obs_closed: Number,
      obs_closed_on_time: Number,
      incidents: Number,
      near_misses: Number,
    },
    procurement: {
      requests: Number,
      pos_issued: Number,
      deliveries: Number,
      deliveries_on_time: Number,
      shortages: Schema.Types.Mixed, // ['cement']; [] = none; null = not reported
      stock: Schema.Types.Mixed, // { cement: 1200, steel: 45 } when the engineer reported stock
    },
    issues: String,
    plan_tomorrow: String,
    // the engineer's reasons when the AI questioned a figure: [{ section, question, answer, code, at }]
    explanations: Schema.Types.Mixed,
    raw_text: String, // the chat as it happened (engineer and assistant lines)
    conversation: { type: ObjectId, ref: 'Conversation' },
    source: { type: String, enum: ['chat', 'whatsapp', 'voice', 'seed', 'admin', 'app'], default: 'chat' }, // app: P&M / labour entered on the engineer's home page
    confirmations: [{ field: String, previous: Schema.Types.Mixed, value: Schema.Types.Mixed, note: String }], // conflicts the engineer confirmed
    pmAt: Date, // when the P&M of this record was given (the latest P&M of the day is the building's)
    pmBy: String, // who gave it
    pmShared: Boolean, // this record's P&M is the building's one list of the day (edited on a home page / by the office)
    labourAt: Date, // when the labour of this record was given (home page or chat)
    labourByOffice: Boolean, // the labour was filled in by the project office: it counts only while no engineer gave labour that day
    labourGroup: String, // 'mep': an MEP engineer's crew (HVAC, fire fighting, PHE, electrical), counted apart from the civil labour
    labourKinds: [String], // that engineer's kinds of MEP work (e.g. ['electrical'])
  },
  { timestamps: true, minimize: false } // keep empty objects (conversation state / "no workers" = {})
);
// one report per building, day and engineer (several engineers can report their floors; dashboards add them up)
DailyRecordSchema.index({ building: 1, date: 1, engineer: 1 }, { unique: true });

/* ---------------- Constraint characterisation (admin) ---------------- */
// kind "keyword": when the engineer's words contain the pattern, the constraint is this label / category
// kind "type":    rename / re-categorise a constraint type, or merge it into another type
// kind "occurrence": move one reported constraint to another type
const ConstraintRuleSchema = new Schema(
  {
    kind: { type: String, enum: ['keyword', 'type', 'occurrence'], required: true },
    key: String, // constraint type key (type / occurrence rules)
    occurrenceId: String,
    pattern: String, // keyword rule: words separated by commas, any of them matches
    label: String,
    category: String,
    mergeInto: String,
    note: String,
    createdBy: String,
  },
  { timestamps: true }
);

/* ---------------- Conversation (one site call) ---------------- */
const ConversationSchema = new Schema(
  {
    project: { type: ObjectId, ref: 'Project', required: true, index: true },
    // scope "engineer": an AI update round covering the activities this engineer is responsible for
    // scope "location": the original per building/floor site call
    // scope "building": the daily site checklist of one building (dashboards)
    scope: { type: String, enum: ['engineer', 'location', 'building'], default: 'location' },
    buildingId: { type: ObjectId, ref: 'Building' },
    reportDate: String, // site date YYYY-MM-DD the building checklist is for
    dailyRecord: { type: ObjectId, ref: 'DailyRecord' },
    building: { type: String, default: '' },
    floor: { type: String, default: '' },
    activities: [{ type: ObjectId, ref: 'WorkItem' }],
    // work first, then the daily site report: what to start when this conversation is finished
    next: { type: Schema.Types.Mixed, default: undefined },
    nextConversation: { type: ObjectId, ref: 'Conversation' },
    engineer: { type: ObjectId, ref: 'User', required: true, index: true },
    channel: { type: String, enum: ['chat', 'whatsapp', 'voice'], default: 'chat' },
    language: { type: String, enum: ['english', 'hinglish', 'hindi'], default: 'english' },
    trigger: { type: String, enum: ['manual', 'round', 'schedule'], default: 'manual' },
    startedBy: { type: ObjectId, ref: 'User' },
    status: { type: String, enum: ['active', 'completed', 'abandoned'], default: 'active', index: true },
    // delivery / call status of the communication itself
    communicationStatus: {
      type: String,
      enum: ['pending', 'initiated', 'ringing', 'in_progress', 'completed', 'no_answer', 'busy', 'failed', 'interrupted', 'abandoned'],
      default: 'pending',
    },
    communicationError: String,
    attempts: { type: Number, default: 0 },
    voice: { callSid: String, status: String, durationSec: Number, error: String },
    lastActivityAt: Date,
    messages: [
      {
        role: { type: String, enum: ['ai', 'engineer', 'system'] },
        by: { type: ObjectId, ref: 'User' }, // who typed the answer (engineer, or admin answering on their behalf)
        via: { type: String, enum: ['app', 'whatsapp', 'voice'], default: 'app' },
        text: String,
        normalized: String, // what the chatbot understood, when it differs from the words said (misheard words fixed, numbers as digits, AI's reading)
        fixes: { type: Schema.Types.Mixed }, // [{ heard, meant }] words corrected from speech recognition
        alternatives: [String], // other transcripts from the speech recogniser
        confidence: Number, // speech recogniser confidence 0–1
        check: { type: Schema.Types.Mixed }, // the chatbot's thinking on this answer: { verdict, understood, source }
        // the chatbot's judgement of an answer: does it tell the office something? Only important answers (with
        // the question they answered) are kept once the conversation ends (services/importance.js)
        important: Boolean,
        note: String, // the important point in one line
        at: { type: Date, default: Date.now },
      },
    ],
    compactedAt: Date, // when the routine messages were left out (the conversation had ended)
    routineRemoved: { type: Number, default: 0 }, // how many routine messages (greetings, "ok", re-asks …) were not kept
    state: { type: Schema.Types.Mixed }, // question-engine state
    // who opened the conversation: the project office (admin / schedule) asks, or the engineer reports on their own
    initiator: { type: String, enum: ['admin', 'engineer'], default: 'admin' },
    purpose: { type: String, enum: ['productivity'] }, // productivity: the follow-up after the engineer's labour report
    // Writes that failed while the conversation went on (shown to the admin, never silently lost)
    saveErrors: [{ at: Date, step: String, error: String, answer: String }],
    summary: [String],
    corrected: { type: Boolean, default: false },
    completedAt: Date,
    report: { fileName: String, generatedAt: Date, reportId: { type: ObjectId, ref: 'Report' } },
  },
  { timestamps: true, minimize: false } // keep empty objects (conversation state / "no workers" = {})
);
ConversationSchema.index({ engineer: 1, project: 1, status: 1 });

/* ---------------- Chat message (admin <-> engineer) ---------------- */
// One thread per engineer; every admin sees every engineer thread.
const MessageSchema = new Schema(
  {
    engineer: { type: ObjectId, ref: 'User', required: true, index: true },
    sender: { type: ObjectId, ref: 'User', required: true },
    senderRole: { type: String, enum: ['admin', 'engineer', 'system'], required: true },
    text: { type: String, required: true, trim: true, maxlength: 4000 },
    readByEngineerAt: Date,
    readByAdminAt: Date,
    via: { type: String, enum: ['app', 'whatsapp'], default: 'app' },
    whatsapp: { status: String, error: String, at: Date }, // delivery of an admin message to the engineer's WhatsApp
  },
  { timestamps: true }
);
MessageSchema.index({ engineer: 1, createdAt: -1 });

/* ---------------- Notification (outgoing WhatsApp log) ---------------- */
const NotificationSchema = new Schema(
  {
    user: { type: ObjectId, ref: 'User', index: true },
    channel: { type: String, enum: ['whatsapp'], default: 'whatsapp' },
    kind: { type: String, enum: ['chat', 'call', 'call_question', 'test'], required: true },
    to: String,
    text: String,
    mode: { type: String, enum: ['text', 'template'] },
    // queued -> sent -> delivered -> read | failed | waiting_reply (template sent; text goes out once the engineer replies)
    status: { type: String, enum: ['queued', 'sent', 'delivered', 'read', 'failed', 'waiting_reply'], default: 'queued', index: true },
    providerId: { type: String, index: true },
    error: String,
    ref: { message: { type: ObjectId, ref: 'Message' }, conversation: { type: ObjectId, ref: 'Conversation' } },
  },
  { timestamps: true }
);

/* ---------------- Record (each stored Q&A / extracted fact) ---------------- */
const RecordSchema = new Schema(
  {
    conversation: { type: ObjectId, ref: 'Conversation', required: true, index: true },
    project: { type: ObjectId, ref: 'Project', required: true, index: true },
    building: String,
    floor: String,
    engineer: { type: ObjectId, ref: 'User' },
    question: String,
    answer: String,
    category: String, // progress | delay | material | manpower | machinery | quality | safety | milestone | plan | action | correction
    activity: String,
    activityId: { type: ObjectId, ref: 'WorkItem' },
    field: String,
    value: Schema.Types.Mixed,
    extracted: Schema.Types.Mixed, // structured JSON extracted from the answer (validated)
    previousValue: Schema.Types.Mixed,
    unit: String,
    kind: { type: String, enum: ['fact', 'forecast', 'note'], default: 'fact' },
    confirmation: { type: String, enum: CONFIRMATION, default: 'unconfirmed' },
    flags: [String], // conflict | gap | escalation
    dataSource: { type: String, default: 'engineer' },
    summary: String,
  },
  { timestamps: true }
);

/* ---------------- Productivity follow-up (one per engineer and day with labour) ---------------- */
// The engineer gave the day's labour: the AI asks later what the crew got done (services/productivity.js)
const ProductivityCheckSchema = new Schema(
  {
    engineer: { type: ObjectId, ref: 'User', required: true, index: true },
    engineerName: String,
    project: { type: ObjectId, ref: 'Project', index: true },
    date: { type: String, required: true }, // the day the shift began (a night shift: the evening it started), YYYY-MM-DD
    labourDate: String, // the day of the engineer's labour record (a night's labour given after midnight: the next day)
    shift: { type: String, enum: ['day', 'night'], default: 'day' },
    labourAt: Date, // when the engineer first gave the labour that day
    labourTotal: Number, // workers, all their buildings together
    buildings: [{ building: { type: ObjectId, ref: 'Building' }, name: String, workers: Number }],
    askAt: Date, // when the follow-up goes out
    // waiting → asking → asked | already_reported (the work was updated in the shift) | nothing_to_ask (no open work)
    // | no_workers | missed (engineer busy / server off too long) | failed | off (switched off for the project)
    status: { type: String, enum: ['waiting', 'asking', 'asked', 'already_reported', 'nothing_to_ask', 'no_workers', 'missed', 'failed', 'off'], default: 'waiting', index: true },
    tries: { type: Number, default: 0 },
    askedAt: Date,
    conversations: [{ type: ObjectId, ref: 'Conversation' }],
    note: String, // why it was not asked, or what went wrong
  },
  { timestamps: true }
);
ProductivityCheckSchema.index({ engineer: 1, date: 1 }, { unique: true });
ProductivityCheckSchema.index({ status: 1, askAt: 1 });

/* ---------------- Report (generated PowerPoint) ---------------- */
const ReportSchema = new Schema(
  {
    conversation: { type: ObjectId, ref: 'Conversation', required: true, unique: true },
    project: { type: ObjectId, ref: 'Project', index: true },
    engineer: { type: ObjectId, ref: 'User', index: true },
    activities: [{ type: ObjectId, ref: 'WorkItem' }],
    activityNames: [String],
    fileName: String,
    storageKey: String, // path inside REPORT_DIR (or object key in other storage)
    sizeBytes: Number,
    version: { type: Number, default: 1 },
    status: { type: String, enum: ['ready', 'failed'], default: 'ready' },
    error: String,
    reportDate: String, // YYYY-MM-DD
    summary: Schema.Types.Mixed, // headline numbers shown in the report list
    generatedAt: Date,
  },
  { timestamps: true }
);

module.exports = {
  Project: mongoose.model('Project', ProjectSchema),
  User: mongoose.model('User', UserSchema),
  Message: mongoose.model('Message', MessageSchema),
  Notification: mongoose.model('Notification', NotificationSchema),
  WorkItem: mongoose.model('WorkItem', WorkItemSchema),
  Milestone: mongoose.model('Milestone', MilestoneSchema),
  OpenItem: mongoose.model('OpenItem', OpenItemSchema),
  Conversation: mongoose.model('Conversation', ConversationSchema),
  Record: mongoose.model('Record', RecordSchema),
  ProgressUpdate: mongoose.model('ProgressUpdate', ProgressUpdateSchema),
  Report: mongoose.model('Report', ReportSchema),
  ProductivityCheck: mongoose.model('ProductivityCheck', ProductivityCheckSchema),
  Building: mongoose.model('Building', BuildingSchema),
  DailyRecord: mongoose.model('DailyRecord', DailyRecordSchema),
  ConstraintRule: mongoose.model('ConstraintRule', ConstraintRuleSchema),
};
