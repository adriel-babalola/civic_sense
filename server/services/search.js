import https from "https";
import axios from "axios";
import { stripUrlsForSearch } from "./messageFormatter.js";

const TAVILY_URL = "https://api.tavily.com/search";
const keepAliveAgent = new https.Agent({ keepAlive: true, maxSockets: 20 });

const DOMAINS = [
  "premiumtimesng.com",
  "punchng.com",
  "thecable.ng",
  "channelstv.com",
  "vanguardngr.com",
  "dailypost.ng",
  "dailytrust.com",
  "leadership.ng",
  "tribuneonlineng.com",
  "businessday.ng",
  "pmnewsnigeria.com",
  "ripplesnigeria.com",
  "informationng.com",
  "dubawa.org",
  "factcheckhub.com",
  "factcheckafrica.net",
];

export async function searchClaim(claim, extraQuery = "") {
  if (!process.env.TAVILY_API_KEY) return "";
  try {
    const base = stripUrlsForSearch(claim);
    let query = stripUrlsForSearch(extraQuery || base);
    if (!query) query = base;
    // status questions benefit from recency cues; don't over-constrain
    if (/\b(dead|alive|death|died|resign|arrest|appoint|elected|sack)\b/i.test(base) && !/\b(2026|2025|latest|today|recent)\b/i.test(query)) {
      query = `${query} latest`;
    }
    if (query && !/nigeria/i.test(query)) query = `${query} Nigeria`;
    const response = await axios.post(
      TAVILY_URL,
      {
        api_key: process.env.TAVILY_API_KEY,
        query: query.slice(0, 280),
        search_depth: "basic",
        include_answer: true,
        max_results: 5,
        include_domains: DOMAINS,
      },
      { timeout: 5000, httpsAgent: keepAliveAgent }
    );

    const data = response.data;
    const results = data.results || [];
    console.log(`  Tavily returned ${results.length} results`);

    if (results.length === 0) return "";

    let output = "";
    if (data.answer) {
      output += `Summary: ${String(data.answer).slice(0, 400)}\n\n`;
    }

    output += results
      .map((r, i) => `[${i + 1}] ${r.title}\n${String(r.content || "").slice(0, 360)}\nURL: ${r.url}`)
      .join("\n\n");

    return output;
  } catch (err) {
    console.error(`  Tavily search error: ${err.message}`);
    return "";
  }
}
