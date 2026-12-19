import crypto from "crypto";
import mongoose from "mongoose";
import { detectStates, articleText } from "./geo.js";

const factCheckSchema = new mongoose.Schema(
  {
    claim: { type: String },
    verdict: String,
    // The assistant's own answer text (whatWeFound). Stored separately from the
    // formatted WhatsApp string so the website feed can show the query AND the
    // response without re-parsing the message.
    response: String,
    // The civic tag. A record is only shown on the public feed when this is not
    // false: true means the request was Nigerian civic/political fact-checking,
    // false means general chat or an off-topic redirect. Legacy records written
    // before the field existed have no value and remain visible.
    civic: { type: Boolean, default: null },
    channel: { type: String, default: "test" },
    intent: String,
    state: String,
    searchQuery: String,
    routerSource: String,
    timestamp: { type: Date, default: Date.now },
    hashedFrom: String,
  },
  { autoIndex: true }
);
factCheckSchema.index({ timestamp: -1 });
factCheckSchema.index({ civic: 1, timestamp: -1 });
factCheckSchema.index({ claim: "text" });

const FactCheck = mongoose.model("FactCheck", factCheckSchema);

const articleSchema = new mongoose.Schema(
  {
    title: { type: String, required: true },
    link: { type: String, unique: true },
    snippet: String,
    content: String,
    imageUrl: String,
    source: String,
    sourceBase: String,
    category: { type: String, default: "news" },
    region: String,
    // Nigerian states named anywhere in the headline or body. Inferred by
    // services/geo.js at scrape time; the map groups stories on primaryState and
    // a story spanning a border can honestly carry more than one.
    states: { type: [String], default: [], index: true },
    primaryState: { type: String, default: null },
    pubDate: Date,
    createdAt: { type: Date, default: Date.now },
  },
  { autoIndex: true }
);
articleSchema.index({ title: "text", snippet: "text", content: "text", source: "text" });
articleSchema.index({ pubDate: -1 });
articleSchema.index({ primaryState: 1, pubDate: -1 });
articleSchema.index({ createdAt: 1 }, { expireAfterSeconds: (Number(process.env.ARTICLE_TTL_DAYS) || 180) * 86400 });

const Article = mongoose.model("Article", articleSchema);

const reportSchema = new mongoose.Schema({
  type: { type: String, enum: ["violence", "misconduct", "unrest"], required: true },
  description: { type: String, required: true },
  state: { type: String, required: true },
  lga: { type: String, required: true },
  evidence: String,
  // Optional evidence a reporter attaches: a downscaled image as a data URL, and
  // a link to a video or post. Both are capped before they reach here.
  evidenceImage: String,
  evidenceUrl: String,
  status: { type: String, enum: ["pending", "approved", "rejected"], default: "pending" },
  timestamp: { type: Date, default: Date.now },
});

const Report = mongoose.model("Report", reportSchema);

const adminUserSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: [true, "Email is required"],
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^\S+@\S+\.\S+$/, "Please provide a valid email address"],
    },
    passwordHash: {
      type: String,
      required: [true, "Password hash is required"],
      select: false,
    },
    name: {
      type: String,
      required: [true, "Name is required"],
      trim: true,
    },
    role: {
      type: String,
      enum: ["superadmin", "moderator"],
      default: "moderator",
    },
    lastLogin: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    autoIndex: true,
  }
);
const AdminUser = mongoose.model("AdminUser", adminUserSchema);

const profileSuggestionSchema = new mongoose.Schema(
  {
    politicianSlug: {
      type: String,
      required: [true, "Politician slug is required"],
      trim: true,
      index: true,
    },
    politicianName: {
      type: String,
      required: [true, "Politician name is required"],
      trim: true,
    },
    field: {
      type: String,
      default: "general",
    },
    suggestedText: {
      type: String,
      required: [true, "Suggested text is required"],
      trim: true,
    },
    sourceUrl: {
      type: String,
      required: [true, "Source citation URL is required"],
      trim: true,
    },
    status: {
      type: String,
      enum: ["pending", "approved", "rejected"],
      default: "pending",
      index: true,
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "AdminUser",
      default: null,
    },
    reviewNotes: {
      type: String,
      default: "",
    },
  },
  {
    timestamps: true,
    autoIndex: true,
  }
);
profileSuggestionSchema.index({ status: 1, createdAt: -1 });

