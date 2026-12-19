const env = import.meta.env;
const waDigits = (env.VITE_WHATSAPP_NUMBER || "").replace(/\D/g, "");
const plainWhatsappLink = `https://wa.me/${waDigits}`;

export const CONFIG = {
  SITE_NAME: "CivicSense",
  SITE_URL: (env.VITE_SITE_URL || "https://civicsense.fyi").replace(/\/+$/, ""),
  TAGLINE: "Truth. Awareness. Vote Informed.",
  ABOUT_TAGLINE: "Truth, Awareness, and Civic Sensibility",
  WHATSAPP_NUMBER: env.VITE_WHATSAPP_NUMBER || "",
  WHATSAPP_LINK: plainWhatsappLink,
  API_BASE_URL: (env.VITE_API_URL || "https://civic-sense-bot-server-pb5w.onrender.com").replace(/\/+$/, ""),
  CONTACT_EMAIL: env.VITE_CONTACT_EMAIL || "civicsense.ng@gmail.com",
  PRIVACY_EMAIL: env.VITE_PRIVACY_EMAIL || "civicsense.ng@gmail.com",
  GITHUB_URL: env.VITE_GITHUB_URL || "https://github.com/adriel-babalola/civic_sense",
  MAX_UPLOAD_BYTES: 5 * 1024 * 1024,
  MAX_UPLOAD_MB: 5,
  ACCEPTED_IMAGE_TYPES: ["image/jpeg", "image/png", "image/webp", "image/gif"],
  // Client-side courtesy throttle for anonymous incident reports.
  REPORT_LIMIT: {
    max: Number(env.VITE_REPORT_LIMIT_MAX || 8),
    windowMs: Number(env.VITE_REPORT_LIMIT_WINDOW_MS || 60 * 60 * 1000),
  },
  WHATSAPP: {
    e164: env.VITE_WHATSAPP_NUMBER || "",
    display: env.VITE_WHATSAPP_NUMBER || "",
    joinLink: plainWhatsappLink,
    chatLink: plainWhatsappLink,
  },
  SOCIAL: {
    twitter: env.VITE_TWITTER_URL || "https://twitter.com/civicsenseng",
    instagram: env.VITE_INSTAGRAM_URL || "https://instagram.com/civicsenseng",
  },
};

export const FEATURES = {
  webFactCheck: (import.meta.env.VITE_FEATURE_FACTCHECK ?? "true") !== "false",
  politicians: (import.meta.env.VITE_FEATURE_POLITICIANS ?? "true") !== "false",
  incidentMap: (import.meta.env.VITE_FEATURE_MAP ?? "true") !== "false",
  liveFeed: (import.meta.env.VITE_FEATURE_FEED ?? "true") !== "false",
  reports: (import.meta.env.VITE_FEATURE_REPORTS ?? "true") !== "false",
  electionsCalendar: (import.meta.env.VITE_FEATURE_CALENDAR ?? "true") !== "false",
};

export default CONFIG;
