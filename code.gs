/**
 * SERVER (Google Apps Script). Lives in Apps Script ONLY.
 * NEVER put this file, an answer key, keywords, or template IDs in the public repo.
 *
 * Script Properties (Project Settings > Script properties):
 *   SHEET_ID          Google Sheet ID (tab "Completions"; header is created automatically)
 *   ALLOWED_DOMAINS   comma-separated, e.g. yourcompany.com   (empty = skip domain check)
 *   USE_ROSTER        "true" to require emails listed in column A of tab "Roster"
 *   TPL_CERT         Google Slides ID for the shared certificate template
 *   TPL_HIPAA        Legacy HIPAA certificate template ID (fallback)
 *   TPL_BLOODBORNE   Legacy Bloodborne certificate template ID (fallback)
 *   ADMIN_EMAILS     comma-separated Workspace accounts allowed to manage courses
 *   MANAGER_EMAIL     optional address copied on certificate emails
 * The shared template uses {{NAME}}, {{TRAINING}}, and {{DATE}}.
 */

var COOLDOWN_SECONDS = 180;   // wait after a failed attempt (per email + training)
var SHEET_TAB = "Completions";
var HEADER = ["Timestamp", "Name", "Email", "Training", "Score", "Total", "Result", "Emailed", "EmailKey", "SubmissionId", "EmailError", "EmailAttempts", "EmailUpdatedAt"];
var COURSES_TAB = "Courses";
var COURSES_HEADER = ["Slug", "Name", "Description", "Published", "SlidesFileId", "ResourceFileId", "SlideSeconds", "ResourceSeconds", "CertificateTemplateId", "QuestionsJson", "UpdatedAt", "SlideImagesJson", "ResourceUrl", "DeclinationRequired"];
var DAILY_STATS_TAB = "DailyStats";
var DAILY_STATS_HEADER = ["Day", "Training", "Attempts", "Passes", "Fails"];
const USE_ROSTER = false;
const SHEET_ID = "";
const TPL_CERT = "";

function doGet() {
  if (!isAdmin_()) {
    return HtmlService.createHtmlOutput("Admin access is not available for this account.");
  }
  return HtmlService.createHtmlOutputFromFile("Admin")
    .setTitle("Training admin")
    .addMetaTag("viewport", "width=device-width, initial-scale=1");
}

function certificateTemplateId_(props, training) {
  return props.getProperty("TPL_CERT") || TPL_CERT ||
    (training && training.templateId) ||
    (training && training.templateProp ? props.getProperty(training.templateProp) : "");
}