const ProfileSuggestion = mongoose.model("ProfileSuggestion", profileSuggestionSchema);

const feedbackSchema = new mongoose.Schema({
  message: { type: String, required: true, trim: true },
  email: { type: String, trim: true, default: "" },
  rating: { type: Number, min: 1, max: 5, default: null },
  page: { type: String, trim: true, default: "" },
  status: { type: String, enum: ["new","reviewed","archived"], default: "new" },
  timestamp: { type: Date, default: Date.now },
}, { autoIndex: true });
feedbackSchema.index({ timestamp: -1 });
const Feedback = mongoose.model("Feedback", feedbackSchema);

// One shared connection attempt. Several call sites (the scraper, the boot
// backfill, an HTTP request) can race here on a cold start; without this they
// each call mongoose.connect() and a losing attempt rejects unhandled, which
// takes the process down.
let connecting = null;

mongoose.connection.on("error", (err) =>
  console.error(`[DB] connection error: ${err.message}`)
);

const calendarSubscriberSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, lowercase: true, trim: true, index: true },
    format: { type: String, default: "ics_email" },
    source: { type: String, default: "web_calendar" },
    sentCount: { type: Number, default: 1 },
    lastSentAt: { type: Date, default: Date.now },
  },
  { timestamps: true, autoIndex: true }
);
const CalendarSubscriber = mongoose.model("CalendarSubscriber", calendarSubscriberSchema);

const LOOKUP_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const lookupSessionSchema = new mongoose.Schema(
  {
    senderHash: { type: String, required: true, unique: true, index: true },
    step: { type: String, default: "idle" },
    goal: { type: String, default: "find_pu" },
    officeFilter: { type: String, default: null },
    originalRequest: { type: String, default: "" },
    selections: {
      stateId: { type: String, default: "" },
      stateName: { type: String, default: "" },
      lgaId: { type: String, default: "" },
      lgaName: { type: String, default: "" },
      wardId: { type: String, default: "" },
      wardName: { type: String, default: "" },
      puCode: { type: String, default: "" },
      puName: { type: String, default: "" },
    },
    page: { type: Number, default: 0 },
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + LOOKUP_SESSION_TTL_MS),
    },
  },
  { timestamps: true, autoIndex: true }
);
lookupSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
const LookupSession = mongoose.model("LookupSession", lookupSessionSchema);
const memoryLookupSessions = new Map();

export async function connectDB() {
  if (mongoose.connection.readyState === 1) return true;
  if (!process.env.MONGODB_URI) {
    console.warn("[DB] MONGODB_URI not set \u2014 running without persistent storage.");
    return false;
  }

  if (!connecting) {
    connecting = mongoose
      .connect(process.env.MONGODB_URI, {
        // A cold SRV lookup plus TLS handshake on a free-tier cluster can take
        // longer than five seconds, which is what made the first deploy flap.
        serverSelectionTimeoutMS: 15000,
        connectTimeoutMS: 20000,
        socketTimeoutMS: 45000,
        maxPoolSize: 10,
      })
      .then(async () => {
        await Promise.allSettled([
          FactCheck.init(),
          Article.init(),
          Report.init(),
          AdminUser.init(),
          ProfileSuggestion.init(),
          CalendarSubscriber.init(),
          LookupSession.init(),
        ]);
        console.log("[DB] MongoDB connected");
        return true;
      })
      .finally(() => {
        connecting = null;
      });
  }

  try {
    return await connecting;
  } catch (err) {
    // Never throw. Callers treat a false return as "no storage" and degrade;
    // throwing here is what crashed the server on an unreachable database.
    console.error(`[DB] connect failed: ${err.message.split("\\n")[0]}`);
    return false;
  }
}

