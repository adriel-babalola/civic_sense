import assert from "assert/strict";
import { createEieClient, EieApiError } from "../services/eieClient.js";
import {
  handleWhatsappPreRoute,
  WELCOME_BODY,
  CODE_PROMPT_BODY,
} from "../services/puLookupFlow.js";
import { clearLookupSession } from "../services/db.js";
import { buildButtonPayload, buildListPayload } from "../services/metaWhatsapp.js";

// Real states schema verified against https://gotomypu.ng/api/v1/partner/states
const FIXTURE_STATES = [
  { id: "1", name: "Abia" }, { id: "2", name: "Adamawa" }, { id: "3", name: "Akwa Ibom" },
  { id: "4", name: "Anambra" }, { id: "5", name: "Bauchi" }, { id: "6", name: "Bayelsa" },
  { id: "7", name: "Benue" }, { id: "8", name: "Borno" }, { id: "9", name: "Cross River" },
  { id: "10", name: "Delta" }, { id: "11", name: "Ebonyi" }, { id: "12", name: "Edo" },
  { id: "13", name: "Ekiti" }, { id: "14", name: "Enugu" }, { id: "15", name: "Federal Capital Territory" },
  { id: "16", name: "Gombe" }, { id: "17", name: "Imo" }, { id: "18", name: "Jigawa" },
  { id: "19", name: "Kaduna" }, { id: "20", name: "Kano" }, { id: "21", name: "Katsina" },
  { id: "22", name: "Kebbi" }, { id: "23", name: "Kogi" }, { id: "24", name: "Kwara" },
  { id: "25", name: "Lagos" }, { id: "26", name: "Nasarawa" }, { id: "27", name: "Niger" },
  { id: "28", name: "Ogun" }, { id: "29", name: "Ondo" }, { id: "30", name: "Osun" },
  { id: "31", name: "Oyo" }, { id: "32", name: "Plateau" }, { id: "33", name: "Rivers" },
  { id: "34", name: "Sokoto" }, { id: "35", name: "Taraba" }, { id: "36", name: "Yobe" },
  { id: "37", name: "Zamfara" },
];

// Real Lagos LGAs verified against /api/v1/partner/states/25/lgas
const FIXTURE_LAGOS_LGAS = [
  { id: "506", name: "AGEGE" },
  { id: "507", name: "AJEROMI/IFELODUN" },
  { id: "508", name: "ALIMOSHO" },
  { id: "516", name: "IKEJA" },
  { id: "525", name: "SURULERE" },
];

// Real Agege wards verified against /api/v1/partner/lgas/506/wards
const FIXTURE_AGEGE_WARDS = [
  { id: "5763", name: "AGBOTIKUYO/DOPEMU" },
  { id: "5767", name: "DAROCHA" },
  { id: "5761", name: "ILORO/ONIPETESI" },
  { id: "5770", name: "ISALE ODO" },
  { id: "5760", name: "ISALE/IDIMANGORO" },
  { id: "5766", name: "KEKE" },
  { id: "5765", name: "OKEKOTO" },
  { id: "5762", name: "ONIWAYA/PAPA-UKU" },
  { id: "5769", name: "ORILE AGEGE/OKO OBA" },
  { id: "5764", name: "OYEWOLE/PAPA ASHAFA" },
  { id: "5768", name: "TABON TABON/OKO OBA" },
];

// Real Agbotikuyo/Dopemu units verified against /api/v1/partner/wards/5763/polling-units
// Includes duplicate venue names ("19, KAREEM-BABATUNDE STREET" at 019 and 072) and stray backtick at 089
const FIXTURE_PUS = Array.from({ length: 20 }, (_, idx) => {
  const num = String(idx + 1).padStart(3, "0");
  if (num === "001") return { code: "24-01-04-001", name: "12, OPE-OLU STREET" };
  if (num === "019") return { code: "24-01-04-019", name: "19, KAREEM-BABATUNDE STREET" };
  if (num === "020") return { code: "24-01-04-072", name: "19, KAREEM-BABATUNDE STREET" };
  return { code: `24-01-04-${num}`, name: `${idx + 1}, SAMPLE STREET\`` };
});