// Keys are listed in the SAME ORDER as each training's questions.json.
// mc   -> answer is the original letter.
// open -> groups: every group needs at least one matching term (or set need: N for "N of the groups").
//         A term matches at the START of a word ("encrypt" matches "encrypted").
//         End a term with $ to require a whole word ("it$" will not match "item").
//         none: terms that make an answer fail. minWords/maxWords limit keyword stuffing.
var TRAININGS = {
  "hipaa": {
    name: "HIPAA Privacy",
    templateProp: "TPL_CERT",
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
    templateProp: "TPL_CERT",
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

var LEGACY_COURSE_CONTENT = {
  hipaa: {
    name: "HIPAA Privacy",
    description: "HIPAA privacy and security practices.",
    questions: [
      { question: "IDENTIFYING PROTECTED HEALTH INFORMATION: Which of the following is considered PHI under HIPAA?", choices: [
        { id: "A", text: "A patient's name and medical diagnosis." }, { id: "B", text: "De-identified aggregate health data." },
        { id: "C", text: "A physician's public office address." }, { id: "D", text: "An anonymous patient satisfaction survey." }
      ]},
      { question: "MAINTAINING WORKPLACE SAFETY: What is the correct action to take when stepping away from your work computer station?", choices: [
        { id: "A", text: "Leave the screen on for quick access." }, { id: "B", text: "Lock the screen or log off immediately." },
        { id: "C", text: "Turn off the monitor only." }, { id: "D", text: "Ask a coworker to watch it." }
      ]},
      { question: "UNDERSTANDING DISCLOSURES: Under the Privacy Rule, for which of the following purposes can PHI be disclosed WITHOUT explicit patient authorization?", choices: [
        { id: "A", text: "Marketing purposes." }, { id: "B", text: "Selling PHI to a third party." },
        { id: "C", text: "Treatment, Payment, and Health Care Operations (TPO)." }, { id: "D", text: "Sharing with the patient's employer." }
      ]},
      { question: "RESPONDING TO A DATA BREACH: What is the first step you should take if you suspect a HIPAA data breach has occurred?", choices: [
        { id: "A", text: "Investigate the breach yourself." }, { id: "B", text: "Wait to see if any harm occurs." },
        { id: "C", text: "Report it immediately to your organization's Privacy/Security Officer." }, { id: "D", text: "Delete the compromised files." }
      ]},
      { question: "CONSEQUENCES OF NON-COMPLIANCE: Which federal agency is primarily responsible for enforcing the HIPAA Privacy and Security Rules?", choices: [
        { id: "A", text: "Food and Drug Administration (FDA)." }, { id: "B", text: "Office for Civil Rights (OCR)." },
        { id: "C", text: "Centers for Disease Control and Prevention (CDC)." }, { id: "D", text: "Federal Bureau of Investigation (FBI)." }
      ]}
    ]
  },
  "bloodborne-awareness": {
    name: "Bloodborne Pathogen Awareness",
    description: "Bloodborne pathogen awareness, exposure control, and required declination form.",
    questions: [
      "Which OSHA standard regulates occupational exposure to infectious disease?",
      "Can bloodborne pathogens be transmitted through casual contact like shaking hands?",
      "What is the core concept of Universal Precautions?",
      "Who is responsible for providing Protective Equipment?",
      "What is the immediate first step an employee must take if they experience a blood or fluid splash?"
    ]
  }
};

function doPost(e) {
  var out, stage = "starting";
  try {
    stage = "parsing request";
    var body = JSON.parse(e.postData.contents);
    stage = "handling request";
    out = handle_(body);
  } catch (err) {
    console.error("doPost failed during " + stage + ": " + (err && err.stack ? err.stack : String(err)));
    out = { error: "server_error" };   // never leak details to the client
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}


function handle_(b) {
  if (b && b.action === "list_trainings") return listPublishedCourses_();
  if (b && b.action === "get_training") return getPublishedCourse_(String(b.training || ""));

  var props = PropertiesService.getScriptProperties();
  if (!b || typeof b !== "object" || b.attested !== true) return { error: "invalid_request" };

  var slug = String(b.training || "");
  if (slug === "bloodborne") slug = "bloodborne-awareness";
  var t;
  if (b.managed === true) {
    ensureLegacyCourses_();
    t = publishedCourseForGrading_(slug);
  } else {
    t = Object.prototype.hasOwnProperty.call(TRAININGS, slug) ? TRAININGS[slug] : null;
  }
  if (!t) return { error: "unknown_training" };

  if ((t.requiresPdf === true || t.resourceFileId) && b.pdfCompleted !== true) return { error: "invalid_request" };
  if (t.requiresDeclination === true && b.declinationCompleted !== true) return { error: "invalid_request" };

  // Repeat ALL validation here: the browser checks are only a convenience.
  var name = clean_(b.name, 80), email = String(b.email || "").trim().toLowerCase().slice(0, 120);
  if (name.length < 2 || !/^[a-z0-9._%+\-]+@[a-z0-9\-]+(\.[a-z0-9\-]+)*\.[a-z]{2,}$/.test(email)) return { error: "invalid_request" };
  var domains = String(props.getProperty("ALLOWED_DOMAINS") || "").toLowerCase().split(",")
    .map(function (domain) { return domain.trim(); }).filter(Boolean);
  if (domains.length && domains.indexOf(email.split("@")[1]) === -1) return { error: "not_authorized" };

  var answers = b.answers;
  if (!Array.isArray(answers) || answers.length !== t.questions.length) return { error: "invalid_request" };
  for (var i = 0; i < answers.length; i++) {
    var q = t.questions[i], a = answers[i];
    if (typeof a !== "string") return { error: "invalid_request" };
    if (q.type === "mc" ? !/^[A-F]$/.test(a) : a.length > 500) return { error: "invalid_request" };
  }

  // Limits are keyed on a normalized email so "Name+1@x.com" cannot dodge them.
  var key = emailKey_(email);
  if (props.getProperty("USE_ROSTER") === "true" && !onRoster_(props, key)) return { error: "not_authorized" };

  var tz = Session.getScriptTimeZone(), score = grade_(t, answers), total = t.questions.length;
  var passed = score === total;
  var reservation = withScriptLock_(function () {
    var sheet = sheet_(props);
    var today = Utilities.formatDate(new Date(), tz, "yyyy-MM-dd");
    var todaysRows = todaysCompletionRows_(sheet, tz, today);
    var passedToday = todaysRows.filter(function (row) {
      return row[8] === key && row[6] === "PASS";
    });
    if (passedToday.some(function (row) { return row[3] === slug; })) return { error: "already_certified" };
    if (passedToday.length >= trainingCount_()) return { error: "daily_limit" };

    var wait = recentCooldownSeconds_(key, slug, todaysRows, tz, today);
    if (wait > 0) return { error: "cooldown", waitSeconds: wait };

    var timestamp = new Date(), submissionId = Utilities.getUuid();
    sheet.appendRow([
      timestamp, cell_(name), cell_(email), slug, score, total,
      passed ? "PASS" : "FAIL", passed ? "sending" : "", key,
      submissionId, "", passed ? 1 : 0, passed ? timestamp : ""
    ]);
    var rowNumber = sheet.getLastRow();
    recordDailyAttempt_(timestamp, slug, passed, tz);
    if (!passed) setCooldown_(key, slug);
    return { passed: passed, rowNumber: rowNumber, submissionId: submissionId, timestamp: timestamp };
  });
  if (reservation.error) return reservation;
  if (!passed) return { passed: false, score: score, total: total };

  var delivery = sendCertificate_(props, t, name, email, tz, reservation.timestamp);
  updateDeliveryStatus_(props, reservation.rowNumber, reservation.submissionId, delivery);
  return { passed: true, emailed: delivery.sent };
}

function todaysCompletionRows_(sheet, tz, today) {
  var rows = [], lastRow = sheet.getLastRow(), lastColumn = HEADER.length;
  for (var end = lastRow; end >= 2;) {
    var start = Math.max(2, end - 249);
    var batch = sheet.getRange(start, 1, end - start + 1, lastColumn).getValues();
    for (var i = batch.length - 1; i >= 0; i--) {
      var value = batch[i][0];
      if (!value) continue;
      var day = Utilities.formatDate(new Date(value), tz, "yyyy-MM-dd");
      if (day !== today) return rows;
      rows.push(batch[i]);
    }
    end = start - 1;
  }
  return rows;
}

function recentCooldownSeconds_(emailKey, slug, todaysRows, tz, today) {
  var cache = CacheService.getScriptCache(), cacheKey = cooldownCacheKey_(emailKey, slug);
  var expiresAt = Number(cache.get(cacheKey) || 0);
  var wait = Math.ceil((expiresAt - Date.now()) / 1000);
  if (wait > 0) return wait;
  for (var i = 0; i < todaysRows.length; i++) {
    var row = todaysRows[i];
    if (row[8] !== emailKey || row[3] !== slug || row[6] !== "FAIL") continue;
    wait = COOLDOWN_SECONDS - Math.floor((Date.now() - new Date(row[0]).getTime()) / 1000);
    if (wait > 0) {
      cache.put(cacheKey, String(Date.now() + wait * 1000), wait);
      return wait;
    }
    break;
  }
  return 0;
}

function setCooldown_(emailKey, slug) {
  CacheService.getScriptCache().put(
    cooldownCacheKey_(emailKey, slug),
    String(Date.now() + COOLDOWN_SECONDS * 1000),
    COOLDOWN_SECONDS
  );
}

function cooldownCacheKey_(emailKey, slug) {
  var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, emailKey + ":" + slug);
  return "cooldown_" + Utilities.base64EncodeWebSafe(digest).replace(/=+$/, "");
}

function recordDailyAttempt_(timestamp, slug, passed, tz) {
  var day = Utilities.formatDate(timestamp, tz, "yyyy-MM-dd");
  var sheet = dailyStatsSheet_(), rows = sheet.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (rows[i][0] === day && rows[i][1] === slug) {
      sheet.getRange(i + 1, 3, 1, 3).setValues([[
        Number(rows[i][2] || 0) + 1,
        Number(rows[i][3] || 0) + (passed ? 1 : 0),
        Number(rows[i][4] || 0) + (passed ? 0 : 1)
      ]]);
      return;
    }
  }
  sheet.appendRow([day, slug, 1, passed ? 1 : 0, passed ? 0 : 1]);
}

function updateDeliveryStatus_(props, rowNumber, submissionId, delivery) {
  withScriptLock_(function () {
    var sheet = sheet_(props);
    var row = sheet.getRange(rowNumber, 1, 1, HEADER.length).getValues()[0];
    if (row[9] !== submissionId) throw new Error("Certificate log row changed before delivery status was saved.");
    sheet.getRange(rowNumber, 8).setValue(delivery.sent ? "yes" : "failed");
    sheet.getRange(rowNumber, 11).setValue(delivery.sent ? "" : clean_(delivery.error, 300));
    sheet.getRange(rowNumber, 13).setValue(new Date());
  });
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

function sendCertificate_(props, t, name, email, tz, completionTimestamp) {
  var tpl = certificateTemplateId_(props, t), copy = null;
  if (!tpl) return { sent: false, error: "TPL_CERT is not configured." };
  if (MailApp.getRemainingDailyQuota() < 1) return { sent: false, error: "Google Apps Script daily email quota is exhausted." };
  try {
    copy = DriveApp.getFileById(tpl).makeCopy("tmp-" + Utilities.getUuid());
    var pres = SlidesApp.openById(copy.getId());
    pres.replaceAllText("{{NAME}}", name);
    pres.replaceAllText("{{DATE}}", Utilities.formatDate(completionTimestamp || new Date(), tz, "MMMM d, yyyy"));
    pres.replaceAllText("{{TRAINING}}", t.name);
    pres.replaceAllText("{{TRAINING_NAME}}", t.name);
    pres.saveAndClose();
    var pdf = copy.getAs(MimeType.PDF).setName("Certificate - " + t.name + ".pdf");
    var message = {
      to: email,
      subject: "Your " + t.name + " training certificate",
      body: "Congratulations, " + name + ". Your " + t.name + " certificate is attached.",
      attachments: [pdf]
    };
    var managerEmail = props.getProperty("MANAGER_EMAIL");
    if (managerEmail) message.cc = managerEmail;
    MailApp.sendEmail(message);
    return { sent: true, error: "" };
  } catch (err) {
    console.error("Certificate delivery failed for training " + t.name + ": " + (err && err.stack ? err.stack : String(err)));
    return { sent: false, error: err && err.message ? err.message : "Certificate creation or email delivery failed." };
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
  else if (sh.getLastColumn() < HEADER.length) sh.getRange(1, 1, 1, HEADER.length).setValues([HEADER]);
  return sh;
}
function onRoster_(props, key) {
  var sh = SpreadsheetApp.openById(props.getProperty("SHEET_ID")).getSheetByName("Roster");
  if (!sh) return false;
  return sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 1).getValues()
           .some(function (r) { return emailKey_(String(r[0]).toLowerCase().trim()) === key; });
}
function dailyStatsSheet_() {
  var props = PropertiesService.getScriptProperties(), sheetId = props.getProperty("SHEET_ID");
  if (!sheetId) throw new Error("Missing Script Property: SHEET_ID");
  var ss = SpreadsheetApp.openById(sheetId);
  var sh = ss.getSheetByName(DAILY_STATS_TAB) || ss.insertSheet(DAILY_STATS_TAB);
  if (sh.getLastRow() === 0) sh.appendRow(DAILY_STATS_HEADER);
  return sh;
}
function emailKey_(e) { return e.replace(/\+[^@]*@/, "@"); }
function clean_(s, max) { return String(s || "").replace(/[\u0000-\u001F\u007F<>]/g, "").trim().slice(0, max); }
// Stop spreadsheet formula injection: a leading = + - @ would be run as a formula.
function cell_(v) { return /^[=+\-@\t\r]/.test(v) ? "'" + v : v; }

function isAdmin_() {
  var email = String(Session.getActiveUser().getEmail() || "").trim().toLowerCase();
  var admins = String(PropertiesService.getScriptProperties().getProperty("ADMIN_EMAILS") || "")
    .toLowerCase().split(",").map(function (value) { return value.trim(); }).filter(Boolean);
  return !!email && admins.indexOf(email) !== -1;
}

function adminListCourses() {
  requireAdmin_();
  ensureLegacyCourses_();
  return coursesSheet_().getDataRange().getValues().slice(1).filter(function (row) {
    return !!row[0];
  }).map(function (row) {
    return courseFromRow_(row);
  });
}

function adminDailyStats() {
  requireAdmin_();
  var rows = dailyStatsSheet_().getDataRange().getValues().slice(1);
  var courses = {}, managed = coursesSheet_().getDataRange().getValues();
  Object.keys(TRAININGS).forEach(function (slug) { courses[slug] = TRAININGS[slug].name; });
  managed.slice(1).forEach(function (row) { if (row[0]) courses[String(row[0])] = String(row[1]); });
  var cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 29);
  var cutoffDay = Utilities.formatDate(cutoff, Session.getScriptTimeZone(), "yyyy-MM-dd");
  return rows.filter(function (row) { return row[0] >= cutoffDay; }).reverse().map(function (row) {
    var attempts = Number(row[2]) || 0, passes = Number(row[3]) || 0, fails = Number(row[4]) || 0;
    return {
      day: String(row[0]), training: String(row[1]), trainingName: courses[row[1]] || String(row[1]),
      attempts: attempts, passes: passes, fails: fails,
      passRate: attempts ? Math.round((passes / attempts) * 100) : 0
    };
  });
}

function adminListFailedCertificates() {
  requireAdmin_();
  var sheet = sheet_(PropertiesService.getScriptProperties()), lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  var start = Math.max(2, lastRow - 499);
  var rows = sheet.getRange(start, 1, lastRow - start + 1, HEADER.length).getValues();
  var staleBefore = Date.now() - 10 * 60 * 1000;
  return rows.filter(function (row) {
    if (row[6] !== "PASS" || !row[9]) return false;
    if (row[7] === "failed") return true;
    return row[7] === "sending" && row[12] && new Date(row[12]).getTime() < staleBefore;
  }).reverse().map(function (row) {
    return {
      submissionId: String(row[9]), date: String(row[0]), name: String(row[1]),
      email: String(row[2]), training: String(row[3]), error: String(row[10] || "Previous email attempt did not finish."),
      attempts: Number(row[11]) || 0
    };
  });
}

function adminRetryCertificate(submissionId) {
  requireAdmin_();
  var props = PropertiesService.getScriptProperties();
  var pending = withScriptLock_(function () {
    var sheet = sheet_(props), rows = sheet.getDataRange().getValues();
    for (var i = 1; i < rows.length; i++) {
      var row = rows[i];
      if (String(row[9] || "") !== String(submissionId || "")) continue;
      if (row[6] !== "PASS") throw new Error("Only a passing attempt can receive a certificate.");
      var stale = row[7] === "sending" && row[12] && Date.now() - new Date(row[12]).getTime() > 10 * 60 * 1000;
      if (row[7] !== "failed" && row[7] !== "no" && !stale) {
        throw new Error(row[7] === "yes" ? "This certificate was already emailed." : "An email attempt is already in progress.");
      }
      var attempts = (Number(row[11]) || 0) + 1, updatedAt = new Date();
      sheet.getRange(i + 1, 8).setValue("sending");
      sheet.getRange(i + 1, 11).setValue("");
      sheet.getRange(i + 1, 12).setValue(attempts);
      sheet.getRange(i + 1, 13).setValue(updatedAt);
      return {
        rowNumber: i + 1, submissionId: String(row[9]), name: String(row[1]),
        email: String(row[2]), training: String(row[3]), timestamp: new Date(row[0])
      };
    }
    throw new Error("The completion record could not be found.");
  });
  var training = trainingForCertificate_(pending.training);
  var delivery = sendCertificate_(props, training, pending.name, pending.email, Session.getScriptTimeZone(), pending.timestamp);
  updateDeliveryStatus_(props, pending.rowNumber, pending.submissionId, delivery);
  return { sent: delivery.sent, error: delivery.sent ? "" : delivery.error };
}

function trainingForCertificate_(slug) {
  if (Object.prototype.hasOwnProperty.call(TRAININGS, slug)) return TRAININGS[slug];
  var course = findManagedCourse_(slug);
  if (course) return { name: course.name, templateProp: "TPL_CERT" };
  throw new Error("The training associated with this completion record no longer exists.");
}

function adminSaveCourse(course) {
  requireAdmin_();
  return withScriptLock_(function () {
    var validated = validateCourse_(course);
    var sheet = coursesSheet_(), rows = sheet.getDataRange().getValues();
    var rowIndex = -1;
    for (var i = 1; i < rows.length; i++) {
      if (String(rows[i][0]) === validated.slug) { rowIndex = i + 1; break; }
    }
    if (rowIndex > 0 && rows[rowIndex - 1][3] === true) {
      throw new Error("Unpublish this course before editing it.");
    }
    var values = courseToRow_(validated, false);
    if (rowIndex > 0) sheet.getRange(rowIndex, 1, 1, values.length).setValues([values]);
    else sheet.appendRow(values);
    return { ok: true, course: courseFromRow_(values) };
  });
}

function adminSetCoursePublished(slug, published) {
  requireAdmin_();
  return withScriptLock_(function () {
    slug = String(slug || "");
    var sheet = coursesSheet_(), rows = sheet.getDataRange().getValues();
    for (var i = 1; i < rows.length; i++) {
      if (String(rows[i][0]) !== slug) continue;
      var course = courseFromRow_(rows[i]);
      if (published === true) {
        validateCourse_(course);
        var templateId = certificateTemplateId_(PropertiesService.getScriptProperties(), null);
        if (!templateId) throw new Error("Configure the shared TPL_CERT template before publishing.");
        requireDriveMime_(driveId_(templateId), "application/vnd.google-apps.presentation", "shared certificate template");
      }
      sheet.getRange(i + 1, 4).setValue(published === true);
      sheet.getRange(i + 1, 11).setValue(new Date());
      return { ok: true, published: published === true };
    }
    throw new Error("Course not found.");
  });
}

function requireAdmin_() {
  if (!isAdmin_()) throw new Error("Admin access is not authorized for this Google account.");
}

function withScriptLock_(callback) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return callback(); }
  finally { lock.releaseLock(); }
}