export function isDbConnected() {
  return mongoose.connection.readyState === 1;
}

export async function saveFactCheck(data) {
  try {
    await connectDB();
    if (!isDbConnected()) return null;
    return await FactCheck.create(data);
  } catch (err) {
    console.error(`DB save error: ${err.message}`);
    return null;
  }
}

export async function getRecentFactChecks(limit = 20, { civicOnly = true } = {}) {
  try {
    await connectDB();
    if (!isDbConnected()) return [];
    // The public feed only shows responses that carry the civic tag. `$ne: false`
    // rather than `=== true` keeps legacy rows (written before the field existed)
    // visible instead of blanking the feed on deploy.
    const query = civicOnly ? { civic: { $ne: false } } : {};
    return await FactCheck.find(query)
      .sort({ timestamp: -1 })
      .limit(limit)
      .lean();
  } catch (err) {
    console.error(`DB read error: ${err.message}`);
    return [];
  }
}

export async function saveArticles(articles) {
  try {
    await connectDB();
    if (!isDbConnected() || articles.length === 0) return 0;
    const ops = articles.map((a) => ({
      updateOne: {
        filter: { link: a.link },
        update: { $set: { ...a, createdAt: new Date() } },
        upsert: true,
      },
    }));
    const result = await Article.bulkWrite(ops, { ordered: false });
    return result.upsertedCount + result.modifiedCount;
  } catch (err) {
    console.error(`DB article save error: ${err.message}`);
    return 0;
  }
}

export async function searchArticles(claim, limit = 8) {
  try {
    await connectDB();
    if (!isDbConnected()) return [];
    const terms = claim
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 2)
      .slice(0, 8)
      .join(" ");
    if (!terms) return [];
    return await Article.find(
      { $text: { $search: terms } },
      { score: { $meta: "textScore" } }
    )
      .sort({ score: { $meta: "textScore" }, pubDate: -1 })
      .limit(limit)
      .lean();
  } catch (err) {
    console.error(`DB article search error: ${err.message}`);
    return [];
  }
}

/**
 * Tag every stored article that predates state tagging.
 *
 * The state tag was added after the article index already held rows, so on the
 * first deploy nothing on the map would be tagged until the feeds cycled. This
 * walks the untagged rows once, computes the states from the copy, and writes
 * them back. Idempotent: it only ever looks at rows with no tags.
 */
export async function backfillArticleStates(limit = 1000) {
  try {
    await connectDB();
    if (!isDbConnected()) return 0;
    const docs = await Article.find({
      $or: [{ states: { $exists: false } }, { states: { $size: 0 } }],
    })
      .select("title snippet content")
      .limit(limit)
      .lean();
    if (!docs.length) return 0;

    const ops = docs.map((doc) => {
      const states = detectStates(articleText(doc));
      return {
        updateOne: {
          filter: { _id: doc._id },
          update: { $set: { states, primaryState: states[0] || null } },
        },
      };
    });
    const res = await Article.bulkWrite(ops, { ordered: false });
    console.log(`[DB] Backfilled state tags on ${res.modifiedCount} articles`);
    return res.modifiedCount;
  } catch (err) {
    console.error(`DB backfill error: ${err.message}`);
    return 0;
  }
}

export async function getLatestArticles(limit = 6) {
  try {
    await connectDB();
    if (!isDbConnected()) return [];
    return await Article.find()
      .sort({ pubDate: -1, createdAt: -1 })
      .limit(limit)
      .lean();
  } catch (err) {
    console.error(`DB latest articles error: ${err.message}`);
    return [];
  }
}

/**
 * How many stored stories are tagged to each state.
 *
 * Aggregates on `states` (the array) so a story naming two states counts under
 * both, which is the honest reading for a map pin. Sorted by volume, newest
 * first as a tiebreak after count.
 */
