/**
 * SERVER (Google Apps Script). Lives in Apps Script ONLY.
 * NEVER put this file, an answer key, keywords, or template IDs in the public repo.
 *
 * Script Properties (Project Settings > Script properties):
 *   SHEET_ID          Google Sheet ID (tab "Completions"; header is created automatically)
 *   ALLOWED_DOMAINS   comma-separated, e.g. yourcompany.com   (empty = skip domain check)
 *   USE_ROSTER        "true" to require emails listed in column A of tab "Roster"
 *   TPL_HIPAA         Google Slides template file ID for the HIPAA certificate
 *   TPL_BLOODBORNE    Google Slides template file ID for the Bloodborne Pathogen certificate
 * Templates use the placeholders {{NAME}}, {{DATE}}.
 */

var COOLDOWN_SECONDS = 180;   // wait after a failed attempt (per email + training)
var SHEET_TAB = "Completions";
var HEADER = ["Timestamp", "Name", "Email", "Training", "Score", "Total", "Result", "Emailed", "EmailKey"];
const USE_ROSTER = false;
const SHEET_ID = "";
const TPL_HIPAA = "";
const TPL_BLOODBORNE = "";
const MANAGER_EMAIL = "email@email.com";

// Keys are listed in the SAME ORDER as each training's questions.json.
// mc   -> answer is the original letter.
// open -> groups: every group needs at least one matching term (or set need: N for "N of the groups").
//         A term matches at the START of a word ("encrypt" matches "encrypted").
//         End a term with $ to require a whole word ("it$" will not match "item").
//         none: terms that make an answer fail. minWords/maxWords limit keyword stuffing.
var TRAININGS = {
  "hipaa": {
    name: "HIPAA Privacy",
    templateProp: "TPL_HIPAA",
    requiresPdf: false,
    questions: [
      { type: "mc", answer: "A" },
      { type: "mc", answer: "B" },
      { type: "mc", answer: "C" },
      { type: "mc", answer: "C" },
      { type: "mc", answer: "B" }
    ]
  },
  "bloodborne-awareness": {
    name: "Bloodborne Pathogen Awareness",
    templateProp: "TPL_BLOODBORNE",
    requiresPdf: true,
    questions: [
      // Q1: 29 CFR 1910.1030 (The Bloodborne Pathogens Standard)
      {
        type: "open",
        minWords: 2,
        maxWords: 120,
        groups: [
          ["1910", "1030", "cfr", "osha", "bloodborne", "pathogen"]
        ]
      },
      // Q2: No, transmission requires an entry route such as a sharps injury or
      //     contact with mucous membranes and non-intact skin
      {
        type: "open",
        minWords: 4,
        maxWords: 150,
        groups: [
          ["no$", "not$", "cannot", "can t", "doesn t", "does not", "unlikely"],
          ["entry", "sharp", "needle", "mucous", "membrane", "eye", "eyes", "mouth", "broken", "non intact", "nonintact", "cut", "wound", "skin", "exposure", "contact"]
        ]
      },
      // Q3: Treating all human blood and certain bodily fluids as if they are
      //     infectious for bloodborne pathogens
      {
        type: "open",
        minWords: 4,
        maxWords: 150,
        groups: [
          ["all", "every", "treat", "treating", "assume", "assuming"],
          ["blood", "fluid", "infectious", "infect", "pathogen", "contagious"]
        ]
      },
      // Q4: The employer
      {
        type: "open",
        minWords: 2,
        maxWords: 100,
        groups: [
          ["employ", "company", "organization", "management", "facility"]
        ]
      },
      // Q5: Wash the exposed area thoroughly with soap and water (or flush mucous
      //     membranes/eyes with water) before reporting to a supervisor for medical evaluation
      {
        type: "open",
        minWords: 5,
        maxWords: 180,
        groups: [
          ["wash", "flush", "rinse", "soap", "water"],
          ["report", "supervisor", "manager", "medical", "evaluat", "health", "care"]
        ]
      }
    ]
  }
};