function coursesSheet_() {
  var props = PropertiesService.getScriptProperties(), sheetId = props.getProperty("SHEET_ID");
  if (!sheetId) throw new Error("Missing Script Property: SHEET_ID");
  var ss = SpreadsheetApp.openById(sheetId);
  var sheet = ss.getSheetByName(COURSES_TAB) || ss.insertSheet(COURSES_TAB);
  if (sheet.getLastRow() === 0) sheet.appendRow(COURSES_HEADER);
  else if (sheet.getLastColumn() < COURSES_HEADER.length) {
    sheet.getRange(1, 1, 1, COURSES_HEADER.length).setValues([COURSES_HEADER]);
  }
  return sheet;
}

function courseFromRow_(row) {
  var questions = JSON.parse(String(row[9] || "[]"));
  var slideImages = JSON.parse(String(row[11] || "[]"));
  return {
    slug: String(row[0] || ""),
    name: String(row[1] || ""),
    description: String(row[2] || ""),
    published: row[3] === true,
    slidesFileId: String(row[4] || ""),
    resourceFileId: String(row[5] || ""),
    slideSeconds: Number(row[6]) || 0,
    resourceSeconds: Number(row[7]) || 0,
    certificateTemplateId: String(row[8] || ""),
    questions: questions,
    slideImages: slideImages,
    resourceUrl: String(row[12] || ""),
    declinationRequired: row[13] === true
  };
}