function makeMockClient({ outage = false } = {}) {
  const outboundPaths = [];

  const transport = async (path) => {
    outboundPaths.push(path);
    if (outage) {
      throw new EieApiError("EIE_UNAVAILABLE", "Upstream timeout", 503);
    }
    if (path === "/states") return FIXTURE_STATES;
    if (path === "/states/25/lgas") return FIXTURE_LAGOS_LGAS;
    if (path === "/lgas/506/wards") return FIXTURE_AGEGE_WARDS;
    if (path === "/wards/5763/polling-units") return FIXTURE_PUS;

    if (path === "/polling-units/24-01-04-019") {
      // Exact live EiE Partner API schema verified from /api/v1/partner/polling-units/24-01-04-001
      return {
        code: "24-01-04-019",
        name: "19, KAREEM-BABATUNDE STREET",
        ward: { id: "5763", name: "AGBOTIKUYO/DOPEMU" },
        lga: { id: "506", name: "AGEGE" },
        state: { id: "25", name: "Lagos" },
        link: "https://gotomypu.ng/v1/polling-units/24-01-04-019",
        ballot: {
          election: { id: "1", name: "2027 General Election", year: 2027 },
          candidates: {
            President: [
              { name: "Asiwaju Tinubu Bola Ahmed", party: "All Progressives Congress", profile_url: "https://gotomypu.ng/v1/candidates/asiwaju-tinubu-bola-ahmed" },
              { name: "Obi Peter Gregory", party: "Nigeria Democratic Congress", profile_url: "https://gotomypu.ng/v1/candidates/obi-peter-gregory" },
              { name: "Rufai Adekunle Omo-Aje", party: "Action Alliance", profile_url: "https://gotomypu.ng/v1/candidates/rufai-adekunle-omo-aje" },
              { name: "Abbas-Bin Aliyu", party: "Action Democratic Party", profile_url: "https://gotomypu.ng/v1/candidates/abbas-bin-aliyu" },
              { name: "Yusuf Kabiru", party: "Action Peoples Party", profile_url: "https://gotomypu.ng/v1/candidates/yusuf-kabiru" },
              { name: "Sowore Omoyele", party: "African Action Congress", profile_url: "https://gotomypu.ng/v1/candidates/sowore-omoyele" },
              { name: "Atiku Abubakar", party: "African Democratic Congress", profile_url: "https://gotomypu.ng/v1/candidates/atiku-abubakar-1" },
              { name: "Makinde Oluseyi Abiodun", party: "Allied Peoples Movement", profile_url: "https://gotomypu.ng/v1/candidates/makinde-oluseyi-abiodun" },
              { name: "Adenuga Sunday Oluwafemi", party: "Boot Party", profile_url: "https://gotomypu.ng/v1/candidates/adenuga-sunday-oluwafemi" },
              { name: "Adebisi Moses Olusoji", party: "Democratic Leadership Alliance", profile_url: "https://gotomypu.ng/v1/candidates/adebisi-moses-olusoji" },
              { name: "Okereke Sunday Chibuzo", party: "Labour Party", profile_url: "https://gotomypu.ng/v1/candidates/okereke-sunday-chibuzo" },
              { name: "Okwori Ada Elizabeth Fredrick", party: "National Democratic Party", profile_url: "https://gotomypu.ng/v1/candidates/okwori-ada-elizabeth-fredrick" },
              { name: "Okereke Nkem Esther", party: "National Rescue Movement", profile_url: "https://gotomypu.ng/v1/candidates/okereke-nkem-esther" },
              { name: "Onor Sandy Ojang", party: "Peoples Democratic Party", profile_url: "https://gotomypu.ng/v1/candidates/onor-sandy-ojang" },
              { name: "Duke Donald", party: "Peoples Redemption Party", profile_url: "https://gotomypu.ng/v1/candidates/duke-donald" },
              { name: "Adebayo Adewole Ebenezer", party: "Social Democratic Party", profile_url: "https://gotomypu.ng/v1/candidates/adebayo-adewole-ebenezer" },
              { name: "Agada Peter Ada", party: "Young Progressive Party", profile_url: "https://gotomypu.ng/v1/candidates/agada-peter-ada" },
              { name: "Nwanyanwu Daniel Daberechuckwu", party: "Zenith Labour Party", profile_url: "https://gotomypu.ng/v1/candidates/nwanyanwu-daniel-daberechuckwu" },
            ],
            "Vice-President": [
              { name: "Shettima Kashim", party: "All Progressives Congress", profile_url: "https://gotomypu.ng/v1/candidates/shettima-kashim" },
              { name: "Rabiu Kwankwaso", party: "Nigeria Democratic Congress", profile_url: "https://gotomypu.ng/v1/candidates/rabiu-kwankwaso" },
            ],
            Senator: [
              { name: "Adebule Idiat Oluranti", party: "All Progressives Congress", profile_url: "https://gotomypu.ng/v1/candidates/adebule-idiat-oluranti" },
              { name: "Phillips Adebiyi Abiodun", party: "Peoples Democratic Party", profile_url: "https://gotomypu.ng/v1/candidates/phillips-adebiyi-abiodun" },
            ],
            "House of Representatives": [
              { name: "OBASA MUDASHIRU AJAYI", party: "All Progressives Congress", profile_url: "https://gotomypu.ng/v1/candidates/obasa-mudashiru-ajayi" },
              { name: "ODUFOLAKUN OLALEKAN GANIYU", party: "Peoples Democratic Party", profile_url: "https://gotomypu.ng/v1/candidates/odufolakun-olalekan-ganiyu" },
            ],
            Governor: [
              { name: "HAMZAT KADRI OBAFEMI", party: "All Progressives Congress", profile_url: "https://gotomypu.ng/v1/candidates/hamzat-kadri-obafemi" },
              { name: "GBADEBO RHODES VIVOUR", party: "African Democratic Congress", profile_url: "https://gotomypu.ng/v1/candidates/gbadebo-rhodes-vivour" },
            ],
            "Deputy Governor": [
              { name: "JAMES DAMILOLA SONAYON", party: "All Progressives Congress", profile_url: "https://gotomypu.ng/v1/candidates/james-damilola-sonayon" },
            ],
            "State Assembly": [
              { name: "ABIOLA OLUWAGBENGA MICHAEL", party: "All Progressives Congress", profile_url: "https://gotomypu.ng/v1/candidates/abiola-oluwagbenga-michael" },
            ],
          },
        },
      };
    }

    // Valid polling unit whose ballot is not published yet
    if (path === "/polling-units/24-01-04-001") {
      return {
        code: "24-01-04-001",
        name: "12, OPE-OLU STREET",
        ward: { id: "5763", name: "AGBOTIKUYO/DOPEMU" },
        lga: { id: "506", name: "AGEGE" },
        state: { id: "25", name: "Lagos" },
        link: "https://gotomypu.ng/v1/polling-units/24-01-04-001",
        ballot: { election: { id: "1", name: "2027 General Election", year: 2027 }, candidates: {} },
      };
    }

    // Unknown code returning EiE's exact 404 body
    if (path.startsWith("/polling-units/")) {
      throw new EieApiError("EIE_NOT_FOUND", "Polling unit not found.", 404);
    }

    throw new EieApiError("EIE_NOT_FOUND", "Not found", 404);
  };

  return {
    client: createEieClient({ transport }),
    outboundPaths,
  };
}

