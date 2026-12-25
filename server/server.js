import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import compression from "compression";
import { rateLimit } from "express-rate-limit";
import multer from "multer";
dotenv.config();

import { runFactCheck } from "./services/pipeline.js";
import {
  connectDB,
  saveFactCheck,
  getRecentFactChecks,
  saveReport,
  getReports,
  updateReportStatus,
  isDbConnected,
  countArticles,
  saveProfileSuggestion,
  saveFeedback,
  getStateNewsCounts,
  getArticlesByState,
  getLatestArticles,
  backfillArticleStates,
  saveCalendarSubscriber,
} from "./services/db.js";
import { startScraper, getScraperStats, syncOnce } from "./services/scraper.js";
import { validateImageBuffer, bufferToDataUrl, imageFromUrl } from "./services/image.js";
import {
  verifyTelegramSecret,
  extractMessage,
  getFileUrl,
  sendChatAction,
  sendMessage,
} from "./services/telegram.js";
import {
  handleVerification,
  verifySignature,
  extractMessage as extractMetaMessage,
  sendTextMessage as sendMetaTextMessage,
  sendWhatsappReply,
  markReadAndTyping,
  downloadMedia as downloadMetaMedia,
} from "./services/metaWhatsapp.js";
import { handleWhatsappPreRoute } from "./services/puLookupFlow.js";
import { routeMessage } from "./services/messageRouter.js";
import { NEWS_SOURCES } from "./services/newsSources.js";
import { detectStates, NIGERIAN_STATES } from "./services/geo.js";
import adminRouter from "./routes/admin.js";
import { requireAdmin } from "./middleware/adminAuth.js";
import { generateIcsCalendar } from "./services/calendarService.js";
import { ELECTION_CALENDAR_2027 } from "./data/electionCalendar2027.js";
import { sendCalendarEmail } from "./services/mailer.js";

const app = express();
app.set("trust proxy", 1);
app.use(compression());
app.use(cors({ origin: true, credentials: true }));
app.use(express.urlencoded({ extended: true }));
app.use(express.json({
  limit: "10mb",
  verify: (req, res, buffer) => { req.rawBody = buffer; },
}));

// Track users who have sent their first message
const firstMessageUsers = new Set();
const promptStates = new Map();
const seenWhatsappMessages = new Map();
const WHATSAPP_DEDUP_TTL_MS = 5 * 60 * 1000;

function isDuplicateWhatsappMessage(messageId) {
  if (!messageId) return false;
  const now = Date.now();
  const prev = seenWhatsappMessages.get(messageId);
  if (prev && now - prev < WHATSAPP_DEDUP_TTL_MS) return true;
  seenWhatsappMessages.set(messageId, now);
  if (seenWhatsappMessages.size > 2000) {
    for (const [id, ts] of seenWhatsappMessages) {
      if (now - ts >= WHATSAPP_DEDUP_TTL_MS) seenWhatsappMessages.delete(id);
      if (seenWhatsappMessages.size <= 1500) break;
    }
  }
  return false;
}

const MEDIA_MAX_MB = Number(process.env.MEDIA_MAX_MB) || 5;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MEDIA_MAX_MB * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error("Only JPEG, PNG, WebP and GIF images are supported"));
    }
  },
});

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.RATE_LIMIT_MAX) || 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: "Too many requests. Please try again later." },
});
app.use("/api/factcheck", apiLimiter);
app.use("/api/chat", apiLimiter);

app.get("/", (req, res) => {
  res.send("Kratos — CivicSense fact-checking bot is running.");
});

app.get("/api/live", (req, res) => {
  res.json({ success: true, uptime: process.uptime() });
});

app.get("/api/health", async (req, res) => {
  await connectDB();
  res.json({
    success: true,
    uptime: process.uptime(),
    db: isDbConnected(),
    articles: await countArticles(),
    scraper: getScraperStats(),
  });
});