function courseToRow_(course, published) {
  return [
    course.slug, course.name, course.description, published === true,
    course.slidesFileId, course.resourceFileId, course.slideSeconds,
    course.resourceSeconds, course.certificateTemplateId || "",
    JSON.stringify(course.questions), new Date(),
    JSON.stringify(course.slideImages || []), course.resourceUrl || "",
    course.declinationRequired === true
  ];
}

function ensureLegacyCourses_() {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty("LEGACY_COURSES_MIGRATED") === "true") return;
  withScriptLock_(function () {
    if (props.getProperty("LEGACY_COURSES_MIGRATED") === "true") return;
    var sheet = coursesSheet_(), rows = sheet.getDataRange().getValues(), existing = {};
    for (var i = 1; i < rows.length; i++) if (rows[i][0]) existing[String(rows[i][0])] = true;
    legacyCourseRows_().forEach(function (row) {
      if (!existing[row[0]]) sheet.appendRow(row);
    });
    props.setProperty("LEGACY_COURSES_MIGRATED", "true");
  });
}

function legacyCourseRows_() {
  var hipaa = LEGACY_COURSE_CONTENT.hipaa;
  var hipaaQuestions = hipaa.questions.map(function (question, index) {
    return {
      type: "mc", question: question.question, choices: question.choices,
      answer: TRAININGS.hipaa.questions[index].answer
    };
  });
  var bloodborne = LEGACY_COURSE_CONTENT["bloodborne-awareness"];
  var bloodborneQuestions = bloodborne.questions.map(function (prompt, index) {
    var key = TRAININGS["bloodborne-awareness"].questions[index];
    return {
      type: "open", question: prompt, minWords: key.minWords, maxWords: key.maxWords,
      groups: key.groups, need: key.need, none: key.none || []
    };
  });
  return [
    courseToRow_({
      slug: "hipaa", name: hipaa.name, description: hipaa.description,
      slidesFileId: "", resourceFileId: "", slideSeconds: 180, resourceSeconds: 0,
      questions: hipaaQuestions, slideImages: legacySlideImages_("hipaa", 9),
      resourceUrl: "", declinationRequired: false
    }, true),
    courseToRow_({
      slug: "bloodborne-awareness", name: bloodborne.name, description: bloodborne.description,
      slidesFileId: "", resourceFileId: "", slideSeconds: 180, resourceSeconds: 180,
      questions: bloodborneQuestions, slideImages: legacySlideImages_("bloodborne", 9),
      resourceUrl: "../bloodborne/index.html?resource=1", declinationRequired: true
    }, true)
  ];
}