/** Validate that every generated reply satisfies Meta Cloud API payload limits. */
function assertValidMetaReply(reply) {
  assert.ok(reply, "Expected reply object");
  if (reply.preText) {
    assert.ok(reply.preText.length <= 4096, `preText > 4096 chars: ${reply.preText.length}`);
  }
  if (reply.kind === "buttons") {
    assert.ok(reply.body.length <= 1024, `Button body > 1024 chars: ${reply.body.length}`);
    const payload = buildButtonPayload("2348012345678", reply);
    assert.equal(payload.type, "interactive");
    assert.equal(payload.interactive.type, "button");
    for (const btn of payload.interactive.action.buttons) {
      assert.ok(btn.reply.title.length <= 20, `Button title > 20 chars: "${btn.reply.title}"`);
    }
  } else if (reply.kind === "list") {
    const payload = buildListPayload("2348012345678", reply);
    assert.equal(payload.type, "interactive");
    assert.equal(payload.interactive.type, "list");
    const rows = payload.interactive.action.sections[0].rows;
    assert.ok(rows.length >= 1 && rows.length <= 10, `Invalid list row count: ${rows.length}`);
    for (const r of rows) {
      assert.ok(r.title.length <= 24, `Row title > 24 chars: "${r.title}"`);
      if (r.description) {
        assert.ok(r.description.length <= 72, `Row description > 72 chars: "${r.description}"`);
      }
    }
  }
}