export async function getStateNewsCounts({ sinceDays = null } = {}) {
  try {
    await connectDB();
    if (!isDbConnected()) return [];
    const pipeline = [];
    if (sinceDays) {
      const since = new Date(Date.now() - sinceDays * 86400000);
      pipeline.push({ $match: { pubDate: { $gte: since } } });
    }
    pipeline.push(
      { $unwind: "$states" },
      { $group: { _id: "$states", count: { $sum: 1 }, latest: { $max: "$pubDate" } } },
      { $sort: { count: -1, latest: -1 } }
    );
    return await Article.aggregate(pipeline);
  } catch (err) {
    console.error(`DB state counts error: ${err.message}`);
    return [];
  }
}

/**
 * Recent stories for one state (or several), newest first.
 * @param {string|string[]} state
 */
export async function getArticlesByState(state, limit = 20) {
  try {
    await connectDB();
    if (!isDbConnected()) return [];
    const states = Array.isArray(state) ? state : [state];
    if (!states.length) return [];
    return await Article.find({ states: { $in: states } })
      .sort({ pubDate: -1, createdAt: -1 })
      .limit(Math.min(Math.max(1, limit), 100))
      .lean();
  } catch (err) {
    console.error(`DB state articles error: ${err.message}`);
    return [];
  }
}

export async function countArticles() {
  try {
    await connectDB();
    if (!isDbConnected()) return 0;
    return await Article.estimatedDocumentCount();
  } catch {
    return 0;
  }
}

export async function saveReport(data) {
  try {
    await connectDB();
    if (!isDbConnected()) return null;
    return await Report.create(data);
  } catch (err) {
    console.error(`Report save error: ${err.message}`);
    return null;
  }
}

export async function getReports(status = null) {
  try {
    await connectDB();
    if (!isDbConnected()) return [];
    const query = status ? { status } : {};
    return await Report.find(query).sort({ timestamp: -1 }).lean();
  } catch (err) {
    console.error(`Report read error: ${err.message}`);
    return [];
  }
}

export async function updateReportStatus(id, status) {
  try {
    await connectDB();
    if (!isDbConnected()) return null;
    return await Report.findByIdAndUpdate(id, { status }, { new: true }).lean();
  } catch (err) {
    console.error(`Report update error: ${err.message}`);
    return null;
  }
}

export async function findAdminByEmail(email) {
  try {
    await connectDB();
    if (!isDbConnected()) return null;
    return await AdminUser.findOne({ email: email.toLowerCase().trim() }).select("+passwordHash").lean();
  } catch (err) {
    console.error(`Admin find error: ${err.message}`);
    return null;
  }
}

export async function findAdminById(id) {
  try {
    await connectDB();
    if (!isDbConnected()) return null;
    return await AdminUser.findById(id).lean();
  } catch (err) {
    console.error(`Admin findById error: ${err.message}`);
    return null;
  }
}

export async function updateAdminLastLogin(id) {
  try {
    await connectDB();
    if (!isDbConnected()) return;
    await AdminUser.findByIdAndUpdate(id, { lastLogin: new Date() });
  } catch (err) {
    console.error(`Admin lastLogin error: ${err.message}`);
  }
}

export async function countAdmins() {
  try {
    await connectDB();
    if (!isDbConnected()) return 0;
    return await AdminUser.countDocuments();
  } catch {
    return 0;
  }
}

export async function saveProfileSuggestion(data) {
  try {
    await connectDB();
    if (!isDbConnected()) return null;
    return await ProfileSuggestion.create(data);
  } catch (err) {
    console.error(`Suggestion save error: ${err.message}`);
    return null;
  }
}

export async function getProfileSuggestions({ status = null, page = 1, limit = 20 } = {}) {
  try {
    await connectDB();
    if (!isDbConnected()) return { items: [], total: 0, page, totalPages: 1 };
    const query = status ? { status } : {};
    const skip = (Math.max(1, page) - 1) * limit;
    const [items, total] = await Promise.all([
      ProfileSuggestion.find(query)
        .populate("reviewedBy", "name email")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      ProfileSuggestion.countDocuments(query),
    ]);
    return { items, total, page: Number(page), totalPages: Math.ceil(total / limit) || 1 };
  } catch (err) {
    console.error(`Suggestions read error: ${err.message}`);
    return { items: [], total: 0, page: 1, totalPages: 1 };
  }
}

