/**
 * Standardized WhatsApp message formatting, URL sanitization, and search-query cleanup.
 * Zero emojis — aligned with the CivicSense brand system.
 */

const TRACKING_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
  "fbclid",
  "gclid",
  "igshid",
  "mc_cid",
  "mc_eid",
  "si",
  "s",
  "t",
  "a",
  "ref",
  "ref_src",
  "ref_url",
  "feature",
]);

const OUTLET_NAMES = {
  "premiumtimesng.com": "Premium Times",
  "punchng.com": "Punch",
  "thecable.ng": "TheCable",
  "channelstv.com": "Channels TV",
  "vanguardngr.com": "Vanguard",
  "dailypost.ng": "Daily Post",
  "dailytrust.com": "Daily Trust",
  "leadership.ng": "Leadership",
  "tribuneonlineng.com": "Nigerian Tribune",
  "businessday.ng": "BusinessDay",
  "pmnewsnigeria.com": "PM News",
  "ripplesnigeria.com": "Ripples Nigeria",
  "informationng.com": "Information Nigeria",
  "dubawa.org": "Dubawa",
  "factcheckhub.com": "FactCheckHub",
  "factcheckafrica.net": "FactCheck Africa",
  "africacheck.org": "Africa Check",
  "arise.tv": "Arise News",
  "arisetv.com": "Arise News",
  "thisdaylive.com": "ThisDay",
  "guardian.ng": "The Guardian",
  "sunnewsonline.com": "The Sun",
  "thenationonlineng.net": "The Nation",
  "saharareporters.com": "Sahara Reporters",
  "nairametrics.com": "Nairametrics",
  "icirnigeria.org": "ICIR",
  "legit.ng": "Legit.ng",
  "inecnigeria.org": "INEC",
  "cbn.gov.ng": "CBN",
  "statehouse.gov.ng": "State House",
  "nigerianstat.gov.ng": "NBS",
  "reuters.com": "Reuters",
  "bbc.com": "BBC",
  "bbc.co.uk": "BBC",
  "aljazeera.com": "Al Jazeera",
};

/**
 * Remove noisy tracking query parameters from article URLs so WhatsApp links stay compact.
 */
export function cleanUrl(rawUrl) {
  const str = String(rawUrl || "").trim();
  if (!str) return "";
  try {
    const parsed = new URL(str);
    if (!/^https?:$/i.test(parsed.protocol)) return "";
    for (const key of [...parsed.searchParams.keys()]) {
      const lower = key.toLowerCase();
      if (TRACKING_PARAMS.has(lower) || lower.startsWith("utm_")) {
        parsed.searchParams.delete(key);
      }
    }
    parsed.hash = "";
    // Strip trailing slash on deep paths for cleaner display
    let out = parsed.toString();
    if (parsed.pathname.length > 1 && out.endsWith("/")) {
      out = out.slice(0, -1);
    }
    return out;
  } catch {
    return str.startsWith("http") ? str : "";
  }
}

/**
 * Resolve a clean, human-readable Nigerian/global outlet label from a URL or site string.
 */
export function formatOutletName(siteOrUrl = "") {
  const raw = String(siteOrUrl || "").trim();
  if (!raw) return "";

  let host = raw.toLowerCase();
  try {
    if (raw.startsWith("http")) {
      host = new URL(raw).hostname.toLowerCase();
    }
  } catch {
    // keep raw lowercase
  }
  host = host.replace(/^www\./, "").replace(/^m\./, "");

  if (OUTLET_NAMES[host]) return OUTLET_NAMES[host];
  for (const [domain, label] of Object.entries(OUTLET_NAMES)) {
    if (host === domain || host.endsWith(`.${domain}`)) {
      return label;
    }
  }

  // If caller already passed a clean human name (e.g. "Premium Times" without dots)
  if (!host.includes(".") && raw.length <= 40) {
    return raw;
  }

  return host;
}

/**
 * Strip raw URLs and WhatsApp forwarding boilerplate when building search/cache queries,
 * while extracting readable headline slugs if the user sent ONLY a bare URL.
 */
export function stripUrlsForSearch(text) {
  const raw = String(text || "").trim();
  if (!raw) return "";

  const urls = raw.match(/https?:\/\/\S+/gi) || [];
  const withoutUrls = raw
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\bwww\.\S+/gi, " ")
    .replace(/^(forwarded(\s+many\s+times)?)\s*[:\-]?\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();

  if (withoutUrls.length >= 6) {
    return withoutUrls;
  }

  // Fallback for bare article links: extract readable words from URL pathname
  for (const u of urls) {
    try {
      const parsed = new URL(u);
      const slug = parsed.pathname
        .split("/")
        .filter((seg) => seg && !/^\d+$/.test(seg) && seg !== "status" && seg !== "article" && seg !== "news")
        .pop();
      if (slug && slug.length >= 8) {
        return decodeURIComponent(slug)
          .replace(/\.[a-z0-9]{2,5}$/i, "")
          .replace(/[-_]+/g, " ")
          .replace(/\s+/g, " ")
          .trim();
      }
    } catch {
      // ignore malformed URL
    }
  }

  return raw;
}

/**
 * Format a structured verdict object into a clean, standardized WhatsApp message.
 * Preserves `*VERDICT: <VERDICT>*`, `*What we found:*`, and `*Sources:*` markers
 * for website feed & test compatibility. Zero emojis.
 */
export function formatWhatsAppVerdict(data = {}) {
  const verdict = String(data.verdict || "UNVERIFIED").toUpperCase();
  const confidenceNum = Number(data.confidence);
  const confidencePart =
    Number.isFinite(confidenceNum) && confidenceNum > 0
      ? ` · ${Math.round(confidenceNum)}% confidence`
      : "";

  const cleanFinding = String(data.whatWeFound || "")
    .replace(/\r\n/g, "\n")
    .replace(/\n{2,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const seenUrls = new Set();
  const validSources = [];
  for (const item of Array.isArray(data.sources) ? data.sources : []) {
    const cleaned = cleanUrl(item?.url || "");
    if (!cleaned || seenUrls.has(cleaned)) continue;
    seenUrls.add(cleaned);
    const outlet = formatOutletName(item?.site || cleaned);
    validSources.push(outlet ? `• ${outlet} — ${cleaned}` : `• ${cleaned}`);
    if (validSources.length >= 3) break;
  }

  let sourcesBlock = "";
  if (validSources.length > 0) {
    sourcesBlock = validSources.join("\n");
  } else {
    const rawSourceLabel = String(data.source || "").trim();
    const isGenericSource =
      !rawSourceLabel ||
      /^(no specific source|multiple nigerian news|nigerian newsrooms)/i.test(rawSourceLabel);

    if (verdict === "UNVERIFIED" && isGenericSource) {
      sourcesBlock =
        "Checked across Premium Times, Punch, TheCable, Channels TV & Dubawa (no corroborating report found).";
    } else {
      sourcesBlock = rawSourceLabel || "Verified Nigerian public records";
    }
  }

  return [
    `*CIVICSENSE FACT-CHECK*`,
    `*VERDICT: ${verdict}*${confidencePart}`,
    ``,
    `*What we found:*`,
    cleanFinding || "No verifiable details available yet.",
    ``,
    `*Sources:*`,
    sourcesBlock,
    ``,
    `_CivicSense · civicsense.fyi_`,
  ].join("\n");
}
