import {
  getLookupSession,
  upsertLookupSession,
  clearLookupSession,
} from "./db.js";
import {
  eieClient as defaultEieClient,
  EieApiError,
  extractPuCodeFromText,
  classifyOfficeKey,
} from "./eieClient.js";

const INTERACTIVE_MAX_ITEMS = 9; // <= 9 items fit on 1 interactive list page (+ Back = <=10 rows)
const MAX_WHATSAPP_CHUNK_CHARS = 3800;

export const WELCOME_BODY =
  "Hi, we’re CivicSense. Send us a claim or screenshot to fact-check Nigerian civic news. " +
  "Browse fact-checks and political profiles at https://civicsense.fyi. " +
  "We can also help you find a polling unit and see who’s on its ballot with EiE Nigeria: https://gotomypu.ng/v1";

export const CODE_PROMPT_BODY =
  "What’s your polling unit code? It looks like 28-06-01-019. If you don’t know it, tap Browse by location.";

export const WELCOME_BUTTONS = [
  { id: "menu:claim", title: "Check a claim" },
  { id: "menu:pu", title: "Find my polling unit" },
  { id: "menu:ballot", title: "Who’s on my ballot?" },
];

function buildWelcomeReply() {
  return {
    kind: "buttons",
    body: WELCOME_BODY,
    buttons: WELCOME_BUTTONS,
  };
}

function buildCodePromptReply(extraPrefix = "") {
  const body = extraPrefix ? `${extraPrefix}\n\n${CODE_PROMPT_BODY}` : CODE_PROMPT_BODY;
  return {
    kind: "buttons",
    body,
    buttons: [
      { id: "pu:browse", title: "Browse by location" },
      { id: "menu:claim", title: "Check a claim" },
      { id: "menu:home", title: "Menu" },
    ],
  };
}

function buildInvalidFormatReply() {
  return {
    kind: "buttons",
    body:
      "That doesn’t look like a valid polling unit code. It looks like 28-06-01-019. " +
      "Send your full code, or tap Browse by location.",
    buttons: [
      { id: "pu:browse", title: "Browse by location" },
      { id: "menu:claim", title: "Check a claim" },
      { id: "menu:home", title: "Menu" },
    ],
  };
}

function buildUnknownCodeReply(code) {
  return {
    kind: "buttons",
    body: `We couldn’t find polling unit *${code}*. Check the code and try again, or tap Browse by location.`,
    buttons: [
      { id: "pu:try_again", title: "Try again" },
      { id: "pu:browse", title: "Browse by location" },
      { id: "menu:home", title: "Menu" },
    ],
  };
}

function buildOutageReply(webBaseUrl = "https://gotomypu.ng/v1") {
  return {
    kind: "buttons",
    body:
      `Polling unit and ballot lookup is temporarily unavailable right now. ` +
      `You can check directly on EiE Nigeria’s GoToMyPU: ${webBaseUrl}`,
    buttons: [
      { id: "menu:claim", title: "Check a claim" },
      { id: "menu:home", title: "Menu" },
    ],
  };
}

