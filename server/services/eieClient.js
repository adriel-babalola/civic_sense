import https from "https";
import axios from "axios";

const DEFAULT_API_BASE = "https://gotomypu.ng/api/v1/partner";
const DEFAULT_WEB_BASE = "https://gotomypu.ng/v1";
const DEFAULT_TIMEOUT_MS = Number(process.env.EIE_TIMEOUT_MS) || 6000;
const LOCATION_CACHE_TTL_MS = 15 * 60 * 1000;
const UNIT_CACHE_TTL_MS = 5 * 60 * 1000;

const keepAliveAgent = new https.Agent({ keepAlive: true, maxSockets: 25 });

export class EieApiError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.name = "EieApiError";
    this.code = code; // EIE_INVALID_FORMAT | EIE_NOT_FOUND | EIE_UNAVAILABLE
    this.status = status;
  }
}

/**
 * Strip stray backticks (present in some raw INEC street strings like `5,ENILOLOBO STREET``)
 * and normalize whitespace so WhatsApp markdown never breaks.
 */
export function cleanEieLabel(value) {
  return String(value ?? "")
    .replace(/[`*_\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Normalize a polling-unit code such as `28-06-01-019`, `28/06/01/019`, or `28 06 01 019`
 * into canonical hyphenated `28-06-01-019`. Returns `null` if not a valid INEC PU code shape.
 */
export function normalizePuCode(input) {
  const raw = String(input ?? "").trim();
  if (!raw) return null;
  const match = raw.match(/(?:^|\b)(\d{1,2})\s*[-/. ]\s*(\d{1,2})\s*[-/. ]\s*(\d{1,2})\s*[-/. ]\s*(\d{3,4})(?:\b|$)/);
  if (!match) return null;
  const [, st, lga, ward, unit] = match;
  return `${st.padStart(2, "0")}-${lga.padStart(2, "0")}-${ward.padStart(2, "0")}-${unit}`;
}

/**
 * Extract a canonical PU code if one appears anywhere in a user's free-text message.
 */
export function extractPuCodeFromText(text) {
  return normalizePuCode(text);
}

/**
 * Strict privacy allowlist: only simple numeric/slug location IDs may be sent to EiE.
 */
function assertSafeLocationId(id, label = "location ID") {
  const clean = String(id ?? "").trim();
  if (!/^[a-zA-Z0-9_-]{1,32}$/.test(clean)) {
    throw new EieApiError("EIE_INVALID_FORMAT", `Invalid ${label}.`, 400);
  }
  return clean;
}

function assertSafePuCode(code) {
  const normalized = normalizePuCode(code);
  if (!normalized || !/^\d{2}-\d{2}-\d{2}-\d{3,4}$/.test(normalized)) {
    throw new EieApiError("EIE_INVALID_FORMAT", "Invalid polling unit code format.", 400);
  }
  return normalized;
}

export function classifyOfficeKey(label = "") {
  const s = String(label || "").toLowerCase();
  // Order matters: deputies/vices must be checked before their principals.
  if (/\bvice[\s_-]*presiden/.test(s)) return "vice_president";
  if (/\bdeputy[\s_-]*governor/.test(s)) return "deputy_governor";
  if (/\bpresiden/.test(s)) return "president";
  if (/\bsenat/.test(s)) return "senate";
  if (/\b(house[\s_-]*of[\s_-]*rep|federal[\s_-]*rep|reps\b|representative|hor\b)/.test(s)) return "house_of_reps";
  if (/\b(governor|gubernatorial)/.test(s)) return "governor";
  if (/\b(state.*assembly|house[\s_-]*of[\s_-]*assembly|hoa\b)/.test(s)) return "state_assembly";
  if (/\b(chair|mayor)/.test(s)) return "chairmanship";
  if (/\bcouncil/.test(s)) return "councillorship";
  return s.replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "other";
}

function humanizeOfficeLabel(rawKey = "") {
  const clean = cleanEieLabel(rawKey);
  if (!clean) return "Office";
  const key = classifyOfficeKey(clean);
  const canonical = {
    president: "President",
    vice_president: "Vice President",
    deputy_governor: "Deputy Governor",
    senate: "Senate",
    house_of_reps: "House of Representatives",
    governor: "Governor",
    state_assembly: "State House of Assembly",
    chairmanship: "Chairmanship",
    councillorship: "Councillorship",
  };
  // Preserve EiE's exact office title if it includes constituency context (e.g. "Senate — Lagos West")
  if (/[A-Z]/.test(clean) && clean.includes(" ")) return clean;
  return canonical[key] || clean.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function unwrapArray(payload, candidateKeys = ["data", "results", "items"]) {
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === "object") {
    for (const k of candidateKeys) {
      if (Array.isArray(payload[k])) return payload[k];
    }
  }
  return [];
}

function normalizeCandidate(raw, webBaseUrl) {
  if (!raw || typeof raw !== "object") return null;
  const name = cleanEieLabel(
    raw.name ||
      raw.full_name ||
      raw.candidate_name ||
      [raw.first_name, raw.middle_name, raw.last_name].filter(Boolean).join(" ")
  );
  if (!name) return null;

  const partyObj = raw.party && typeof raw.party === "object" ? raw.party : null;
  const party = cleanEieLabel(
    partyObj
      ? partyObj.acronym || partyObj.code || partyObj.short_name || partyObj.name
      : raw.party_acronym || raw.party_code || raw.party || "Independent"
  );

  let profileUrl = String(
    raw.profile_url ||
      raw.profileUrl ||
      raw.candidate_url ||
      raw.url ||
      raw.link ||
      raw.web_url ||
      ""
  ).trim();

  if (profileUrl && profileUrl.startsWith("/")) {
    const origin = new URL(webBaseUrl).origin;
    profileUrl = `${origin}${profileUrl}`;
  } else if (!profileUrl && raw.slug) {
    profileUrl = `${webBaseUrl.replace(/\/+$/, "")}/candidates/${encodeURIComponent(String(raw.slug))}`;
  }

  const runningMate = cleanEieLabel(
    typeof raw.running_mate === "object"
      ? raw.running_mate?.name
      : raw.running_mate || raw.runningMate || ""
  );

  return {
    name,
    party: party || "N/A",
    profileUrl,
    ...(runningMate ? { runningMate } : {}),
  };
}

export function normalizeBallot(root, webBaseUrl = DEFAULT_WEB_BASE) {
  if (!root || typeof root !== "object") {
    return { published: false, offices: [] };
  }

  const rawUnit = root.polling_unit || root.pollingUnit || root.unit || {};
  let ballotNode =
    root.ballot !== undefined
      ? root.ballot
      : root.offices !== undefined
        ? root.offices
        : root.elections !== undefined
          ? root.elections
          : root.candidates !== undefined
            ? root.candidates
            : rawUnit.ballot ?? rawUnit.offices ?? rawUnit.candidates ?? null;

  if (!ballotNode) {
    return { published: false, offices: [] };
  }

  if (typeof ballotNode === "object" && !Array.isArray(ballotNode)) {
    if (ballotNode.published === false || ballotNode.is_published === false) {
      return { published: false, offices: [] };
    }
    if (Array.isArray(ballotNode.offices)) ballotNode = ballotNode.offices;
    else if (Array.isArray(ballotNode.elections)) ballotNode = ballotNode.elections;
    else if (ballotNode.candidates && typeof ballotNode.candidates === "object") {
      ballotNode = ballotNode.candidates;
    }
  }

  const officeMap = new Map();
  const addOfficeCandidate = (officeLabel, constituency, rawCand) => {
    const cand = normalizeCandidate(rawCand, webBaseUrl);
    if (!cand) return;
    const key = classifyOfficeKey(officeLabel);
    const baseLabel = humanizeOfficeLabel(officeLabel);
    const cleanConstituency = cleanEieLabel(constituency || "");
    const displayLabel =
      cleanConstituency && !baseLabel.toLowerCase().includes(cleanConstituency.toLowerCase())
        ? `${baseLabel} (${cleanConstituency})`
        : baseLabel;

    if (!officeMap.has(key)) {
      officeMap.set(key, {
        key,
        label: displayLabel,
        constituency: cleanConstituency,
        candidates: [],
      });
    }
    officeMap.get(key).candidates.push(cand);
  };

  if (Array.isArray(ballotNode)) {
    for (const item of ballotNode) {
      if (!item || typeof item !== "object") continue;
      if (Array.isArray(item.candidates)) {
        const label = item.office || item.title || item.name || item.position || "Office";
        const constituency = item.constituency || item.district || "";
        for (const c of item.candidates) {
          addOfficeCandidate(label, constituency, c);
        }
      } else {
        const label = item.office || item.position || item.election || item.category || "Office";
        const constituency = item.constituency || item.district || "";
        addOfficeCandidate(label, constituency, item);
      }
    }
  } else if (typeof ballotNode === "object") {
    for (const [officeName, value] of Object.entries(ballotNode)) {
      if (["published", "is_published", "status", "message", "updated_at"].includes(officeName)) {
        continue;
      }
      if (Array.isArray(value)) {
        for (const c of value) {
          addOfficeCandidate(officeName, "", c);
        }
      } else if (value && typeof value === "object" && Array.isArray(value.candidates)) {
        for (const c of value.candidates) {
          addOfficeCandidate(value.office || value.name || officeName, value.constituency || "", c);
        }
      }
    }
  }

  const offices = Array.from(officeMap.values()).filter((o) => o.candidates.length > 0);
  return {
    published: offices.length > 0,
    offices,
  };
}

export function normalizeUnitAndBallot(payload, requestedCode = "", webBaseUrl = DEFAULT_WEB_BASE) {
  const root = payload?.data && typeof payload.data === "object" && !Array.isArray(payload.data)
    ? payload.data
    : payload;

  if (!root || typeof root !== "object") {
    throw new EieApiError("EIE_NOT_FOUND", "Polling unit not found.", 404);
  }

  const rawUnit = root.polling_unit || root.pollingUnit || root.unit || root;
  const code = cleanEieLabel(
    rawUnit.code || rawUnit.pu_code || rawUnit.puCode || rawUnit.delimitation || requestedCode
  );
  const name = cleanEieLabel(rawUnit.name || rawUnit.pu_name || rawUnit.puName || rawUnit.title || "");

  if (!name && !rawUnit.ward && !rawUnit.lga && !rawUnit.state) {
    throw new EieApiError("EIE_NOT_FOUND", "Polling unit not found.", 404);
  }

  const extractPlace = (val, fallbackVal = "") =>
    cleanEieLabel(typeof val === "object" && val !== null ? val.name || val.title : val || fallbackVal);

  const ward = extractPlace(rawUnit.ward, rawUnit.ward_name || root.ward_name);
  const lga = extractPlace(rawUnit.lga, rawUnit.lga_name || root.lga_name);
  const state = extractPlace(rawUnit.state, rawUnit.state_name || root.state_name);

  let url = String(
    rawUnit.url ||
      rawUnit.gotomypu_url ||
      rawUnit.share_url ||
      rawUnit.web_url ||
      rawUnit.link ||
      root.url ||
      root.gotomypu_url ||
      ""
  ).trim();

  const cleanWebBase = webBaseUrl.replace(/\/+$/, "");
  if (url && url.startsWith("/")) {
    const origin = new URL(cleanWebBase).origin;
    url = `${origin}${url}`;
  } else if (!url) {
    url = `${cleanWebBase}/polling-units/${encodeURIComponent(code)}`;
  }

  const ballot = normalizeBallot(root, cleanWebBase);

  return {
    unit: {
      code,
      name: name || `Polling Unit ${code}`,
      ward,
      lga,
      state,
      url,
    },
    ballot,
  };
}

export function createEieClient(options = {}) {
  const apiBaseUrl = String(
    options.apiBaseUrl || process.env.EIE_API_BASE_URL || DEFAULT_API_BASE
  ).replace(/\/+$/, "");
  const webBaseUrl = String(
    options.webBaseUrl || process.env.EIE_WEB_BASE_URL || DEFAULT_WEB_BASE
  ).replace(/\/+$/, "");
  const apiKey = String(options.apiKey ?? process.env.EIE_API_KEY ?? "").trim();
  const apiKeyHeader = String(
    options.apiKeyHeader || process.env.EIE_API_KEY_HEADER || "Authorization"
  ).trim();
  const timeoutMs = Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS;

  const memCache = new Map();

  const getCached = (key) => {
    const entry = memCache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      memCache.delete(key);
      return null;
    }
    return entry.value;
  };

  const setCached = (key, value, ttlMs) => {
    memCache.set(key, { value, expiresAt: Date.now() + ttlMs });
    if (memCache.size > 1000) {
      const firstKey = memCache.keys().next().value;
      if (firstKey) memCache.delete(firstKey);
    }
  };

  const defaultTransport = async (relativePath) => {
    const headers = { Accept: "application/json" };
    if (apiKey) {
      headers[apiKeyHeader] =
        apiKeyHeader.toLowerCase() === "authorization" && !/^bearer\s+/i.test(apiKey)
          ? `Bearer ${apiKey}`
          : apiKey;
    }

    try {
      const res = await axios.get(`${apiBaseUrl}${relativePath}`, {
        headers,
        timeout: timeoutMs,
        httpsAgent: keepAliveAgent,
      });
      return res.data;
    } catch (err) {
      const status = err.response?.status || 0;
      const apiMsg = String(err.response?.data?.message || err.response?.data?.error || "").trim();

      if (status === 404 || /not found/i.test(apiMsg)) {
        throw new EieApiError("EIE_NOT_FOUND", apiMsg || "Polling unit not found.", 404);
      }
      if (status === 400 || status === 422 || /invalid .* format|invalid .* id/i.test(apiMsg)) {
        throw new EieApiError("EIE_INVALID_FORMAT", apiMsg || "Invalid polling unit code format.", status || 400);
      }
      throw new EieApiError(
        "EIE_UNAVAILABLE",
        apiMsg || err.message || "EiE lookup service is temporarily unavailable.",
        status || 503
      );
    }
  };

  const request = options.transport || defaultTransport;

  return {
    webBaseUrl,

    async getStates() {
      const cacheKey = "states";
      const hit = getCached(cacheKey);
      if (hit) return hit;

      const raw = await request("/states");
      const list = unwrapArray(raw, ["data", "states", "results"])
        .map((item) => ({
          id: String(item?.id ?? item?.state_id ?? "").trim(),
          name: cleanEieLabel(item?.name ?? item?.state_name ?? ""),
        }))
        .filter((s) => s.id && s.name);

      if (list.length === 0) {
        throw new EieApiError("EIE_UNAVAILABLE", "Empty states response from EiE.", 503);
      }
      setCached(cacheKey, list, LOCATION_CACHE_TTL_MS);
      return list;
    },

    async getLgas(stateId) {
      const safeStateId = assertSafeLocationId(stateId, "state ID");
      const cacheKey = `lgas:${safeStateId}`;
      const hit = getCached(cacheKey);
      if (hit) return hit;

      const raw = await request(`/states/${encodeURIComponent(safeStateId)}/lgas`);
      const list = unwrapArray(raw, ["data", "lgas", "results"])
        .map((item) => ({
          id: String(item?.id ?? item?.lga_id ?? "").trim(),
          name: cleanEieLabel(item?.name ?? item?.lga_name ?? ""),
        }))
        .filter((l) => l.id && l.name);

      setCached(cacheKey, list, LOCATION_CACHE_TTL_MS);
      return list;
    },

    async getWards(lgaId) {
      const safeLgaId = assertSafeLocationId(lgaId, "LGA ID");
      const cacheKey = `wards:${safeLgaId}`;
      const hit = getCached(cacheKey);
      if (hit) return hit;

      const raw = await request(`/lgas/${encodeURIComponent(safeLgaId)}/wards`);
      const list = unwrapArray(raw, ["data", "wards", "results"])
        .map((item) => ({
          id: String(item?.id ?? item?.ward_id ?? "").trim(),
          name: cleanEieLabel(item?.name ?? item?.ward_name ?? ""),
        }))
        .filter((w) => w.id && w.name);

      setCached(cacheKey, list, LOCATION_CACHE_TTL_MS);
      return list;
    },

    async getPollingUnits(wardId) {
      const safeWardId = assertSafeLocationId(wardId, "ward ID");
      const cacheKey = `pus:${safeWardId}`;
      const hit = getCached(cacheKey);
      if (hit) return hit;

      const raw = await request(`/wards/${encodeURIComponent(safeWardId)}/polling-units`);
      const list = unwrapArray(raw, ["data", "polling_units", "pollingUnits", "units", "results"])
        .map((item) => {
          const code = cleanEieLabel(item?.code ?? item?.pu_code ?? item?.delimitation ?? item?.id ?? "");
          const name = cleanEieLabel(item?.name ?? item?.pu_name ?? "");
          return { code, name };
        })
        .filter((u) => u.code && u.name);

      setCached(cacheKey, list, LOCATION_CACHE_TTL_MS);
      return list;
    },

    async getUnitAndBallot(puCode) {
      const safeCode = assertSafePuCode(puCode);
      const cacheKey = `unit:${safeCode}`;
      const hit = getCached(cacheKey);
      if (hit) return hit;

      const raw = await request(`/polling-units/${encodeURIComponent(safeCode)}`);
      if (raw && typeof raw === "object" && /not found/i.test(String(raw.message || ""))) {
        throw new EieApiError("EIE_NOT_FOUND", raw.message, 404);
      }
      if (raw && typeof raw === "object" && /invalid .* format/i.test(String(raw.message || ""))) {
        throw new EieApiError("EIE_INVALID_FORMAT", raw.message, 400);
      }

      const normalized = normalizeUnitAndBallot(raw, safeCode, webBaseUrl);

      // If configured against the non-partner /api/v1 base URL and no ballot key came back,
      // try /polling-units/{code}/candidates once without failing the unit lookup on 404.
      const hasExplicitBallotKey =
        raw &&
        typeof raw === "object" &&
        ("ballot" in raw ||
          "offices" in raw ||
          "candidates" in raw ||
          "elections" in raw ||
          (raw.data &&
            typeof raw.data === "object" &&
            ("ballot" in raw.data || "offices" in raw.data || "candidates" in raw.data)));

      if (!normalized.ballot.published && !hasExplicitBallotKey && !/\/partner$/i.test(apiBaseUrl)) {
        try {
          const candRaw = await request(`/polling-units/${encodeURIComponent(safeCode)}/candidates`);
          const extraBallot = normalizeBallot({ candidates: candRaw }, webBaseUrl);
          if (extraBallot.published) {
            normalized.ballot = extraBallot;
          }
        } catch {
          // keep unit with unpublished ballot
        }
      }

      setCached(cacheKey, normalized, UNIT_CACHE_TTL_MS);
      return normalized;
    },
  };
}

export const eieClient = createEieClient();