function legacySlideImages_(slug, count) {
  var images = [];
  for (var i = 1; i <= count; i++) {
    images.push("../" + slug + "/slides/slide" + (i < 10 ? "0" : "") + i + ".png");
  }
  return images;
}

function validateCourse_(course) {
  if (!course || typeof course !== "object") throw new Error("Enter the course details.");
  var slug = String(course.slug || "").trim().toLowerCase();
  var name = safeCourseText_(course.name, 100), description = safeCourseText_(course.description, 300);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 60) throw new Error("Use a course ID made of lowercase letters, numbers, and hyphens.");
  if (Object.prototype.hasOwnProperty.call(TRAININGS, slug)) throw new Error("That course ID is reserved by an existing training.");
  if (name.length < 2) throw new Error("Enter a course name.");
  if (!description) throw new Error("Enter a short course description.");

  var slidesFileId = course.slidesFileId ? driveId_(course.slidesFileId) : "";
  var resourceFileId = course.resourceFileId ? driveId_(course.resourceFileId) : "";
  var slideImages = Array.isArray(course.slideImages) ? course.slideImages : [];
  slideImages = slideImages.map(function (path) {
    path = String(path || "");
    if (!/^\.\.\/(?:hipaa|bloodborne)\/slides\/slide\d{2}\.png$/.test(path)) {
      throw new Error("Slide image paths must refer to an existing course slide.");
    }
    return path;
  });
  if (!!slidesFileId === (slideImages.length > 0)) {
    throw new Error("Provide either a Google Slides deck or the existing slide images.");
  }
  if (slidesFileId) requireDriveMime_(slidesFileId, "application/vnd.google-apps.presentation", "Google Slides deck");
  if (resourceFileId) requireDriveMime_(resourceFileId, "application/pdf", "PDF resource");
  var resourceUrl = String(course.resourceUrl || "");
  if (resourceUrl && resourceUrl !== "../bloodborne/index.html?resource=1") {
    throw new Error("Use a Google Drive PDF link or the existing Bloodborne reading resource.");
  }
  if (resourceFileId && resourceUrl) throw new Error("Choose one PDF resource source.");
  var declinationRequired = course.declinationRequired === true;
  if (declinationRequired && !resourceFileId && !resourceUrl) {
    throw new Error("The Bloodborne declination form requires a course reading resource.");
  }

  var slideSeconds = boundedSeconds_(course.slideSeconds, "Slide reading time");
  var resourceSeconds = resourceFileId || resourceUrl ? boundedSeconds_(course.resourceSeconds, "Resource reading time") : 0;
  var questions = course.questions;
  if (!Array.isArray(questions) || questions.length < 1 || questions.length > 30) throw new Error("Add between 1 and 30 questions.");
  questions = questions.map(function (question, index) {
    var q = question && typeof question === "object" ? question : {};
    var prompt = safeCourseText_(q.question, 500);
    if (!prompt) throw new Error("Question " + (index + 1) + " needs question text.");
    if (q.type === "mc") {
      if (!Array.isArray(q.choices) || q.choices.length < 2 || q.choices.length > 6) throw new Error("Question " + (index + 1) + " needs 2 to 6 choices.");
      var choices = q.choices.map(function (choice, choiceIndex) {
        return { id: String.fromCharCode(65 + choiceIndex), text: safeCourseText_(choice.text, 300) };
      });
      if (choices.some(function (choice) { return !choice.text; })) throw new Error("Fill in every choice for question " + (index + 1) + ".");
      var answer = String(q.answer || "");
      if (!choices.some(function (choice) { return choice.id === answer; })) throw new Error("Select the correct answer for question " + (index + 1) + ".");
      return { type: "mc", question: prompt, choices: choices, answer: answer };
    }
    if (q.type === "open") {
      var groups = q.groups;
      if (!Array.isArray(groups) || !groups.length || groups.length > 10 || groups.some(function (group) {
        return !Array.isArray(group) || !group.length || group.some(function (term) { return !clean_(term, 60); });
      })) throw new Error("Add at least one expected-concept group to question " + (index + 1) + ".");
      if (groups.some(function (group) { return group.length > 10; })) throw new Error("Use at most 10 alternatives in each concept group.");
      var minWords = boundedWords_(q.minWords, 1, 500, 3), maxWords = boundedWords_(q.maxWords, 1, 500, 150);
      if (maxWords < minWords) throw new Error("The maximum word count cannot be smaller than the minimum.");
      return {
        type: "open", question: prompt,
        minWords: minWords,
        maxWords: maxWords,
        groups: groups.map(function (group) {
          return group.map(function (term) { return clean_(term, 60).toLowerCase(); });
        }),
        need: boundedWords_(q.need, 1, groups.length, groups.length),
        none: Array.isArray(q.none) ? q.none.slice(0, 30).map(function (term) { return clean_(term, 60).toLowerCase(); }).filter(Boolean) : []
      };
    }
    throw new Error("Question " + (index + 1) + " must be multiple choice or short answer.");
  });
  return {
    slug: slug, name: name, description: description,
    slidesFileId: slidesFileId, resourceFileId: resourceFileId,
    slideSeconds: slideSeconds, resourceSeconds: resourceSeconds, questions: questions,
    slideImages: slideImages, resourceUrl: resourceUrl,
    declinationRequired: declinationRequired
  };
}