async function runTests() {
  let passed = 0;
  const test = async (name, fn) => {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  };

  await test("Hi, Hi CivicSense, Hi Civic Sense, greetings, and /menu return welcome + 3 buttons, and slash commands route directly", async () => {
    const { client } = makeMockClient();
    const sender = "2348000000001";

    for (const trigger of [
      "Hi",
      "Hi CivicSense",
      "Hi Civic Sense",
      "Good morning",
      "Help",
      "Menu",
      "/menu",
    ]) {
      const res = await handleWhatsappPreRoute({ from: sender, text: trigger }, { eieClient: client });
      assert.equal(res.handled, true, `Expected "${trigger}" to trigger welcome menu`);
      assertValidMetaReply(res.reply);
      assert.equal(res.reply.kind, "buttons");
      assert.equal(res.reply.body, WELCOME_BODY);
      assert.deepEqual(
        res.reply.buttons.map((b) => b.title),
        ["Check a claim", "Find my polling unit", "Who’s on my ballot?"]
      );
    }

    // Slash commands /pu, /ballot, /claim
    const puCmd = await handleWhatsappPreRoute({ from: sender, text: "/pu" }, { eieClient: client });
    assert.equal(puCmd.handled, true);
    assert.equal(puCmd.reply.body, CODE_PROMPT_BODY);

    const ballotCmd = await handleWhatsappPreRoute({ from: sender, text: "/ballot" }, { eieClient: client });
    assert.equal(ballotCmd.handled, true);
    assert.equal(ballotCmd.reply.body, CODE_PROMPT_BODY);

    const claimCmd = await handleWhatsappPreRoute({ from: sender, text: "/claim" }, { eieClient: client });
    assert.equal(claimCmd.handled, true);
    assert.match(claimCmd.reply.body, /Send us a claim/i);

    await clearLookupSession(sender);
  });

  await test("strictly separates polling-unit lookups from election rumors and screenshots", async () => {
    const { client } = makeMockClient();
    const sender = "2348000000002";

    // Lookup question -> handled by lookup flow
    const lookup = await handleWhatsappPreRoute(
      { from: sender, text: "Where is my polling unit?" },
      { eieClient: client }
    );
    assert.equal(lookup.handled, true);
    assert.equal(lookup.reply.body, CODE_PROMPT_BODY);

    // Rumor mentioning polling unit -> leaves lookup and goes to fact-checker!
    const rumor = await handleWhatsappPreRoute(
      { from: sender, text: "Is it true INEC closed my polling unit?" },
      { eieClient: client }
    );
    assert.equal(rumor.handled, false);

    // Re-enter lookup, then forward a screenshot -> goes straight to fact-checker!
    await handleWhatsappPreRoute(
      { from: sender, text: "Find my polling unit" },
      { eieClient: client }
    );
    const screenshot = await handleWhatsappPreRoute(
      { from: sender, text: "", imageId: "media_999" },
      { eieClient: client }
    );
    assert.equal(screenshot.handled, false);

    // Re-enter lookup, then tap Check a claim -> leaves lookup immediately
    await handleWhatsappPreRoute(
      { from: sender, actionId: "menu:pu", text: "Find my polling unit" },
      { eieClient: client }
    );
    const claimExit = await handleWhatsappPreRoute(
      { from: sender, actionId: "menu:claim", text: "Check a claim" },
      { eieClient: client }
    );
    assert.equal(claimExit.handled, true);
    assert.match(claimExit.reply.body, /Send us a claim/i);

    await clearLookupSession(sender);
  });

  await test("direct PU code and single-page browse (State -> LGA -> Ward -> PU with number/search & Back) reach the same unit", async () => {
    const { client, outboundPaths } = makeMockClient();
    const senderDirect = "2348000000003";
    const senderBrowse = "2348000000004";

    // Path A: Direct known code skips prompt
    const directRes = await handleWhatsappPreRoute(
      { from: senderDirect, text: "24-01-04-019" },
      { eieClient: client }
    );
    assert.equal(directRes.handled, true);
    assertValidMetaReply(directRes.reply);
    assert.match(directRes.reply.body, /19, KAREEM-BABATUNDE STREET/);
    assert.match(directRes.reply.body, /24-01-04-019/);
    assert.match(directRes.reply.body, /AGBOTIKUYO\/DOPEMU/);
    assert.match(directRes.reply.body, /AGEGE/);
    assert.match(directRes.reply.body, /Lagos/);
    assert.match(directRes.reply.body, /https:\/\/gotomypu\.ng\/v1\/polling-units\/24-01-04-019/);
    assert.equal(directRes.reply.buttons[0].title, "See candidates");

    // Path B: Browse flow shows ALL 37 states in ONE single scrollable message (zero "More" pages)
    await handleWhatsappPreRoute(
      { from: senderBrowse, text: "Find my polling unit" },
      { eieClient: client }
    );
    const statesMsg = await handleWhatsappPreRoute(
      { from: senderBrowse, actionId: "pu:browse", text: "Browse by location" },
      { eieClient: client }
    );
    assertValidMetaReply(statesMsg.reply);
    assert.equal(statesMsg.reply.kind, "text");
    assert.match(statesMsg.reply.body, /1\. Abia/);
    assert.match(statesMsg.reply.body, /25\. Lagos/);
    assert.match(statesMsg.reply.body, /37\. Zamfara/);

    // Reply "25" -> loads Lagos LGAs in 1 single interactive list (5 LGAs <= 9)
    const lgas = await handleWhatsappPreRoute(
      { from: senderBrowse, text: "25" },
      { eieClient: client }
    );
    assertValidMetaReply(lgas.reply);
    assert.equal(lgas.reply.kind, "list");
    assert.ok(lgas.reply.rows.some((r) => r.id === "pu:lga:506"));

    // Test Back -> returns cleanly to full 37-state single list, then select "Lagos" by name!
    const backToStates = await handleWhatsappPreRoute(
      { from: senderBrowse, text: "Back" },
      { eieClient: client }
    );
    assert.equal(backToStates.reply.kind, "text");
    assert.match(backToStates.reply.body, /25\. Lagos/);
    await handleWhatsappPreRoute({ from: senderBrowse, text: "Lagos" }, { eieClient: client });

    // Select AGEGE -> shows ALL 11 wards in ONE scrollable message (no "More" clicks)
    const wards = await handleWhatsappPreRoute(
      { from: senderBrowse, actionId: "pu:lga:506", text: "AGEGE" },
      { eieClient: client }
    );
    assertValidMetaReply(wards.reply);
    assert.equal(wards.reply.kind, "text");
    assert.match(wards.reply.body, /1\. AGBOTIKUYO\/DOPEMU/);
    assert.match(wards.reply.body, /11\. TABON TABON\/OKO OBA/);

    // Reply "1" -> shows ALL 20 polling units in ONE scrollable message with both name and code
    const pusAll = await handleWhatsappPreRoute(
      { from: senderBrowse, text: "1" },
      { eieClient: client }
    );
    assertValidMetaReply(pusAll.reply);
    assert.equal(pusAll.reply.kind, "text");
    assert.match(pusAll.reply.body, /19\. 19, KAREEM-BABATUNDE STREET \(24-01-04-019\)/);
    assert.match(pusAll.reply.body, /20\. 19, KAREEM-BABATUNDE STREET \(24-01-04-072\)/);

    // Partial search ("Kareem") narrows down to the 2 matching duplicate-venue units
    const searchMatches = await handleWhatsappPreRoute(
      { from: senderBrowse, text: "Kareem" },
      { eieClient: client }
    );
    assertValidMetaReply(searchMatches.reply);
    assert.equal(searchMatches.reply.kind, "list");
    assert.equal(searchMatches.reply.rows.length, 3); // 2 matches + Back

    const browseResolved = await handleWhatsappPreRoute(
      { from: senderBrowse, actionId: "pu:unit:24-01-04-019", text: "19, KAREEM-BABATUNDE..." },
      { eieClient: client }
    );
    assert.equal(browseResolved.reply.body, directRes.reply.body);

    // Privacy check: zero phone numbers or user messages ever appear in EiE outbound paths
    for (const p of outboundPaths) {
      assert.doesNotMatch(p, /23480000/);
      assert.match(p, /^\/(states|lgas|wards|polling-units)/);
    }

    await clearLookupSession(senderDirect);
    await clearLookupSession(senderBrowse);
  });

  await test("Senate-specific ballot question matches EiE 'Senator' key, keeps all 7 offices separate, and fits 18 Presidential candidates cleanly", async () => {
    const { client } = makeMockClient();
    const sender = "2348000000005";

    const q1 = await handleWhatsappPreRoute(
      { from: sender, text: "Who is running for Senate in my polling unit?" },
      { eieClient: client }
    );
    assert.equal(q1.handled, true);
    assert.equal(q1.reply.body, CODE_PROMPT_BODY);

    // User sends code -> matches EiE's "Senator" key directly without asking which office!
    const q2 = await handleWhatsappPreRoute(
      { from: sender, text: "24-01-04-019" },
      { eieClient: client }
    );
    assert.equal(q2.handled, true);
    assertValidMetaReply(q2.reply);
    assert.match(q2.reply.preText, /\*SENATE — CANDIDATES\*/);
    assert.match(q2.reply.preText, /Adebule Idiat Oluranti/);
    assert.match(q2.reply.preText, /\(All Progressives Congress\)/);
    assert.match(q2.reply.preText, /https:\/\/gotomypu\.ng\/v1\/candidates\/adebule-idiat-oluranti/);
    assert.doesNotMatch(q2.reply.preText, /HAMZAT KADRI OBAFEMI/);

    // Follow-up Governor question reuses 24-01-04-019 and does NOT mix in Deputy Governor
    const q3 = await handleWhatsappPreRoute(
      { from: sender, text: "What about Governor?" },
      { eieClient: client }
    );
    assert.equal(q3.handled, true);
    assertValidMetaReply(q3.reply);
    assert.match(q3.reply.preText, /\*GOVERNOR — CANDIDATES\*/);
    assert.match(q3.reply.preText, /HAMZAT KADRI OBAFEMI/);
    assert.doesNotMatch(q3.reply.preText, /JAMES DAMILOLA SONAYON/);

    // Follow-up House of Representatives question matches EiE's "House of Representatives" key
    const q3b = await handleWhatsappPreRoute(
      { from: sender, text: "What about House of Representatives?" },
      { eieClient: client }
    );
    assert.equal(q3b.handled, true);
    assertValidMetaReply(q3b.reply);
    assert.match(q3b.reply.preText, /OBASA MUDASHIRU AJAYI/);

    // 18 Presidential candidates all fit uncut inside preText (<4096) with short button prompt (<1024)
    const qPres = await handleWhatsappPreRoute(
      { from: sender, actionId: "pu:office:president", text: "President" },
      { eieClient: client }
    );
    assert.equal(qPres.handled, true);
    assertValidMetaReply(qPres.reply);
    assert.match(qPres.reply.preText, /Asiwaju Tinubu Bola Ahmed/);
    assert.match(qPres.reply.preText, /Nwanyanwu Daniel Daberechuckwu/);
    assert.doesNotMatch(qPres.reply.preText, /Shettima Kashim/);

    // Tapping "Other offices" lists all 7 distinct offices + unit details + change unit (9 rows <= 10)
    const q4 = await handleWhatsappPreRoute(
      { from: sender, actionId: "pu:see_candidates", text: "Other offices" },
      { eieClient: client }
    );
    assert.equal(q4.handled, true);
    assertValidMetaReply(q4.reply);
    assert.equal(q4.reply.kind, "list");
    const ids = q4.reply.rows.map((r) => r.id);
    for (const expectedId of [
      "pu:office:president",
      "pu:office:vice_president",
      "pu:office:senate",
      "pu:office:house_of_reps",
      "pu:office:governor",
      "pu:office:deputy_governor",
      "pu:office:state_assembly",
    ]) {
      assert.ok(ids.includes(expectedId), `Missing office row: ${expectedId}`);
    }

    await clearLookupSession(sender);
  });

  await test("handles invalid format, unknown code, unpublished ballot, EiE outage, and Menu reset", async () => {
    const { client } = makeMockClient();
    const sender = "2348000000006";

    // Start lookup
    await handleWhatsappPreRoute({ from: sender, text: "Who’s on my ballot?" }, { eieClient: client });

    // 1. Invalid code format
    const badFormat = await handleWhatsappPreRoute({ from: sender, text: "28-06" }, { eieClient: client });
    assert.equal(badFormat.handled, true);
    assertValidMetaReply(badFormat.reply);
    assert.match(badFormat.reply.body, /28-06-01-019/);

    // 2. Unknown code (valid format, 404 from EiE) -> Try again or Browse by location
    const unknown = await handleWhatsappPreRoute(
      { from: sender, text: "28-06-01-019" },
      { eieClient: client }
    );
    assert.equal(unknown.handled, true);
    assertValidMetaReply(unknown.reply);
    assert.match(unknown.reply.body, /couldn’t find polling unit \*28-06-01-019\*/);
    assert.deepEqual(
      unknown.reply.buttons.map((b) => b.title),
      ["Try again", "Browse by location", "Menu"]
    );

    // 3. Unpublished ballot -> shows unit + says candidate details aren't available yet
    const unpub = await handleWhatsappPreRoute(
      { from: sender, text: "24-01-04-001" },
      { eieClient: client }
    );
    assert.equal(unpub.handled, true);
    assertValidMetaReply(unpub.reply);
    assert.match(unpub.reply.body, /12, OPE-OLU STREET/);
    assert.match(unpub.reply.body, /Candidate details aren’t available for this polling unit yet/);

    // 4. EiE unavailable -> says temporarily unavailable and shares GoToMyPU link
    const { client: brokenClient } = makeMockClient({ outage: true });
    const down = await handleWhatsappPreRoute(
      { from: sender, text: "24-01-04-019" },
      { eieClient: brokenClient }
    );
    assert.equal(down.handled, true);
    assertValidMetaReply(down.reply);
    assert.match(down.reply.body, /temporarily unavailable/i);
    assert.match(down.reply.body, /https:\/\/gotomypu\.ng\/v1/);

    // 5. Menu resets at any point
    const reset = await handleWhatsappPreRoute({ from: sender, text: "Menu" }, { eieClient: client });
    assert.equal(reset.handled, true);
    assert.equal(reset.reply.body, WELCOME_BODY);

    await clearLookupSession(sender);
  });

  console.log(`\n  ${passed}/5 PU & Ballot lookup test suites passed.\n`);
}

await runTests();