function normalizeTriggerText(text) {
  return String(text || "")
    .replace(/[’‘`]/g, "'")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isWelcomeOrMenuTrigger(text, actionId = "") {
  if (actionId === "menu:home") return true;
  const clean = normalizeTriggerText(text)
    .toLowerCase()
    .replace(/[!?. ,;:]+$/g, "")
    .replace(/^\/+/, "")
    .trim();
  return /^(hi|hello|hey|hi there|hello there|hey there|(hi|hello|hey) civic ?sense|good (morning|afternoon|evening|day)( civic ?sense)?|menu|main menu|help|options|start)$/.test(
    clean
  );
}

export function isCheckClaimExit(text, actionId = "") {
  if (actionId === "menu:claim") return true;
  const clean = normalizeTriggerText(text)
    .toLowerCase()
    .replace(/[!?. ,;:]+$/g, "")
    .trim();
  return /^(?:\/(claim|check)|check a claim|fact[- ]?check a claim)$/.test(clean);
}

/**
 * Detect specific office mentioned in user text (e.g. "Who is running for Senate in my PU?").
 */
export function detectOfficeInText(text) {
  const s = normalizeTriggerText(text).toLowerCase();
  if (!s) return null;
  if (/\bvice[\s-]*presiden/.test(s)) return "vice_president";
  if (/\bdeputy[\s-]*governor/.test(s)) return "deputy_governor";
  if (/\b(senate|senator|senatorial)\b/.test(s)) return "senate";
  if (/\b(house of rep|reps\b|federal rep|representatives?)/.test(s)) return "house_of_reps";
  if (/\b(governor|governorship|gubernatorial)\b/.test(s)) return "governor";
  if (/\b(state assembly|house of assembly|state house)\b/.test(s)) return "state_assembly";
  if (/\b(president|presidential|presidency)\b/.test(s)) return "president";
  return null;
}

/**
 * Safeguard: rumors, claims, news links, or allegations that happen to mention
 * "polling unit", "ballot", or "INEC" MUST go to the fact-checker, NOT the locator!
 * Example: "Is it true INEC closed my polling unit?" -> true (fact-check).
 */
export function isFactCheckClaimOrRumor(text) {
  const s = normalizeTriggerText(text).toLowerCase();
  if (!s) return false;
  if (/https?:\/\//i.test(s)) return true;
  if (
    /\b(is it true|true or false|fact[- ]?check|verify|rumou?r|fake|hoax|alleged|allegation|claim(ed|s)?|did inec|has inec|closed|shut down|cancel(led|ed)?|postpon(ed|e)|rigg(ed|ing)|hijack(ed)?|burn(ed|t)|attack(ed)?|relocat(ed|e)|abolish(ed)?|disqualif(ied|y)|withdr(ew|awn)|stepped down|stole|stolen|bvas fail)\b/.test(
      s
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Classify free-text messages for polling-unit or ballot lookup intent.
 * Returns `{ goal: "find_pu" | "ballot", officeFilter }` or `null`.
 */
export function detectLookupIntent(text, actionId = "") {
  if (actionId === "menu:pu") {
    return { goal: "find_pu", officeFilter: null };
  }
  if (actionId === "menu:ballot") {
    return { goal: "ballot", officeFilter: null };
  }

  const clean = normalizeTriggerText(text);
  const lower = clean.toLowerCase().replace(/[!?.]+$/g, "").trim();
  if (!lower) return null;

  // Exact Ice Breaker prompt strings & native WhatsApp `/` commands
  if (lower === "find my polling unit" || lower === "/pu") {
    return { goal: "find_pu", officeFilter: null };
  }
  if (lower === "who's on my ballot" || lower === "whos on my ballot" || lower === "/ballot") {
    return { goal: "ballot", officeFilter: null };
  }

  // Never intercept rumors or claims
  if (isFactCheckClaimOrRumor(clean)) {
    return null;
  }

  const officeFilter = detectOfficeInText(clean);

  // Ballot / candidate lookup phrasing
  const mentionsBallotOrCandidates =
    /\b(my ballot|on the ballot|on its ballot|who('?s| is| are) on .*ballot|who('?s| is| are) (running|contesting)|candidates? (for|in|at|on) (my|this|the|our)|see candidates|show candidates|ballot lookup)\b/.test(
      lower
    ) ||
    (Boolean(officeFilter) &&
      /\b(my polling unit|my pu\b|my ward|my constituency|my ballot|who('?s| is| are) (running|contesting)|candidates?)\b/.test(
        lower
      ));

  if (mentionsBallotOrCandidates) {
    return { goal: "ballot", officeFilter };
  }

  // Polling unit locator phrasing
  const mentionsFindPu =
    /\b(find (my|a) polling unit|where('?s| is) my polling unit|locate (my|a) polling unit|find my pu\b|where('?s| is) my pu\b|locate my pu\b|check (my )?polling unit|polling unit (code|lookup|finder|location)|look ?up (my |a )?polling unit)\b/.test(
      lower
    );

  if (mentionsFindPu) {
    return { goal: "find_pu", officeFilter: null };
  }

  return null;
}

/**
 * Check whether free text sent during `awaiting_code` looks like an attempted
 * (but malformed) PU code vs. an unrelated civic claim that should leave lookup.
 */
function looksLikeMalformedCodeAttempt(text) {
  const clean = normalizeTriggerText(text);
  if (!clean) return false;
  if (isFactCheckClaimOrRumor(clean)) return false;
  // Short code-like token, digits/hyphens/slashes, or <= 3 words containing digits
  if (/^[a-z0-9\s\-/.:#]{2,25}$/i.test(clean) && /\d/.test(clean)) return true;
  if (clean.split(/\s+/).length <= 3 && !/\b(tinubu|obi|atiku|naira|subsidy|fuel|police|efcc|senate|budget)\b/i.test(clean)) {
    return true;
  }
  return false;
}

function formatUnitDetailsBlock(unit, fallbackSelections = {}) {
  const ward = unit.ward || fallbackSelections.wardName || "N/A";
  const lga = unit.lga || fallbackSelections.lgaName || "N/A";
  const state = unit.state || fallbackSelections.stateName || "N/A";

  return [
    `*POLLING UNIT*`,
    `*Name:* ${unit.name}`,
    `*Code:* ${unit.code}`,
    `*Ward:* ${ward}`,
    `*LGA:* ${lga}`,
    `*State:* ${state}`,
    ``,
    `*GoToMyPU:* ${unit.url}`,
  ].join("\n");
}

function formatOfficeCandidatesReply(unit, office, ballot, fallbackSelections = {}) {
  const ward = unit.ward || fallbackSelections.wardName || "";
  const lga = unit.lga || fallbackSelections.lgaName || "";
  const state = unit.state || fallbackSelections.stateName || "";
  const locationLine = [ward, lga, state].filter(Boolean).join(", ");

  const lines = [
    `*${office.label.toUpperCase()} — CANDIDATES*`,
    `*Polling Unit:* ${unit.name} (${unit.code})`,
    ...(locationLine ? [`*Location:* ${locationLine}`] : []),
    ``,
  ];

  // Full list goes in a plain text message (4096-char limit) because Meta clips
  // interactive button bodies at 1024 chars — 18 presidential candidates would be cut off.
  const maxToShow = 25;
  const shown = office.candidates.slice(0, maxToShow);
  for (const cand of shown) {
    const link = cand.profileUrl || unit.url;
    lines.push(`• *${cand.name}* (${cand.party})\n  ${link}`);
  }
  if (office.candidates.length > maxToShow) {
    lines.push(
      `\n_Showing ${maxToShow} of ${office.candidates.length} candidates. View full ballot: ${unit.url}_`
    );
  }
  let fullList = lines.join("\n");
  if (fullList.length > 4000) {
    fullList = `${fullList.slice(0, 3900).trimEnd()}\n\n_List shortened. View full ballot: ${unit.url}_`;
  }

  const hasOtherOffices = (ballot?.offices?.length || 0) > 1;
  const buttons = [
    hasOtherOffices
      ? { id: "pu:see_candidates", title: "Other offices" }
      : { id: "pu:show_unit", title: "Polling unit info" },
    { id: "pu:change", title: "Change unit" },
    { id: "menu:claim", title: "Check a claim" },
  ];

  const count = office.candidates.length;
  return {
    kind: "buttons",
    preText: fullList,
    body: `${count} ${office.label} candidate${count === 1 ? "" : "s"} for ${unit.name} (${unit.code}). What next?`,
    buttons,
  };
}

function buildBallotOfficesReply(unit, ballot, fallbackSelections = {}, noticePrefix = "") {
  const offices = ballot?.offices || [];
  if (!ballot?.published || offices.length === 0) {
    const unitBlock = formatUnitDetailsBlock(unit, fallbackSelections);
    return {
      kind: "buttons",
      body: `${unitBlock}\n\nCandidate details aren’t available for this polling unit yet.`,
      buttons: [
        { id: "pu:change", title: "Change unit" },
        { id: "menu:claim", title: "Check a claim" },
        { id: "menu:home", title: "Menu" },
      ],
    };
  }

  if (offices.length === 1) {
    return formatOfficeCandidatesReply(unit, offices[0], ballot, fallbackSelections);
  }

  const ward = unit.ward || fallbackSelections.wardName || "";
  const lga = unit.lga || fallbackSelections.lgaName || "";
  const state = unit.state || fallbackSelections.stateName || "";
  const locationLine = [ward, lga, state].filter(Boolean).join(", ");

  const headerLines = [
    ...(noticePrefix ? [noticePrefix, ""] : []),
    `*BALLOT OFFICES*`,
    `*Polling Unit:* ${unit.name} (${unit.code})`,
    ...(locationLine ? [`*Location:* ${locationLine}`] : []),
    ``,
    `Choose an office to view its candidates:`,
  ];

  if (offices.length <= 2) {
    return {
      kind: "buttons",
      body: headerLines.join("\n"),
      buttons: [
        ...offices.map((o) => ({
          id: `pu:office:${o.key}`,
          title: o.label.slice(0, 20),
        })),
        { id: "pu:change", title: "Change unit" },
      ],
    };
  }

  const rows = offices.slice(0, 8).map((o) => ({
    id: `pu:office:${o.key}`,
    title: o.label,
    description: `${o.candidates.length} candidate${o.candidates.length === 1 ? "" : "s"}`,
  }));
  rows.push({
    id: "pu:show_unit",
    title: "Polling unit details",
    description: `${unit.name} (${unit.code})`,
  });
  rows.push({
    id: "pu:change",
    title: "Change polling unit",
    description: "Look up a different polling unit",
  });

  return {
    kind: "list",
    body: headerLines.join("\n"),
    buttonText: "Choose office",
    sectionTitle: "Offices on ballot",
    rows,
  };
}

function buildLocationPicker({
  items,
  promptLine,
  buttonText,
  sectionTitle,
  idPrefix,
  backDescription,
  exampleHint,
  isPollingUnit = false,
}) {
  // Small lists (<= 9 items) fit on ONE tap-friendly interactive list page (no "More" needed)
  if (items.length <= INTERACTIVE_MAX_ITEMS) {
    const rows = items.map((item) => {
      if (isPollingUnit) {
        return {
          id: `${idPrefix}:${item.code}`,
          title: item.name,
          description: `Code: ${item.code} · ${item.name}`,
        };
      }
      return {
        id: `${idPrefix}:${item.id}`,
        title: item.name,
      };
    });

    rows.push({
      id: "pu:back",
      title: "Back",
      description: backDescription,
    });

    return {
      kind: "list",
      body: promptLine,
      buttonText,
      sectionTitle,
      rows,
    };
  }

  // Larger lists (> 9 items): collapse into ONE full scrollable numbered message
  // so users never click through multiple "More" pages.
  const header =
    `${promptLine}\n` +
    `Reply with the *number* or *name*` +
    (isPollingUnit ? ` / *code*` : ``) +
    (exampleHint ? ` (e.g. *${exampleHint}*):` : `:`);

  const lines = items.map((item, idx) => {
    const num = item._index ?? idx + 1;
    return isPollingUnit ? `${num}. ${item.name} (${item.code})` : `${num}. ${item.name}`;
  });
  const footer = `_Reply *Back* (${backDescription.toLowerCase()}) or *Menu* to reset._`;

  const fullText = `${header}\n\n${lines.join("\n")}\n\n${footer}`;
  if (fullText.length <= MAX_WHATSAPP_CHUNK_CHARS) {
    return {
      kind: "text",
      body: fullText,
    };
  }

  // Only if an extra-large ward exceeds ~3,800 chars, emit clean sequential text chunks
  // all at once so the user simply scrolls without any "More" clicks.
  const chunks = [];
  let current = `${header}\n`;
  for (const line of lines) {
    if (current.length + line.length + 2 > MAX_WHATSAPP_CHUNK_CHARS) {
      chunks.push(current.trimEnd());
      current = "";
    }
    current += `\n${line}`;
  }
  current += `\n\n${footer}`;
  chunks.push(current.trim());

  return {
    kind: "text",
    chunks,
    body: chunks[0],
  };
}

function matchLocationInput(items, rawInput, { isPollingUnit = false } = {}) {
  const clean = normalizeTriggerText(rawInput);
  if (!clean) return { type: "none", matches: [] };

  // 1. Direct 1-based number selection
  if (/^\d+$/.test(clean)) {
    const num = Number(clean);
    if (num >= 1 && num <= items.length) {
      return { type: "single", item: items[num - 1] };
    }
    return { type: "none", matches: [] };
  }

  const lower = clean.toLowerCase();
  const normalizedQuery = lower.replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();

  // 2. Exact name or code match
  const exact = items.find((item) => {
    const nameLower = String(item.name || "").toLowerCase();
    const normName = nameLower.replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
    if (nameLower === lower || normName === normalizedQuery) return true;
    if (isPollingUnit && String(item.code || "").toLowerCase() === lower) return true;
    return false;
  });
  if (exact) return { type: "single", item: exact };

  // 3. Partial / substring search (preserving 1-based original index)
  const matches = [];
  items.forEach((item, idx) => {
    const haystack = `${item.name || ""} ${isPollingUnit ? item.code || "" : ""}`.toLowerCase();
    const normHaystack = haystack.replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
    if (haystack.includes(lower) || (normalizedQuery && normHaystack.includes(normalizedQuery))) {
      matches.push({ ...item, _index: idx + 1 });
    }
  });

  if (matches.length === 1) {
    return { type: "single", item: matches[0] };
  }
  if (matches.length > 1) {
    return { type: "multiple", matches };
  }
  return { type: "none", matches: [] };
}

async function renderLocationStep(from, session, step, client) {
  const sel = session?.selections || {};

  if (step === "select_state") {
    const states = await client.getStates();
    const reply = buildLocationPicker({
      items: states,
      promptLine: "Select your *State*:",
      buttonText: "Choose state",
      sectionTitle: "States",
      idPrefix: "pu:state",
      backDescription: "Enter polling unit code instead",
      exampleHint: "25 or Lagos",
    });
    await upsertLookupSession(from, { step: "select_state", page: 0 });
    return reply;
  }

  if (step === "select_lga") {
    const lgas = await client.getLgas(sel.stateId);
    if (!lgas.length) {
      return buildOutageReply(client.webBaseUrl);
    }
    const reply = buildLocationPicker({
      items: lgas,
      promptLine: `Select your *LGA* in *${sel.stateName || "selected state"}*:`,
      buttonText: "Choose LGA",
      sectionTitle: "LGAs",
      idPrefix: "pu:lga",
      backDescription: "Back to states",
      exampleHint: `1 or ${lgas[0].name}`,
    });
    await upsertLookupSession(from, { step: "select_lga", page: 0 });
    return reply;
  }

  if (step === "select_ward") {
    const wards = await client.getWards(sel.lgaId);
    if (!wards.length) {
      return buildOutageReply(client.webBaseUrl);
    }
    const reply = buildLocationPicker({
      items: wards,
      promptLine: `Select your *Ward* in *${sel.lgaName || "selected LGA"}* (${sel.stateName || ""}):`,
      buttonText: "Choose ward",
      sectionTitle: "Wards",
      idPrefix: "pu:ward",
      backDescription: "Back to LGAs",
      exampleHint: `1 or ${wards[0].name}`,
    });
    await upsertLookupSession(from, { step: "select_ward", page: 0 });
    return reply;
  }

  if (step === "select_pu") {
    const units = await client.getPollingUnits(sel.wardId);
    if (!units.length) {
      return buildOutageReply(client.webBaseUrl);
    }
    const reply = buildLocationPicker({
      items: units,
      promptLine: `Select your *Polling Unit* in *${sel.wardName || "selected ward"}* (${sel.lgaName || ""}, ${sel.stateName || ""}):`,
      buttonText: "Choose unit",
      sectionTitle: "Polling units",
      idPrefix: "pu:unit",
      backDescription: "Back to wards",
      exampleHint: `1 or ${units[0].code}`,
      isPollingUnit: true,
    });
    await upsertLookupSession(from, { step: "select_pu", page: 0 });
    return reply;
  }

  return buildCodePromptReply();
}

async function resolvePuAndBuildReply({
  from,
  puCode,
  goal,
  officeFilter,
  selections = {},
  originalRequest = "",
  client,
}) {
  const { unit, ballot } = await client.getUnitAndBallot(puCode);

  const mergedSelections = {
    ...selections,
    puCode: unit.code,
    puName: unit.name,
    wardName: unit.ward || selections.wardName || "",
    lgaName: unit.lga || selections.lgaName || "",
    stateName: unit.state || selections.stateName || "",
  };

  await upsertLookupSession(from, {
    step: "resolved",
    goal,
    officeFilter: officeFilter || null,
    originalRequest,
    selections: mergedSelections,
    page: 0,
  });

  if (goal === "find_pu") {
    return {
      kind: "buttons",
      body: formatUnitDetailsBlock(unit, mergedSelections),
      buttons: [
        { id: "pu:see_candidates", title: "See candidates" },
        { id: "pu:change", title: "Change unit" },
        { id: "menu:claim", title: "Check a claim" },
      ],
    };
  }

  // goal === "ballot"
  if (!ballot.published || ballot.offices.length === 0) {
    return buildBallotOfficesReply(unit, ballot, mergedSelections);
  }

  if (officeFilter) {
    const matched = ballot.offices.find(
      (o) => o.key === officeFilter || classifyOfficeKey(o.label) === officeFilter
    );
    if (matched) {
      return formatOfficeCandidatesReply(unit, matched, ballot, mergedSelections);
    }
    return buildBallotOfficesReply(
      unit,
      ballot,
      mergedSelections,
      `No *${officeFilter.replace(/_/g, " ")}* race was listed for this polling unit. Here are the offices on its ballot:`
    );
  }

  return buildBallotOfficesReply(unit, ballot, mergedSelections);
}

/**
 * Pre-router WhatsApp handler for CivicSense x EiE Nigeria (GoToMyPU).
 *
 * Must run BEFORE `routeMessage()` in `/webhook/meta`.
 * Returns `{ handled: true, reply }` when handled by menu/lookup,
 * or `{ handled: false }` when the message should continue to fact-checking.
 */
export async function handleWhatsappPreRoute(message, options = {}) {
  const client = options.eieClient || defaultEieClient;
  const from = message?.from;
  const text = String(message?.text || "").trim();
  const actionId = String(message?.actionId || "").trim();
  const hasImage = Boolean(message?.imageId);

  if (!from) return { handled: false };

  // 1. Images/screenshots always go directly to fact-checking (leaving any active lookup prompt).
  if (hasImage) {
    const existing = await getLookupSession(from);
    if (existing && existing.step !== "idle" && existing.step !== "resolved") {
      await clearLookupSession(from);
    }
    return { handled: false };
  }

  // 2. Check a claim exit works at ANY point in the conversation.
  if (isCheckClaimExit(text, actionId)) {
    await clearLookupSession(from);
    return {
      handled: true,
      reply: {
        kind: "text",
        body: "Send us a claim, link, or screenshot to fact-check Nigerian civic news.",
      },
    };
  }

  // 3. Hi / Hi CivicSense / Menu resets the flow at ANY point and sends welcome + 3 buttons.
  if (isWelcomeOrMenuTrigger(text, actionId)) {
    await clearLookupSession(from);
    return { handled: true, reply: buildWelcomeReply() };
  }

  const session = await getLookupSession(from);

  try {
    // 4. Interactive button & list actions (`pu:*`)
    if (actionId.startsWith("pu:")) {
      if (actionId === "pu:browse") {
        const nextSession = await upsertLookupSession(from, {
          step: "select_state",
          goal: session?.goal || "find_pu",
          page: 0,
        });
        return {
          handled: true,
          reply: await renderLocationStep(from, nextSession, "select_state", client),
        };
      }

      if (actionId === "pu:try_again") {
        await upsertLookupSession(from, {
          step: "awaiting_code",
          goal: session?.goal || "find_pu",
          officeFilter: session?.officeFilter || null,
          page: 0,
        });
        return { handled: true, reply: buildCodePromptReply() };
      }

      if (actionId === "pu:change") {
        await upsertLookupSession(from, {
          step: "awaiting_code",
          goal: session?.goal || "find_pu",
          officeFilter: null,
          selections: null,
          page: 0,
        });
        return { handled: true, reply: buildCodePromptReply() };
      }

      if (actionId === "pu:back") {
        if (!session) return { handled: true, reply: buildWelcomeReply() };
        if (session.step === "select_pu") {
          return {
            handled: true,
            reply: await renderLocationStep(from, session, "select_ward", client),
          };
        }
        if (session.step === "select_ward") {
          return {
            handled: true,
            reply: await renderLocationStep(from, session, "select_lga", client),
          };
        }
        if (session.step === "select_lga") {
          return {
            handled: true,
            reply: await renderLocationStep(from, session, "select_state", client),
          };
        }
        await upsertLookupSession(from, { step: "awaiting_code", page: 0 });
        return { handled: true, reply: buildCodePromptReply() };
      }

      if (actionId.startsWith("pu:state:")) {
        const stateId = actionId.slice("pu:state:".length);
        const states = await client.getStates();
        const picked = states.find((s) => s.id === stateId);
        const nextSession = await upsertLookupSession(from, {
          step: "select_lga",
          page: 0,
          selections: {
            stateId,
            stateName: picked?.name || "",
            lgaId: "",
            lgaName: "",
            wardId: "",
            wardName: "",
            puCode: "",
            puName: "",
          },
        });
        return {
          handled: true,
          reply: await renderLocationStep(from, nextSession, "select_lga", client),
        };
      }

      if (actionId.startsWith("pu:lga:")) {
        const lgaId = actionId.slice("pu:lga:".length);
        const sel = session?.selections || {};
        const lgas = sel.stateId ? await client.getLgas(sel.stateId) : [];
        const picked = lgas.find((l) => l.id === lgaId);
        const nextSession = await upsertLookupSession(from, {
          step: "select_ward",
          page: 0,
          selections: {
            lgaId,
            lgaName: picked?.name || "",
            wardId: "",
            wardName: "",
            puCode: "",
            puName: "",
          },
        });
        return {
          handled: true,
          reply: await renderLocationStep(from, nextSession, "select_ward", client),
        };
      }

      if (actionId.startsWith("pu:ward:")) {
        const wardId = actionId.slice("pu:ward:".length);
        const sel = session?.selections || {};
        const wards = sel.lgaId ? await client.getWards(sel.lgaId) : [];
        const picked = wards.find((w) => w.id === wardId);
        const nextSession = await upsertLookupSession(from, {
          step: "select_pu",
          page: 0,
          selections: {
            wardId,
            wardName: picked?.name || "",
            puCode: "",
            puName: "",
          },
        });
        return {
          handled: true,
          reply: await renderLocationStep(from, nextSession, "select_pu", client),
        };
      }

      if (actionId.startsWith("pu:unit:")) {
        const puCode = actionId.slice("pu:unit:".length);
        return {
          handled: true,
          reply: await resolvePuAndBuildReply({
            from,
            puCode,
            goal: session?.goal || "find_pu",
            officeFilter: session?.officeFilter || null,
            selections: session?.selections || {},
            originalRequest: session?.originalRequest || "",
            client,
          }),
        };
      }

      if (actionId === "pu:see_candidates") {
        const savedCode = session?.selections?.puCode;
        if (!savedCode) {
          await upsertLookupSession(from, {
            step: "awaiting_code",
            goal: "ballot",
            officeFilter: null,
            page: 0,
          });
          return { handled: true, reply: buildCodePromptReply() };
        }
        return {
          handled: true,
          reply: await resolvePuAndBuildReply({
            from,
            puCode: savedCode,
            goal: "ballot",
            officeFilter: null,
            selections: session.selections,
            originalRequest: session.originalRequest,
            client,
          }),
        };
      }

      if (actionId === "pu:show_unit") {
        const savedCode = session?.selections?.puCode;
        if (!savedCode) {
          await upsertLookupSession(from, { step: "awaiting_code", goal: "find_pu", page: 0 });
          return { handled: true, reply: buildCodePromptReply() };
        }
        return {
          handled: true,
          reply: await resolvePuAndBuildReply({
            from,
            puCode: savedCode,
            goal: "find_pu",
            officeFilter: null,
            selections: session.selections,
            originalRequest: session.originalRequest,
            client,
          }),
        };
      }

      if (actionId.startsWith("pu:office:")) {
        const officeKey = actionId.slice("pu:office:".length);
        const savedCode = session?.selections?.puCode;
        if (!savedCode) {
          await upsertLookupSession(from, {
            step: "awaiting_code",
            goal: "ballot",
            officeFilter: officeKey,
            page: 0,
          });
          return { handled: true, reply: buildCodePromptReply() };
        }
        return {
          handled: true,
          reply: await resolvePuAndBuildReply({
            from,
            puCode: savedCode,
            goal: "ballot",
            officeFilter: officeKey,
            selections: session.selections,
            originalRequest: session.originalRequest,
            client,
          }),
        };
      }
    }

    // 5. Direct PU code anywhere in text (e.g. "28-06-01-019" or "Who is running for Senate in 24-01-04-001?")
    const inlineCode = extractPuCodeFromText(text);
    if (inlineCode && !isFactCheckClaimOrRumor(text)) {
      const explicitIntent = detectLookupIntent(text, actionId);
      const inlineOffice = detectOfficeInText(text);
      const goal =
        explicitIntent?.goal ||
        (inlineOffice ? "ballot" : session?.step && session.step !== "idle" && session.step !== "resolved" ? session.goal : "find_pu");
      const officeFilter =
        explicitIntent?.officeFilter ||
        inlineOffice ||
        (goal === "ballot" ? session?.officeFilter || null : null);

      await upsertLookupSession(from, {
        step: "awaiting_code",
        goal,
        officeFilter,
        originalRequest: text,
      });

      return {
        handled: true,
        reply: await resolvePuAndBuildReply({
          from,
          puCode: inlineCode,
          goal,
          officeFilter,
          selections: session?.selections || {},
          originalRequest: text,
          client,
        }),
      };
    }

    // 6. Explicit lookup request (button tap `menu:pu` / `menu:ballot`, Ice Breaker, or "Where is my polling unit?" / "Who is running for Senate in my PU?")
    const lookupIntent = detectLookupIntent(text, actionId);
    if (lookupIntent) {
      // Reuse already-selected polling unit if user already resolved one and now asks about ballot/office!
      const savedCode = session?.step === "resolved" ? session?.selections?.puCode : "";
      if (savedCode && lookupIntent.goal === "ballot") {
        return {
          handled: true,
          reply: await resolvePuAndBuildReply({
            from,
            puCode: savedCode,
            goal: "ballot",
            officeFilter: lookupIntent.officeFilter,
            selections: session.selections,
            originalRequest: text,
            client,
          }),
        };
      }

      await upsertLookupSession(from, {
        step: "awaiting_code",
        goal: lookupIntent.goal,
        officeFilter: lookupIntent.officeFilter,
        originalRequest: text,
        selections: null,
        page: 0,
      });
      return { handled: true, reply: buildCodePromptReply() };
    }

    // 7. Follow-up office question when a polling unit is ALREADY resolved (e.g., "What about House of Reps?" / "Senate")
    if (session?.step === "resolved" && session?.selections?.puCode && !isFactCheckClaimOrRumor(text)) {
      const followUpOffice = detectOfficeInText(text);
      const cleanWordCount = normalizeTriggerText(text).split(/\s+/).length;
      if (followUpOffice && cleanWordCount <= 8) {
        return {
          handled: true,
          reply: await resolvePuAndBuildReply({
            from,
            puCode: session.selections.puCode,
            goal: "ballot",
            officeFilter: followUpOffice,
            selections: session.selections,
            originalRequest: text,
            client,
          }),
        };
      }
    }

    // 8. Active mid-lookup text input (typed numbers, names, partial search, "back", "browse", or malformed codes)
    if (session && session.step !== "idle" && session.step !== "resolved") {
      const lower = normalizeTriggerText(text).toLowerCase();

      if (/^(browse|browse by location)$/.test(lower)) {
        const nextSession = await upsertLookupSession(from, { step: "select_state", page: 0 });
        return {
          handled: true,
          reply: await renderLocationStep(from, nextSession, "select_state", client),
        };
      }

      if (lower === "back" && session.step.startsWith("select_")) {
        return handleWhatsappPreRoute(
          { ...message, actionId: "pu:back", text: "Back" },
          options
        );
      }

      if (session.step === "awaiting_code") {
        if (looksLikeMalformedCodeAttempt(text)) {
          return { handled: true, reply: buildInvalidFormatReply() };
        }
        // User typed a real civic claim instead of a PU code — exit lookup cleanly and fact-check it!
        await clearLookupSession(from);
        return { handled: false };
      }

      if (session.step.startsWith("select_")) {
        if (isFactCheckClaimOrRumor(text)) {
          await clearLookupSession(from);
          return { handled: false };
        }

        const sel = session.selections || {};
        const isPollingUnit = session.step === "select_pu";
        let items = [];
        let idPrefix = "";
        if (session.step === "select_state") {
          items = await client.getStates();
          idPrefix = "pu:state";
        } else if (session.step === "select_lga") {
          items = sel.stateId ? await client.getLgas(sel.stateId) : [];
          idPrefix = "pu:lga";
        } else if (session.step === "select_ward") {
          items = sel.lgaId ? await client.getWards(sel.lgaId) : [];
          idPrefix = "pu:ward";
        } else if (session.step === "select_pu") {
          items = sel.wardId ? await client.getPollingUnits(sel.wardId) : [];
          idPrefix = "pu:unit";
        }

        const match = matchLocationInput(items, text, { isPollingUnit });
        if (match.type === "single") {
          const pickedKey = isPollingUnit ? match.item.code : match.item.id;
          return handleWhatsappPreRoute(
            { ...message, actionId: `${idPrefix}:${pickedKey}`, text: match.item.name },
            options
          );
        }

        if (match.type === "multiple") {
          const reply = buildLocationPicker({
            items: match.matches,
            promptLine: `Matching results for *"${normalizeTriggerText(text)}"*:`,
            buttonText: "Choose match",
            sectionTitle: "Matches",
            idPrefix,
            backDescription: "Back to previous step",
            isPollingUnit,
          });
          return { handled: true, reply };
        }

        return {
          handled: true,
          reply: {
            kind: "buttons",
            body: `No match found for *"${normalizeTriggerText(text)}"*. Reply with a number or name from the list, or tap Back.`,
            buttons: [
              { id: "pu:back", title: "Back" },
              { id: "menu:claim", title: "Check a claim" },
              { id: "menu:home", title: "Menu" },
            ],
          },
        };
      }
    }

    return { handled: false };
  } catch (err) {
    if (err instanceof EieApiError) {
      if (err.code === "EIE_INVALID_FORMAT") {
        return { handled: true, reply: buildInvalidFormatReply() };
      }
      if (err.code === "EIE_NOT_FOUND") {
        const attempted = extractPuCodeFromText(text) || actionId.replace(/^pu:unit:/, "") || "that code";
        return { handled: true, reply: buildUnknownCodeReply(attempted) };
      }
      return { handled: true, reply: buildOutageReply(client.webBaseUrl) };
    }
    console.error("[PU Lookup] Unexpected error:", err);
    return { handled: true, reply: buildOutageReply(client.webBaseUrl) };
  }
}