function boundedSeconds_(value, label) {
  var seconds = Number(value);
  if (!isFinite(seconds) || Math.floor(seconds) !== seconds || seconds < 0 || seconds > 3600) {
    throw new Error(label + " must be a whole number between 0 and 3600 seconds.");
  }
  return seconds;
}

function boundedWords_(value, min, max, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  var number = Number(value);
  if (!isFinite(number) || Math.floor(number) !== number || number < min || number > max) {
    throw new Error("Question word limits must be whole numbers in the allowed range.");
  }
  return number;
}

function safeCourseText_(value, max) {
  return clean_(value, max).replace(/^[=+\-@]+/, "").trim();
}

function driveId_(value) {
  var input = String(value || "").trim(), match;
  if (/^[A-Za-z0-9_-]{20,}$/.test(input)) return input;
  match = input.match(/\/d\/([A-Za-z0-9_-]{20,})/);
  if (!match) match = input.match(/[?&]id=([A-Za-z0-9_-]{20,})/);
  if (!/^https:\/\/(drive|docs)\.google\.com\//.test(input) || !match) {
    throw new Error("Use a Google Drive/Slides link or file ID.");
  }
  return match[1];
}

function requireDriveMime_(fileId, mimeType, label) {
  var file;
  try { file = DriveApp.getFileById(fileId); }
  catch (err) { throw new Error("Could not access the selected " + label + ". Check the link and your Google account permissions."); }
  if (file.getMimeType() !== mimeType) throw new Error("The selected file must be a " + label + ".");
}