// function doPost(e) {
//   var out, lock = LockService.getScriptLock();
//   try {
//     lock.waitLock(20000);
//     out = handle_(JSON.parse(e.postData.contents));
//   } catch (err) {
//     console.error("doPost failed: " + (err && err.message ? err.message : String(err)));
//     out = { error: "server_error" };   // never leak details to the client
//   } finally {
//     try { lock.releaseLock(); } catch (x) {}
//   }
//   return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
// }
function doPost(e) {
  var out, lock = null, stage = "starting";
  try {
    stage = "acquiring script lock";
    lock = LockService.getScriptLock();
    stage = "waiting for script lock";
    lock.waitLock(20000);
    stage = "parsing request";
    var body = JSON.parse(e.postData.contents);
    stage = "handling request";
    out = handle_(body);
  } catch (err) {
    console.error("doPost failed during " + stage + ": " + (err && err.stack ? err.stack : String(err)));
    out = { error: "server_error" };   // never leak details to the client
  } finally {
    if (lock) { try { lock.releaseLock(); } catch (x) {} }
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}


function handle_(b) {
  var props = PropertiesService.getScriptProperties();
  if (!b || typeof b !== "object" || b.attested !== true) return { error: "invalid_request" };

  var slug = String(b.training || "");
  if (slug === "bloodborne") slug = "bloodborne-awareness";
  if (!Object.prototype.hasOwnProperty.call(TRAININGS, slug)) return { error: "unknown_training" };
  var t = TRAININGS[slug];

  if (t.requiresPdf === true && b.pdfCompleted !== true) return { error: "invalid_request" };

  // Repeat ALL validation here: the browser checks are only a convenience.
  var name = clean_(b.name, 80), email = String(b.email || "").trim().toLowerCase().slice(0, 120);
  if (name.length < 2 || !/^[a-z0-9._%+\-]+@[a-z0-9\-]+(\.[a-z0-9\-]+)*\.[a-z]{2,}$/.test(email)) return { error: "invalid_request" };
  // var domains = String(props.getProperty("ALLOWED_DOMAINS") || "").toLowerCase().split(",").map(function (d) { return d.trim(); }).filter(Boolean);
  // if (domains.length && domains.indexOf(email.split("@")[1]) === -1) return { error: "invalid_request" };

  var answers = b.answers;
  if (!Array.isArray(answers) || answers.length !== t.questions.length) return { error: "invalid_request" };
  for (var i = 0; i < answers.length; i++) {
    var q = t.questions[i], a = answers[i];
    if (typeof a !== "string") return { error: "invalid_request" };
    if (q.type === "mc" ? !/^[A-D]$/.test(a) : a.length > 500) return { error: "invalid_request" };
  }

  // Limits are keyed on a normalized email so "Name+1@x.com" cannot dodge them.
  var key = emailKey_(email);
  if (props.getProperty("USE_ROSTER") === "true" && !onRoster_(props, key)) return { error: "not_authorized" };

  var sheet = sheet_(props), rows = sheet.getDataRange().getValues().slice(1);
  var tz = Session.getScriptTimeZone(), today = Utilities.formatDate(new Date(), tz, "yyyy-MM-dd");

  // Daily email rules: one certificate per training per day, and a total cap equal
  // to the number of trainings (so adding a training raises the cap automatically).
  var sentToday = rows.filter(function (r) {
    return r[8] === key && r[7] === "yes" && Utilities.formatDate(new Date(r[0]), tz, "yyyy-MM-dd") === today;
  });
  if (sentToday.some(function (r) { return r[3] === slug; })) return { error: "already_certified" };
  if (sentToday.length >= Object.keys(TRAININGS).length) return { error: "daily_limit" };

  // Cooldown after a failed attempt, per email + training.
  for (var k = rows.length - 1; k >= 0; k--) {
    if (rows[k][8] === key && rows[k][3] === slug) {
      var wait = COOLDOWN_SECONDS - Math.floor((Date.now() - new Date(rows[k][0]).getTime()) / 1000);
      if (rows[k][6] === "FAIL" && wait > 0) return { error: "cooldown", waitSeconds: wait };
      break;
    }
  }

  var score = grade_(t, answers), total = t.questions.length, passed = score === total, emailed = false;
  if (passed) emailed = sendCertificate_(props, t, name, email, tz);
  sheet.appendRow([new Date(), cell_(name), cell_(email), slug, score, total,
                   passed ? "PASS" : "FAIL", emailed ? "yes" : "no", key]);
  return passed ? { passed: true, emailed: emailed } : { passed: false, score: score, total: total };
}

function grade_(t, answers) {
  var score = 0;
  t.questions.forEach(function (q, i) {
    if (q.type === "mc" ? answers[i] === q.answer : openOk_(q, answers[i])) score++;
  });
  return score;
}

function openOk_(q, text) {
  var n = norm_(text), words = n ? n.split(" ").length : 0;
  if (words < (q.minWords || 3) || words > (q.maxWords || 150)) return false;
  if ((q.none || []).some(function (term) { return hasTerm_(n, term); })) return false;
  var hit = q.groups.filter(function (g) { return g.some(function (term) { return hasTerm_(n, term); }); }).length;
  return hit >= (q.need || q.groups.length);
}
function norm_(s) { return String(s).toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim(); }
function hasTerm_(text, term) {
  var whole = term.slice(-1) === "$";
  var t = norm_(whole ? term.slice(0, -1) : term);
  return !!t && new RegExp("\\b" + t + (whole ? "\\b" : "")).test(text);
}

function sendCertificate_(props, t, name, email, tz) {
  var tpl = props.getProperty(t.templateProp), copy = null;
  if (!tpl || MailApp.getRemainingDailyQuota() < 1) return false;
  try {
    copy = DriveApp.getFileById(tpl).makeCopy("tmp-" + Utilities.getUuid());
    var pres = SlidesApp.openById(copy.getId());
    pres.replaceAllText("{{NAME}}", name);
    pres.replaceAllText("{{DATE}}", Utilities.formatDate(new Date(), tz, "MMMM d, yyyy"));
    pres.saveAndClose();
    var pdf = copy.getAs(MimeType.PDF).setName("Certificate - " + t.name + ".pdf");
    MailApp.sendEmail({
      to: email,
      cc: MANAGER_EMAIL,
      subject: "Your " + t.name + " training certificate",
      body: "Congratulations, " + name + ". Your " + t.name + " certificate is attached.",
      attachments: [pdf]
    });
    return true;
  } catch (err) {
    return false;
  } finally {
    if (copy) { try { copy.setTrashed(true); } catch (x) {} }
  }
}

function sheet_(props) {
  var sheetId = props.getProperty("SHEET_ID");
  if (!sheetId) throw new Error("Missing Script Property: SHEET_ID");
  var ss = SpreadsheetApp.openById(sheetId);
  var sh = ss.getSheetByName(SHEET_TAB) || ss.insertSheet(SHEET_TAB);
  if (sh.getLastRow() === 0) sh.appendRow(HEADER);
  return sh;
}
function onRoster_(props, key) {
  var sh = SpreadsheetApp.openById(props.getProperty("SHEET_ID")).getSheetByName("Roster");
  if (!sh) return false;
  return sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 1).getValues()
           .some(function (r) { return emailKey_(String(r[0]).toLowerCase().trim()) === key; });
}
function emailKey_(e) { return e.replace(/\+[^@]*@/, "@"); }
function clean_(s, max) { return String(s || "").replace(/[\u0000-\u001F\u007F<>]/g, "").trim().slice(0, max); }
// Stop spreadsheet formula injection: a leading = + - @ would be run as a formula.
function cell_(v) { return /^[=+\-@\t\r]/.test(v) ? "'" + v : v; }

// function debugCertificateEmail() {
//   const testEmail = Session.getActiveUser().getEmail();
//   const lastSent = Number(PropertiesService.getScriptProperties().getProperty("sent_" + testEmail) || 0);
//   Logger.log("lastSent: " + lastSent + " | now - lastSent: " + (Date.now() - lastSent));
//   Logger.log("Remaining email quota: " + MailApp.getRemainingDailyQuota());
//   Logger.log("MANAGER_EMAIL: " + MANAGER_EMAIL);

//   const pdf = makeCertificatePdf("Test User");
//   Logger.log("PDF created: " + pdf.getName() + " (" + pdf.getBytes().length + " bytes)");

//   MailApp.sendEmail({
//     to: testEmail,
//     cc: MANAGER_EMAIL,
//     subject: "Test HIPAA Certificate",
//     body: "Test body",
//     attachments: [pdf]
//   });
//   Logger.log("Email sent successfully!");
// }