export async function updateProfileSuggestionStatus(id, { status, reviewNotes, reviewedBy }) {
  try {
    await connectDB();
    if (!isDbConnected()) return null;
    const update = { status };
    if (reviewNotes !== undefined) update.reviewNotes = reviewNotes;
    if (reviewedBy) update.reviewedBy = reviewedBy;
    return await ProfileSuggestion.findByIdAndUpdate(id, update, { new: true })
      .populate("reviewedBy", "name email")
      .lean();
  } catch (err) {
    console.error(`Suggestion update error: ${err.message}`);
    return null;
  }
}

export async function getFactChecksPaginated({ page = 1, limit = 20, search = "", verdict = "", channel = "", civic = "" } = {}) {
  try {
    await connectDB();
    if (!isDbConnected()) return { items: [], total: 0, page, totalPages: 1 };
    const query = {};
    if (verdict) query.verdict = verdict.toUpperCase();
    if (channel) query.channel = channel.toLowerCase();
    if (civic === "civic") query.civic = true;
    else if (civic === "non-civic") query.civic = false;
    if (search) {
      query.$or = [
        { claim: { $regex: search, $options: "i" } },
        { hashedFrom: { $regex: search, $options: "i" } },
      ];
    }
    const skip = (Math.max(1, page) - 1) * limit;
    const [items, total] = await Promise.all([
      FactCheck.find(query).sort({ timestamp: -1 }).skip(skip).limit(limit).lean(),
      FactCheck.countDocuments(query),
    ]);
    return { items, total, page: Number(page), totalPages: Math.ceil(total / limit) || 1 };
  } catch (err) {
    console.error(`FactChecks paginated read error: ${err.message}`);
    return { items: [], total: 0, page: 1, totalPages: 1 };
  }
}

export async function getReportsPaginated({ page = 1, limit = 20, status = "", type = "", state = "" } = {}) {
  try {
    await connectDB();
    if (!isDbConnected()) return { items: [], total: 0, page, totalPages: 1 };
    const query = {};
    if (status) query.status = status;
    if (type) query.type = type;
    if (state) query.state = state;
    const skip = (Math.max(1, page) - 1) * limit;
    const [items, total] = await Promise.all([
      Report.find(query).sort({ timestamp: -1 }).skip(skip).limit(limit).lean(),
      Report.countDocuments(query),
    ]);
    return { items, total, page: Number(page), totalPages: Math.ceil(total / limit) || 1 };
  } catch (err) {
    console.error(`Reports paginated read error: ${err.message}`);
    return { items: [], total: 0, page: 1, totalPages: 1 };
  }
}