function listPublishedCourses_() {
  ensureLegacyCourses_();
  return coursesSheet_().getDataRange().getValues().slice(1).filter(function (row) {
    return row[3] === true && row[0];
  }).map(function (row) {
    return { slug: String(row[0]), name: String(row[1]), description: String(row[2]) };
  });
}

function getPublishedCourse_(slug) {
  ensureLegacyCourses_();
  var course = findManagedCourse_(slug);
  if (!course || !course.published) return { error: "unknown_training" };
  if (course.slidesFileId) DriveApp.getFileById(course.slidesFileId);
  var out = {
    slug: course.slug,
    name: course.name,
    description: course.description,
    slidesUrl: course.slidesFileId ? "https://docs.google.com/presentation/d/" + encodeURIComponent(course.slidesFileId) + "/embed?start=false&loop=false&delayms=3000" : "",
    slideImages: course.slideImages,
    resourceUrl: course.resourceUrl || (course.resourceFileId ? "https://drive.google.com/file/d/" + encodeURIComponent(course.resourceFileId) + "/preview" : ""),
    slideSeconds: course.slideSeconds,
    resourceSeconds: course.resourceSeconds,
    declinationRequired: course.declinationRequired,
    questions: course.questions.map(function (question) {
      var safe = { type: question.type, question: question.question };
      if (question.type === "mc") safe.choices = question.choices;
      return safe;
    })
  };
  return out;
}

function publishedCourseForGrading_(slug) {
  ensureLegacyCourses_();
  var course = findManagedCourse_(slug);
  if (!course || !course.published) return null;
  return {
    name: course.name,
    templateProp: "TPL_CERT",
    resourceFileId: course.resourceFileId,
    requiresPdf: !!course.resourceFileId || !!course.resourceUrl,
    requiresDeclination: course.declinationRequired,
    questions: course.questions
  };
}

function findManagedCourse_(slug) {
  var rows = coursesSheet_().getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === slug) return courseFromRow_(rows[i]);
  }
  return null;
}

function trainingCount_() {
  var ids = Object.create(null);
  Object.keys(TRAININGS).forEach(function (slug) { ids[slug] = true; });
  coursesSheet_().getDataRange().getValues().slice(1).forEach(function (row) {
    if (row[3] === true && row[0]) ids[String(row[0])] = true;
  });
  return Math.max(Object.keys(ids).length, 1);
}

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