app.post("/api/scrape", async (req, res) => {
  if (req.query.secret !== process.env.SCRAPE_SECRET) {
    return res.status(401).json({ success: false, error: "Unauthorized" });
  }
  try {
    const result = await syncOnce();
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get("/api/factchecks", async (req, res) => {
  try {
    // Public feed: CIVIC-tagged responses only. The admin console reads every
    // channel (including non-civic) through /api/admin routes instead.
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const checks = await getRecentFactChecks(limit, { civicOnly: true });
    res.json({ success: true, data: checks });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

function parseImagePayload(req) {
  if (req.file && req.file.buffer) {
    const mime = validateImageBuffer(req.file.buffer);
    return { imageDataUrl: bufferToDataUrl(req.file.buffer, mime), caption: req.body?.caption || "" };
  }
  const { imageBase64, imageUrl } = req.body || {};
  if (imageBase64) {
    const buffer = Buffer.from(imageBase64, "base64");
    const mime = validateImageBuffer(buffer);
    return { imageDataUrl: bufferToDataUrl(buffer, mime), caption: req.body?.caption || "" };
  }
  if (imageUrl) {
    return { imageDataUrl: null, caption: req.body?.caption || "", imageUrl };
  }
  return null;
}

function civicFlag(route) {
  return typeof route?.civic === "boolean" ? route.civic : undefined;
}

/**
 * Persist one interaction against a channel.
 *
 * Every interaction is stored with its CIVIC tag. The public feed asks for
 * civic rows only; the admin console can read the rest. `response` is the
 * assistant's own answer text so the website can show the query AND the reply
 * rather than only the claim.
 */
async function persistFactCheck({ claim, verdict, response, route, channel = "api", hashedFrom }) {
  try {
    await saveFactCheck({
      claim,
      verdict,
      response,
      civic: civicFlag(route),
      intent: route?.intent,
      state: detectStates(claim || "")[0] || undefined,
      channel,
      hashedFrom,
      timestamp: new Date(),
    });
  } catch (err) {
    console.error("DB save error:", err.message);
  }
}

async function handleFactCheck(req, res) {
  try {
    const claim = (req.body?.claim || req.query?.claim || "").toString().trim();
    const caption = (req.body?.caption || "").toString().trim();

    let parsed = null;
    try {
      parsed = parseImagePayload(req);
    } catch (err) {
      return res.status(400).json({ success: false, error: err.message });
    }

    let imageDataUrl = parsed?.imageDataUrl || null;
    if (parsed?.imageUrl) {
      const remote = await imageFromUrl(parsed.imageUrl);
      if (remote) imageDataUrl = remote.dataUrl;
    }

    if (!claim && !imageDataUrl) {
      return res.status(400).json({ success: false, error: "Provide a claim and/or an image" });
    }

    // Hidden 5th skill guardrail: for text-only requests, pre-classify before
    // expensive fact-check retrieval. Images imply a claim and go to fact-check.
    if (!imageDataUrl && claim) {
      const route = await routeMessage(claim, { hasImage: false });
      if (route.intent !== "fact-check") {
        // Off-mission (chat / civic-info / redirect). Stored with the CIVIC tag
        // so it never reaches the public feed, but visible to moderation.
        await persistFactCheck({
          claim,
          verdict: route.reply,
          response: route.reply,
          route,
          channel: "api",
        });
        return res.json({
          success: true,
          data: {
            claim,
            mode: route.intent,
            civic: route.civic,
            reply: route.reply,
            verdict: route.reply,
            structured: { verdict: "CONVERSATION", confidence: 0, whatWeFound: route.reply, source: "CivicSense", sources: [] },
            latencyMs: 0,
          },
        });
      }
      // use router's search query to improve retrieval
      const result = await runFactCheck({ claim, imageDataUrl, caption, searchQuery: route.searchQuery || "" });
      await persistFactCheck({
        claim: result.claim || claim,
        verdict: result.verdict,
        response: result.structured?.whatWeFound || result.verdict,
        route,
        channel: "api",
      });
      return res.json({ success: true, data: result });
    }

    const result = await runFactCheck({ claim, imageDataUrl, caption });

    await persistFactCheck({
      claim: result.claim || claim,
      verdict: result.verdict,
      response: result.structured?.whatWeFound || result.verdict,
      // An image request is always a civic fact-check.
      route: { civic: true, intent: "fact_check" },
      channel: "api",
    });

    res.json({ success: true, data: result });
  } catch (err) {
    console.error("Fact-check error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
}

app.post("/api/factcheck", upload.single("image"), handleFactCheck);

app.post("/api/chat", async (req, res) => {
  const claim = String(req.body?.claim || "").trim();
  if (!claim) {
    return res.status(400).json({ success: false, error: "No claim provided" });
  }
  try {
    const route = await routeMessage(claim, { hasImage: false });
    if (route.intent !== "fact-check") {
      await persistFactCheck({ claim, verdict: route.reply, response: route.reply, route, channel: "dashboard" });
      return res.json({ success: true, data: { claim, mode: route.intent, civic: route.civic, reply: route.reply, verdict: route.reply } });
    }
    const result = await runFactCheck({ claim, searchQuery: route.searchQuery || "" });
    await persistFactCheck({
      claim,
      verdict: result.verdict,
      response: result.structured?.whatWeFound || result.verdict,
      route,
      channel: "dashboard",
    });
    res.json({ success: true, data: { claim, verdict: result.verdict, structured: result.structured } });
  } catch (err) {
    console.error("Chat error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get("/webhook/meta", (req, res) => {
  const challenge = handleVerification(req);
  if (challenge === null) return res.status(403).send("Verification failed");
  res.type("text/plain").send(challenge);
});

app.post("/webhook/meta", (req, res) => {
  try {
    verifySignature(req);
  } catch (err) {
    console.error(`[Meta] Signature verification failed: ${err.message}`);
    return res.status(401).send("Invalid signature");
  }

  const message = extractMetaMessage(req.body);
  if (!message) return res.send("ok");
  if (isDuplicateWhatsappMessage(message.messageId)) {
    return res.send("ok");
  }

  console.log(`[Meta] Incoming from ${message.from}: "${message.text || ""}" image=${message.imageId ? "yes" : "no"}`);
  res.send("ok");

  // Immediately show read receipt + native WhatsApp typing bubble
  if (message.messageId) {
    void markReadAndTyping(message.messageId);
  }

  setImmediate(async () => {
    const startedAt = Date.now();
    try {
      // CivicSense x EiE Nigeria pre-router gate: handle menu actions and PU/ballot lookups
      // before calling routeMessage(), keeping lookups out of FactCheck storage.
      const preRouted = await handleWhatsappPreRoute(message);
      if (preRouted.handled) {
        firstMessageUsers.add(message.from);
        await sendWhatsappReply(message.from, preRouted.reply, {
          replyToMessageId: message.messageId,
        });
        console.log(`[Meta] Menu/PU reply sent to ${message.from} in ${Date.now() - startedAt}ms`);
        return;
      }

      const isFirst = !firstMessageUsers.has(message.from);
      firstMessageUsers.add(message.from);
      const state = promptStates.get(message.from) || { lastIntent: null, recent: [] };
      const recent = Array.isArray(state.recent) ? state.recent.slice(-4) : [];

      // Start media download and message routing concurrently when an image is attached
      const mediaPromise = message.imageId ? downloadMetaMedia(message.imageId) : Promise.resolve(null);
      const route = await routeMessage(message.text, {
        hasImage: Boolean(message.imageId),
        context: { lastIntent: state.lastIntent, recent },
      });

      const nextRecent = [...recent, { role: "user", text: String(message.text || "").slice(0, 240) }].slice(-6);
      if (route.intent !== "fact-check") {
        nextRecent.push({ role: "assistant", text: String(route.reply || "").slice(0, 240) });
        promptStates.set(message.from, { lastIntent: route.intent, recent: nextRecent });
        let reply = route.reply;
        if (route.intent === "chat" && isFirst && !/\b(civicsense|hello|hi|hey|welcome)\b/i.test(reply)) {
          reply = `Welcome to CivicSense. ${reply}`;
        }
        await sendMetaTextMessage(message.from, reply, { replyToMessageId: message.messageId });
        console.log(`[Meta] Chat reply sent to ${message.from} in ${Date.now() - startedAt}ms`);
        void persistFactCheck({
          claim: message.text || "",
          verdict: reply,
          response: reply,
          route,
          channel: "whatsapp",
          hashedFrom: message.from,
        });
        return;
      }

      promptStates.set(message.from, { lastIntent: "fact_checking", recent: nextRecent });

      const media = await mediaPromise;
      const imageDataUrl = media ? media.dataUrl : null;

      const result = await runFactCheck({
        claim: message.text,
        imageDataUrl,
        caption: message.caption || message.text,
        searchQuery: route.searchQuery,
      });

      // Deliver WhatsApp reply FIRST so DB persistence never adds user-facing latency
      await sendMetaTextMessage(message.from, result.verdict, { replyToMessageId: message.messageId });
      console.log(`[Meta] Fact-check reply sent to ${message.from} in ${Date.now() - startedAt}ms`);

      void persistFactCheck({
        claim: result.claim || message.text,
        verdict: result.verdict,
        response: result.structured?.whatWeFound || result.verdict,
        route,
        channel: "whatsapp",
        hashedFrom: message.from,
      });
    } catch (err) {
      console.error("Meta webhook async error:", err);
      try {
        await sendMetaTextMessage(
          message.from,
          "I couldn't verify that right now. Please send the claim again with key details.\n\n_CivicSense · civicsense.fyi_",
          { replyToMessageId: message.messageId }
        );
      } catch (sendErr) {
        console.error("Failed to send error reply:", sendErr.message);
      }
    }
  });
});

app.post("/webhook/telegram", async (req, res) => {
  if (!verifyTelegramSecret(req.get("X-Telegram-Bot-Api-Secret-Token"))) {
    return res.status(401).send("Unauthorized");
  }
  const update = req.body;
  const message = extractMessage(update);
  if (!message || !message.chatId) return res.send("ok");
  console.log(`Telegram from ${message.chatId}: "${message.text || ""}" fileId=${message.fileId || "none"}`);
  res.send("ok");
  if (!message.text && !message.fileId) return;

  try {
    const isFirst = !firstMessageUsers.has(String(message.chatId));
    firstMessageUsers.add(String(message.chatId));
    sendChatAction(message.chatId, "typing");

    let imageDataUrl = null;
    if (message.fileId) {
      const fileUrl = await getFileUrl(message.fileId);
      const remote = await imageFromUrl(fileUrl);
      if (remote) imageDataUrl = remote.dataUrl;
    }

    const state = promptStates.get(String(message.chatId)) || { lastIntent: null, recent: [] };
    const recent = Array.isArray(state.recent) ? state.recent.slice(-4) : [];
    const route = await routeMessage(message.text, { hasImage: Boolean(imageDataUrl), context: { lastIntent: state.lastIntent, recent } });
    const nextRecent = [...recent, { role: "user", text: String(message.text || "").slice(0, 240) }].slice(-6);
    if (route.intent !== "fact-check") {
      nextRecent.push({ role: "assistant", text: String(route.reply || "").slice(0, 240) });
      promptStates.set(String(message.chatId), { lastIntent: route.intent, recent: nextRecent });
      const reply = route.intent === "chat" && isFirst && !/\b(civicsense|hello|hi|hey|welcome)\b/i.test(route.reply) ? `Welcome to CivicSense. ${route.reply}` : route.reply;
      await persistFactCheck({ claim: message.text || "", verdict: reply, response: reply, route, channel: "telegram", hashedFrom: String(message.chatId) });
      return sendMessage(message.chatId, reply);
    }
    promptStates.set(String(message.chatId), { lastIntent: "fact_checking", recent: nextRecent });

    const result = await runFactCheck({ claim: message.text, imageDataUrl, caption: message.text, searchQuery: route.searchQuery });
    await persistFactCheck({
      claim: result.claim || message.text,
      verdict: result.verdict,
      response: result.structured?.whatWeFound || result.verdict,
      route,
      channel: "telegram",
      hashedFrom: String(message.chatId),
    });

    await sendMessage(message.chatId, result.verdict);
  } catch (err) {
    console.error("Telegram webhook error:", err);
    try { await sendMessage(message.chatId, "I couldn't verify that right now. Please send the claim again."); } catch (_) {}
  }
});


app.post("/api/reports", upload.single("image"), async (req, res) => {
  const { type, description, state, lga, evidence, evidenceUrl } = req.body;
  if (!type || !description || !state || !lga) {
    return res.status(400).json({ success: false, error: "Missing required fields: type, description, state, lga" });
  }

  // Optional evidence. The image arrives as a multipart upload (already capped
  // by multer) and is stored as a data URL so the admin console can render it
  // without a separate file service. The URL is a link to a video or post.
  let evidenceImage = null;
  try {
    if (req.file?.buffer) {
      const mime = validateImageBuffer(req.file.buffer);
      evidenceImage = bufferToDataUrl(req.file.buffer, mime);
    }
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }

  try {
    const report = await saveReport({
      type,
      description,
      state,
      lga,
      evidence: evidence || "",
      evidenceUrl: (evidenceUrl || "").slice(0, 500),
      evidenceImage,
      status: "pending",
    });
    if (!report) throw new Error("Failed to save report");
    res.status(201).json({ success: true, data: report });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get("/api/reports", async (req, res) => {
  try {
    const reports = await getReports(req.query.status || null);
    res.json({ success: true, data: reports });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Admin API routes (mounted under /api/admin)
app.use("/api/admin", adminRouter);

app.post("/api/feedback", async (req, res) => {
  const { message, email, rating, page } = req.body || {};
  if (!message || !String(message).trim()) {
    return res.status(400).json({ success: false, error: "Feedback message is required" });
  }
  if (email && !/^\S+@\S+\.\S+$/.test(String(email))) {
    return res.status(400).json({ success: false, error: "Email must be valid when provided" });
  }
  try {
    const data = await saveFeedback({
      message: String(message).trim().slice(0, 2000),
      email: email ? String(email).trim().slice(0, 254) : "",
      rating: rating ? Math.min(5, Math.max(1, Number(rating))) : null,
      page: page ? String(page).slice(0, 200) : "",
    });
    if (!data) return res.status(503).json({ success: false, error: "Feedback storage unavailable" });
    res.status(201).json({ success: true, data: { id: data._id } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/suggestions", async (req, res) => {
  const { politicianSlug, politicianName, field, suggestedText, sourceUrl } = req.body || {};
  if (!politicianSlug || !politicianName || !suggestedText || !sourceUrl) {
    return res.status(400).json({
      success: false,
      error: "Missing required fields: politicianSlug, politicianName, suggestedText, sourceUrl",
    });
  }
  try {
    const suggestion = await saveProfileSuggestion({
      politicianSlug,
      politicianName,
      field: field || "general",
      suggestedText,
      sourceUrl,
    });
    res.json({ success: true, data: suggestion });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.patch("/api/reports/:id/approve", requireAdmin, async (req, res) => {
  try {
    const report = await updateReportStatus(req.params.id, "approved");
    if (!report) return res.status(404).json({ success: false, error: "Report not found" });
    res.json({ success: true, data: report });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.patch("/api/reports/:id/reject", requireAdmin, async (req, res) => {
  try {
    const report = await updateReportStatus(req.params.id, "rejected");
    if (!report) return res.status(404).json({ success: false, error: "Report not found" });
    res.json({ success: true, data: report });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get("/api/incidents", async (req, res) => {
  try {
    // Approved moderator reports only. No seeded demo rows: the map this feeds
    // shows what people actually reported and a moderator stood behind.
    const approved = await getReports("approved");
    const combined = approved.map((r) => ({
      type: r.type,
      description: r.description,
      state: r.state,
      lga: r.lga,
      evidence: r.evidence || null,
      evidenceUrl: r.evidenceUrl || null,
      timestamp: r.timestamp,
    }));
    combined.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    res.json({ success: true, data: combined });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get("/api/sources", (req, res) => {
  res.json({ success: true, data: NEWS_SOURCES });
});

/* ---------------------------------------------------------------------------
 * Incident map
 *
 * The state tags on scraped articles are the map's data source. One shape is
 * returned to the website: for each state that has recent news, a count and the
 * newest stories. The website resolves state centroids from its own bundled
 * coordinates, so the API stays free of map geometry.
 * ------------------------------------------------------------------------ */

/** Trim a stored article down to what the map/list needs. */
function publicArticle(article) {
  return {
    id: String(article._id || article.link || ""),
    title: article.title || "",
    link: article.link || "",
    source: article.source || "",
    sourceBase: article.sourceBase || "",
    snippet: article.snippet || "",
    imageUrl: article.imageUrl || null,
    states: Array.isArray(article.states) ? article.states : [],
    primaryState: article.primaryState || null,
    pubDate: article.pubDate || article.createdAt || null,
  };
}

/** Trim an approved report down to what the map panel needs. */
function publicReport(report) {
  return {
    id: String(report._id || ""),
    type: report.type,
    description: report.description,
    state: report.state,
    lga: report.lga,
    evidence: report.evidence || "",
    evidenceUrl: report.evidenceUrl || null,
    evidenceImage: report.evidenceImage || null,
    timestamp: report.timestamp,
  };
}

app.get("/api/incidents/map", async (req, res) => {
  try {
    const days = Math.min(Math.max(Number(req.query.days) || 0, 0), 365);
    const perState = Math.min(Math.max(Number(req.query.perState) || 5, 1), 20);
    const maxStates = Math.min(Math.max(Number(req.query.states) || 20, 1), NIGERIAN_STATES.length + 1);

    const [counts, approved] = await Promise.all([
      getStateNewsCounts({ sinceDays: days || null }),
      getReports("approved"),
    ]);

    const countByState = new Map(counts.map((row) => [row._id, row]));
    const reportsByState = new Map();
    for (const report of approved) {
      const key = report.state === "FCT (Abuja)" ? "FCT" : report.state;
      if (!reportsByState.has(key)) reportsByState.set(key, []);
      reportsByState.get(key).push(report);
    }

    // Fetch articles for the states that actually have news, capped. States
    // without news still come back, so the map is complete and every state is
    // clickable.
    const newsStates = counts
      .filter((row) => row._id && NIGERIAN_STATES.includes(row._id))
      .slice(0, maxStates);

    const articlesByState = new Map(
      await Promise.all(
        newsStates.map(async (row) => [row._id, (await getArticlesByState(row._id, perState)).map(publicArticle)])
      )
    );

    const states = NIGERIAN_STATES.map((name) => {
      const countRow = countByState.get(name);
      const reports = (reportsByState.get(name) || []).map(publicReport);
      return {
        state: name,
        count: countRow?.count || 0,
        reportCount: reports.length,
        latest: countRow?.latest || reports[0]?.timestamp || null,
        articles: articlesByState.get(name) || [],
        reports,
      };
    });

    // States with anything to show float to the top; the rest keep a stable
    // alphabetical order so the list does not reshuffle between loads.
    states.sort((a, b) => {
      const aTotal = a.count + a.reportCount;
      const bTotal = b.count + b.reportCount;
      if (bTotal !== aTotal) return bTotal - aTotal;
      return a.state.localeCompare(b.state);
    });

    res.json({
      success: true,
      data: {
        states,
        totalStates: states.length,
        updatedAt: new Date().toISOString(),
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get("/api/news", async (req, res) => {
  try {
    const state = String(req.query.state || "").trim();
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
    if (!state) return res.status(400).json({ success: false, error: "Provide ?state=" });
    const articles = await getArticlesByState(state, limit);
    res.json({ success: true, data: articles.map(publicArticle), state });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get("/api/news/latest", async (req, res) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 12, 1), 50);
    const articles = await getLatestArticles(limit);
    res.json({ success: true, data: articles.map(publicArticle) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 2027 Nigeria Election Calendar routes
app.get("/api/calendar/2027.ics", (req, res) => {
  const ics = generateIcsCalendar(ELECTION_CALENDAR_2027);
  const disposition = req.query.download === "1" ? "attachment" : "inline";
  res.setHeader("Content-Type", "text/calendar; charset=utf-8");
  res.setHeader("Content-Disposition", `${disposition}; filename="nigeria-2027-elections.ics"`);
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.send(ics);
});

app.get("/api/calendar/events", (req, res) => {
  res.json({ success: true, data: ELECTION_CALENDAR_2027 });
});

app.post("/api/calendar/subscribe", async (req, res) => {
  const { email, format, source } = req.body || {};
  if (!email || !/^\S+@\S+\.\S+$/.test(String(email).trim())) {
    return res.status(400).json({ success: false, error: "Please provide a valid email address." });
  }
  try {
    const cleanEmail = String(email).trim().toLowerCase();
    await saveCalendarSubscriber({ email: cleanEmail, format, source });
    const mailResult = await sendCalendarEmail(cleanEmail);
    res.json({
      success: true,
      message: "2027 Election Calendar sent! Check your inbox or tap the attached .ics to add all dates to your calendar.",
      data: mailResult,
    });
  } catch (err) {
    console.error(`[Calendar Subscribe] Error: ${err.message}`);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError || err.message?.includes("image")) {
    return res.status(400).json({ success: false, error: err.message });
  }
  console.error(`Unhandled error: ${err.message}`);
  res.status(500).json({ success: false, error: err.message || "Internal server error" });
});

const PORT = process.env.PORT || 3000;
const server = app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  startScraper();
  // One-time, capped backfill so the incident map has tagged history on the
  // first deploy instead of waiting for the feeds to cycle. Idempotent and
  // fire-and-forget: a failure here must not take the server down.
  connectDB()
    .then(() => backfillArticleStates(500))
    .catch((err) => console.error(`State backfill skipped: ${err.message}`));
});

async function shutdown(signal) {
  console.log(`${signal} received — shutting down gracefully`);
  server.close(async () => {
    const { default: mongoose } = await import("mongoose");
    await mongoose.disconnect();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