export async function getAdminStats(scraperStats = null) {
  try {
    await connectDB();
    if (!isDbConnected()) {
      return {
        dbConnected: false,
        totalFactChecks: 0,
        totalUsers: 0,
        activeUsersToday: 0,
        queriesToday: 0,
        verdicts: { VERIFIED: 0, FALSE: 0, MISLEADING: 0, UNVERIFIED: 0 },
        channels: { whatsapp: 0, telegram: 0, meta_whatsapp: 0, web: 0, test: 0 },
        reports: { pending: 0, approved: 0, rejected: 0, total: 0 },
        suggestions: { pending: 0, approved: 0, rejected: 0, total: 0 },
        feedback: { new: 0, reviewed: 0, archived: 0, total: 0 },
        articlesCount: 0,
        scraper: scraperStats,
      };
    }

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const [
      totalFactChecks,
      distinctUsers,
      activeUsersToday,
      queriesToday,
      verdictAgg,
      channelAgg,
      reportAgg,
      suggestionAgg,
      feedbackAgg,
      articlesCount,
    ] = await Promise.all([
      FactCheck.countDocuments(),
      FactCheck.distinct("hashedFrom").then((res) => (res || []).filter(Boolean).length),
      FactCheck.distinct("hashedFrom", { timestamp: { $gte: todayStart } }).then(
        (res) => (res || []).filter(Boolean).length
      ),
      FactCheck.countDocuments({ timestamp: { $gte: todayStart } }),
      FactCheck.aggregate([
        { $group: { _id: { $toUpper: "$verdict" }, count: { $sum: 1 } } },
      ]),
      FactCheck.aggregate([
        { $group: { _id: { $toLower: "$channel" }, count: { $sum: 1 } } },
      ]),
      Report.aggregate([
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      ProfileSuggestion.aggregate([
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      Feedback.aggregate([
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      Article.estimatedDocumentCount(),
    ]);

    const verdicts = { VERIFIED: 0, FALSE: 0, MISLEADING: 0, UNVERIFIED: 0 };
    for (const v of verdictAgg) {
      if (v._id) verdicts[v._id] = v.count;
    }

    const channels = { whatsapp: 0, telegram: 0, meta_whatsapp: 0, web: 0, test: 0 };
    for (const c of channelAgg) {
      if (c._id) channels[c._id] = c.count;
    }

    const reports = { pending: 0, approved: 0, rejected: 0, total: 0 };
    for (const r of reportAgg) {
      if (r._id) {
        reports[r._id] = r.count;
        reports.total += r.count;
      }
    }

    const suggestions = { pending: 0, approved: 0, rejected: 0, total: 0 };
    for (const sg of suggestionAgg) {
      if (sg._id) { suggestions[sg._id] = sg.count; suggestions.total += sg.count; }
    }
    const feedback = { new: 0, reviewed: 0, archived: 0, total: 0 };
    for (const f of (feedbackAgg || [])) {
      if (f._id) { feedback[f._id] = f.count; feedback.total += f.count; }
    }

    return {
      dbConnected: true,
      totalFactChecks,
      totalUsers: Math.max(distinctUsers, totalFactChecks > 0 ? 1 : 0),
      activeUsersToday: Math.max(activeUsersToday, queriesToday > 0 ? 1 : 0),
      queriesToday,
      verdicts,
      channels,
      reports,
      suggestions,
      feedback,
      articlesCount,
      scraper: scraperStats,
    };
  } catch (err) {
    console.error(`getAdminStats error: ${err.message}`);
    return null;
  }
}

export { Article, Report, FactCheck, AdminUser, ProfileSuggestion, CalendarSubscriber, LookupSession };

export async function saveFeedback({ message, email, rating, page }) {
  if (!isDbConnected()) return null;
  return Feedback.create({ message, email: email || "", rating: rating || null, page: page || "" });
}

export async function getFeedbackPaginated({ page = 1, limit = 20, status = "" } = {}) {
  if (!isDbConnected()) return { data: [], total: 0, page, pages: 0 };
  const query = {};
  if (status) query.status = status;
  const skip = (page - 1) * limit;
  const [data, total] = await Promise.all([
    Feedback.find(query).sort({ timestamp: -1 }).skip(skip).limit(limit).lean(),
    Feedback.countDocuments(query),
  ]);
  return { data, total, page, pages: Math.ceil(total / limit) };
}

export async function updateFeedbackStatus(id, status) {
  if (!isDbConnected()) return null;
  if (!mongoose.Types.ObjectId.isValid(id)) return null;
  return Feedback.findByIdAndUpdate(id, { status }, { new: true }).lean();
}

export async function saveCalendarSubscriber({ email, format = "ics_email", source = "web_calendar" }) {
  await connectDB();
  if (!isDbConnected()) return null;
  const cleanEmail = String(email || "").toLowerCase().trim();
  return CalendarSubscriber.findOneAndUpdate(
    { email: cleanEmail },
    {
      $set: { format, source, lastSentAt: new Date() },
      $inc: { sentCount: 1 },
    },
    { upsert: true, new: true }
  );
}

export async function getCalendarSubscribersCount() {
  await connectDB();
  if (!isDbConnected()) return 0;
  return CalendarSubscriber.countDocuments();
}

export function hashWhatsappSender(from) {
  const digits = String(from || "").replace(/\D/g, "") || String(from || "").trim();
  if (!digits) return "";
  return crypto.createHash("sha256").update(digits).digest("hex");
}

export async function getLookupSession(from) {
  const senderHash = hashWhatsappSender(from);
  if (!senderHash) return null;

  const mem = memoryLookupSessions.get(senderHash);
  if (mem) {
    if (mem.expiresAt && new Date(mem.expiresAt).getTime() <= Date.now()) {
      memoryLookupSessions.delete(senderHash);
    } else {
      return mem;
    }
  }

  if (!isDbConnected() && !process.env.MONGODB_URI) return null;
  try {
    if (!isDbConnected()) await connectDB();
    if (!isDbConnected()) return null;
    const doc = await LookupSession.findOne({ senderHash }).lean();
    if (!doc) return null;
    if (doc.expiresAt && new Date(doc.expiresAt).getTime() <= Date.now()) {
      void LookupSession.deleteOne({ senderHash }).catch(() => {});
      return null;
    }
    memoryLookupSessions.set(senderHash, doc);
    return doc;
  } catch (err) {
    console.error(`LookupSession read error: ${err.message}`);
    return null;
  }
}

export async function upsertLookupSession(from, patch = {}) {
  const senderHash = hashWhatsappSender(from);
  if (!senderHash) return null;

  const existing = (await getLookupSession(from)) || {
    senderHash,
    step: "idle",
    goal: "find_pu",
    officeFilter: null,
    originalRequest: "",
    selections: {
      stateId: "",
      stateName: "",
      lgaId: "",
      lgaName: "",
      wardId: "",
      wardName: "",
      puCode: "",
      puName: "",
    },
    page: 0,
  };

  const nextSelections =
    patch.selections === null
      ? {
          stateId: "",
          stateName: "",
          lgaId: "",
          lgaName: "",
          wardId: "",
          wardName: "",
          puCode: "",
          puName: "",
        }
      : {
          ...(existing.selections || {}),
          ...(patch.selections || {}),
        };

  const next = {
    senderHash,
    step: patch.step !== undefined ? patch.step : existing.step,
    goal: patch.goal !== undefined ? patch.goal : existing.goal,
    officeFilter: patch.officeFilter !== undefined ? patch.officeFilter : existing.officeFilter,
    originalRequest:
      patch.originalRequest !== undefined
        ? String(patch.originalRequest || "").slice(0, 300)
        : existing.originalRequest,
    selections: nextSelections,
    page: patch.page !== undefined ? Number(patch.page) || 0 : existing.page || 0,
    expiresAt: new Date(Date.now() + LOOKUP_SESSION_TTL_MS),
  };

  memoryLookupSessions.set(senderHash, next);
  if (memoryLookupSessions.size > 5000) {
    const oldestKey = memoryLookupSessions.keys().next().value;
    if (oldestKey) memoryLookupSessions.delete(oldestKey);
  }

  if (isDbConnected() || process.env.MONGODB_URI) {
    void (async () => {
      try {
        if (!isDbConnected()) await connectDB();
        if (!isDbConnected()) return;
        await LookupSession.findOneAndUpdate(
          { senderHash },
          { $set: next },
          { upsert: true, new: true }
        );
      } catch (err) {
        console.error(`LookupSession save error: ${err.message}`);
      }
    })();
  }

  return next;
}

export async function clearLookupSession(from) {
  const senderHash = hashWhatsappSender(from);
  if (!senderHash) return;
  memoryLookupSessions.delete(senderHash);
  if (isDbConnected() || process.env.MONGODB_URI) {
    void (async () => {
      try {
        if (!isDbConnected()) return;
        await LookupSession.deleteOne({ senderHash });
      } catch (err) {
        console.error(`LookupSession delete error: ${err.message}`);
      }
    })();
  }
}
