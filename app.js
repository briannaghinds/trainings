// Training front end. State lives in memory only: no storage, cookies,
// URL parameters, or logging of user data. All grading happens on the server.
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var SECTIONS = ["start", "slides", "pdf-step", "quiz", "result"];

  var HAS_PDF = typeof PDF_PATH === "string" && PDF_PATH.trim().length > 0;
  var PDF_SECONDS = (typeof PDF_MIN_VIEW_SECONDS === "number" && isFinite(PDF_MIN_VIEW_SECONDS) && PDF_MIN_VIEW_SECONDS > 0)
    ? Math.floor(PDF_MIN_VIEW_SECONDS)
    : 0;

  var user = null;            // { name, email } in memory only
  var slideIdx = 0, maxSeen = 0, deadline = 0, timerId = null, unlockAnnounced = false;
  var pdfRemaining = PDF_SECONDS, pdfInitialized = false, pdfTimerId = null, pdfUnlockedAnnounced = false;
  var declinationFormInitialized = false;
  var returnSection = "quiz";
  var questions = [], inFlight = false, cooldownId = null, cooldownEnd = 0, retryFn = null;

  // ---------- helpers ----------
  function pad(n) { return n < 10 ? "0" + n : String(n); }
  function fmt(s) { return Math.floor(s / 60) + ":" + pad(s % 60); }
  function announce(msg) { $("status").textContent = msg; }
  function retrySlideSeconds(originalSeconds) {
    var original = Number(originalSeconds);
    if (!Number.isFinite(original) || original <= 0) return 0;
    var floored = Math.max(30, Math.floor(original * 0.5));
    return Math.min(original, floored);
  }
  function shuffle(a) {
    a = a.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1)), t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  function showSection(id) {
    SECTIONS.forEach(function (s) {
      var el = $(s);
      if (el) el.hidden = s !== id;
    });
    window.scrollTo(0, 0);
    var h = $(id).querySelector("h1"); if (h) h.focus();
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }

  // ---------- 1. start screen ----------
  // Client-side cleanup/validation is a convenience only. The server repeats
  // ALL validation (length, format, domain, formula-injection) and never trusts this code.
  function clean(s, max) {
    return String(s || "")
      .replace(/[\u0000-\u001F\u007F<>]/g, "")
      .trim()
      .replace(/^[=+\-@]+/, "")
      .slice(0, max);
  }
  var EMAIL_RE = /^[A-Za-z0-9._%+\-]+@[A-Za-z0-9\-]+(\.[A-Za-z0-9\-]+)*\.[A-Za-z]{2,}$/;
  function emailError(email) {
    if (!email) return "";
    if (!EMAIL_RE.test(email)) return "Enter a valid email address.";
    // if (ALLOWED_EMAIL_DOMAINS.length) {
    //   var d = email.split("@")[1].toLowerCase();
    //   if (ALLOWED_EMAIL_DOMAINS.indexOf(d) === -1) return "Use your work email address.";
    // }
    return "";
  }
  function validateStart() {
    var name = clean($("name").value, 80);
    var email = clean($("email").value, 120).toLowerCase();
    var err = emailError(email);
    $("email-hint").textContent = err;
    var ok = name.length >= 2 && email && !err && $("attest").checked;
    $("begin-btn").disabled = !ok;
    return ok ? { name: name, email: email } : null;
  }
  ["name", "email"].forEach(function (id) { $(id).addEventListener("input", validateStart); });
  $("attest").addEventListener("change", validateStart);
  $("begin-btn").addEventListener("click", function () {
    var u = validateStart();
    if (!u) return;
    user = u;
    pdfRemaining = PDF_SECONDS;
    pdfInitialized = false;
    pdfUnlockedAnnounced = false;
    declinationFormInitialized = false;
    startSlides(MIN_VIEW_SECONDS);
  });

  // ---------- 2. slides ----------
  function startSlides(seconds) {
    slideIdx = 0; maxSeen = 0; unlockAnnounced = false;
    deadline = Date.now() + seconds * 1000;
    setReviewMode(false, "quiz");
    showSection("slides");
    renderSlide();
    if (timerId) clearInterval(timerId);
    timerId = setInterval(tick, 250);
    tick();
  }
  function renderSlide() {
    var img = $("slide-img");
    img.src = "slides/slide" + pad(slideIdx + 1) + ".png";
    img.alt = "Training slide " + (slideIdx + 1) + " of " + SLIDE_COUNT;
    $("slide-count").textContent = "Slide " + (slideIdx + 1) + " of " + SLIDE_COUNT;
    $("progress").max = SLIDE_COUNT;
    $("progress").value = slideIdx + 1;
    $("back-btn").disabled = slideIdx === 0;
    $("next-btn").disabled = slideIdx >= SLIDE_COUNT - 1;
    updateQuizBtn();
  }
  function remaining() { return Math.max(0, Math.ceil((deadline - Date.now()) / 1000)); }
  function tick() {
    var r = remaining();
    $("countdown").textContent = fmt(r);
    if (r === 0 && timerId) { clearInterval(timerId); timerId = null; }
    updateQuizBtn();
  }
  function updateQuizBtn() {
    var timeDone = remaining() === 0, allSeen = maxSeen >= SLIDE_COUNT - 1;
    var ready = timeDone && allSeen;
    $("quiz-btn").disabled = !ready;
    $("quiz-btn").hidden = HAS_PDF;
    var pdfBtn = $("pdf-btn");
    if (pdfBtn) pdfBtn.disabled = !ready;
    var gateBox = $("pdf-gate-box");
    if (gateBox) gateBox.hidden = !HAS_PDF || !allSeen || $("timer-box").hidden;
    var timerLabel = $("slide-timer-label");
    if (timerLabel && HAS_PDF) timerLabel.textContent = "Time remaining before required reading:";

    var hint = "";
    if (!timeDone && !allSeen) {
      hint = HAS_PDF
        ? "The next step unlocks when the timer reaches 0:00 and you have stepped through every slide."
        : "The quiz unlocks when the timer reaches 0:00 and you have stepped through every slide.";
    } else if (!timeDone) {
      hint = HAS_PDF
        ? "Keep reviewing. The next step unlocks when the timer reaches 0:00."
        : "Keep reviewing. The quiz unlocks when the timer reaches 0:00.";
    } else if (!allSeen) {
      hint = HAS_PDF
        ? "Step through all the slides with Next to unlock the reading step."
        : "Step through all the slides with Next to unlock the quiz.";
    }
    $("slides-hint").textContent = hint;
    if (ready && !unlockAnnounced) {
      unlockAnnounced = true;
      announce(HAS_PDF ? "You can now open the required reading." : "You can now take the quiz.");
    }
  }
  $("next-btn").addEventListener("click", function () {
    if (slideIdx < SLIDE_COUNT - 1) { slideIdx++; if (slideIdx > maxSeen) maxSeen = slideIdx; renderSlide(); }
  });
  $("back-btn").addEventListener("click", function () {
    if (slideIdx > 0) { slideIdx--; renderSlide(); }
  });
  $("slide-img").addEventListener("error", function () { announce("This slide could not be loaded."); });

  function advanceFromSlides() {
    if (HAS_PDF && $("pdf-step")) openPdfStep();
    else loadQuiz();
  }
  $("quiz-btn").addEventListener("click", function () {
    if (!$("quiz-btn").disabled) advanceFromSlides();
  });
  if ($("pdf-btn")) {
    $("pdf-btn").addEventListener("click", function () {
      if (!$("pdf-btn").disabled) advanceFromSlides();
    });
  }

  // Optional "look back at the slides" from the quiz or PDF step.
  // The quiz section stays in the page, so typed answers are kept.
  function setReviewMode(on, targetSection) {
    if (targetSection) returnSection = targetSection;
    $("timer-box").hidden = on;
    var gateBox = $("pdf-gate-box");
    if (gateBox) gateBox.hidden = on || !HAS_PDF;
    $("back-to-quiz-btn").hidden = !on;
    $("back-to-quiz-btn").textContent = returnSection === "pdf-step" ? "Back to reading" : "Back to quiz";
  }
  function startReview(targetSection) {
    if (inFlight) return;
    setReviewMode(true, targetSection || "quiz");
    if (timerId) { clearInterval(timerId); timerId = null; }
    slideIdx = 0;
    showSection("slides");
    renderSlide();
  }
  $("review-slides-btn").addEventListener("click", function () { startReview("quiz"); });
  if ($("pdf-back-slides-btn")) {
    $("pdf-back-slides-btn").addEventListener("click", function () { startReview("pdf-step"); });
  }
  $("back-to-quiz-btn").addEventListener("click", function () {
    if (returnSection === "pdf-step" && HAS_PDF && $("pdf-step")) openPdfStep();
    else showSection("quiz");
  });

  // ---------- 2b. timed PDF step ----------
  function pdfDone() {
    return !HAS_PDF || pdfRemaining <= 0;
  }
  function declinationFormComplete() {
    var form = $("declination-form");
    if (!form) return true;
    ["declination-name", "declination-job-title", "declination-signature"].forEach(function (id) {
      var field = $(id);
      field.setCustomValidity(field.value.trim() ? "" : "Please complete this field.");
    });
    return form.checkValidity();
  }
  function renderPdfGate() {
    var cd = $("pdf-countdown");
    if (cd) cd.textContent = fmt(Math.max(0, pdfRemaining));
    var btn = $("to-questions-btn");
    var done = pdfDone();
    var formComplete = declinationFormComplete();
    if (btn) btn.disabled = !done || !formComplete;
    var printBtn = $("print-declination-btn");
    if (printBtn) printBtn.disabled = !formComplete;
    var hint = $("pdf-hint");
    if (hint) {
      if (!formComplete) {
        hint.textContent = "Complete every field in the declination form to continue. Print the completed form for your workplace's signature and retention process.";
      } else if (done) {
        hint.textContent = "You have met the reading time requirement and completed the declination form. You can continue to the questions.";
      } else {
        hint.textContent = "Keep this reading open and this tab active until the timer reaches 0:00.";
      }
    }
    if (done && formComplete && !pdfUnlockedAnnounced) {
      pdfUnlockedAnnounced = true;
      announce("You can now continue to the questions.");
    }
  }
  function tickPdf() {
    if (!HAS_PDF || !$("pdf-step") || $("pdf-step").hidden) return;
    if (document.visibilityState !== "visible") {
      renderPdfGate();
      return;
    }
    if (pdfRemaining > 0) {
      pdfRemaining = Math.max(0, pdfRemaining - 1);
    }
    renderPdfGate();
    if (pdfRemaining <= 0 && pdfTimerId) {
      clearInterval(pdfTimerId);
      pdfTimerId = null;
    }
  }
  function openPdfStep() {
    if (!HAS_PDF || !$("pdf-step")) {
      loadQuiz();
      return;
    }
    if (!pdfInitialized) {
      pdfRemaining = PDF_SECONDS;
      pdfInitialized = true;
    }
    if (!declinationFormInitialized && $("declination-form")) {
      $("declination-name").value = user ? user.name : "";
      var today = new Date();
      $("declination-date").value = today.getFullYear() + "-" + pad(today.getMonth() + 1) + "-" + pad(today.getDate());
      declinationFormInitialized = true;
    }
    showSection("pdf-step");
    renderPdfGate();
    if (pdfRemaining > 0 && !pdfTimerId) {
      pdfTimerId = setInterval(tickPdf, 1000);
    }
  }
  document.addEventListener("visibilitychange", renderPdfGate);
  if ($("declination-form")) {
    $("declination-form").addEventListener("input", renderPdfGate);
    $("declination-form").addEventListener("change", renderPdfGate);
    $("print-declination-btn").addEventListener("click", function () {
      var form = $("declination-form");
      if (!form.reportValidity()) return;
      $("print-declination-name").textContent = $("declination-name").value.trim();
      $("print-declination-job-title").textContent = $("declination-job-title").value.trim();
      $("print-declination-signature").textContent = $("declination-signature").value.trim();
      $("print-declination-date").textContent = $("declination-date").value;
      window.print();
    });
  }
  if ($("to-questions-btn")) {
    $("to-questions-btn").addEventListener("click", function () {
      if (pdfDone() && declinationFormComplete()) loadQuiz();
    });
  }

  // ---------- 3. quiz ----------
  function feedback(msg, kind, showRetry, fn) {
    var f = $("quiz-feedback");
    f.textContent = msg;
    f.className = "feedback" + (kind ? " " + kind : "");
    f.hidden = !msg;
    retryFn = fn || null;
    $("retry-btn").hidden = !showRetry;
    if (msg) announce(msg);
  }
  function loadQuiz() {
    showSection("quiz");
    feedback("");
    clear($("quiz-list"));
    fetch("questions.json", { cache: "no-store" })
      .then(function (r) { if (!r.ok) throw new Error("x"); return r.json(); })
      .then(function (data) {
        if (!Array.isArray(data) || !data.length) throw new Error("x");
        questions = data;
        renderQuiz();
      })
      .catch(function () {
        feedback("The quiz could not be loaded. Check your connection and try again.", "bad", true, loadQuiz);
      });
  }
  function cleanAnswer(v, max) {
    return String(v || "").replace(/[\u0000-\u001F\u007F<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  }
  function renderQuiz() {
    var list = $("quiz-list");
    clear(list);
    var order = shuffle(questions.map(function (_, i) { return i; }));
    order.forEach(function (orig, pos) {
      var q = questions[orig];
      var fs = document.createElement("fieldset");
      fs.className = "q";
      var lg = document.createElement("legend");
      lg.id = "lg" + orig;
      lg.appendChild(document.createTextNode((pos + 1) + ". " + q.question));
      var badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = "Answered";
      lg.appendChild(badge);
      fs.appendChild(lg);
      if (q.type === "open") {
        var max = Math.min(parseInt(q.maxLength, 10) || 500, 500);
        var ta = document.createElement("textarea");
        ta.id = "q" + orig;
        ta.rows = 3;
        ta.maxLength = max;
        ta.autocomplete = "off";
        ta.setAttribute("aria-labelledby", "lg" + orig);
        ta.addEventListener("input", function () {
          fs.classList.toggle("answered", cleanAnswer(ta.value, max).length > 0);
          updateSubmit();
        });
        fs.appendChild(ta);
        var h = document.createElement("p");
        h.className = "hint";
        h.textContent = "Answer in your own words. Do not include patient information.";
        fs.appendChild(h);
      } else {
        shuffle(q.choices).forEach(function (c, k) {
          var lab = document.createElement("label");
          lab.className = "choice";
          var inp = document.createElement("input");
          inp.type = "radio";
          inp.name = "q" + orig;          // orig = ORIGINAL question index
          inp.value = c.id;               // ORIGINAL letter, not display position
          inp.id = "q" + orig + "c" + k;
          inp.addEventListener("change", function () {
            var sibs = fs.querySelectorAll(".choice");
            for (var x = 0; x < sibs.length; x++) sibs[x].classList.remove("selected");
            lab.classList.add("selected");
            fs.classList.add("answered");
            updateSubmit();
          });
          var span = document.createElement("span");
          span.textContent = c.text;
          lab.appendChild(inp);
          lab.appendChild(span);
          fs.appendChild(lab);
        });
      }
      list.appendChild(fs);
    });
    updateSubmit();
  }
  // Answers go out in ORIGINAL questions.json order: a letter (A-D) for choice
  // questions, or the cleaned text for open questions. Grading is server-only.
  function collectAnswers() {
    var out = [];
    for (var i = 0; i < questions.length; i++) {
      if (questions[i].type === "open") {
        var ta = $("q" + i);
        var v = ta ? cleanAnswer(ta.value, 500) : "";
        out.push(v ? v : null);
      } else {
        var sel = document.querySelector('input[name="q' + i + '"]:checked');
        out.push(sel ? sel.value : null);
      }
    }
    return out;
  }
  function updateSubmit() {
    var a = collectAnswers();
    var n = a.filter(function (x) { return x !== null; }).length;
    $("answered-count").textContent = n + " of " + questions.length + " answered";
    $("submit-btn").disabled = inFlight || n < questions.length || Date.now() < cooldownEnd;
  }
  function setBusy(b) {
    inFlight = b;
    $("spinner").hidden = !b;
    $("retry-btn").disabled = b;
    $("review-slides-btn").disabled = b;
    if ($("pdf-back-slides-btn")) $("pdf-back-slides-btn").disabled = b;
    updateSubmit();
  }

  // ---------- 4. submit ----------
  function submit() {
    if (inFlight) return;
    if (Date.now() < cooldownEnd) return;
    var answers = collectAnswers();
    if (answers.indexOf(null) !== -1) return;
    if (HAS_PDF && (!pdfDone() || !declinationFormComplete())) {
      openPdfStep();
      return;
    }
    if (typeof SCRIPT_URL !== "string" || SCRIPT_URL.indexOf("https://") !== 0) {
      feedback("The training service is not set up yet. Contact your manager.", "bad", false);
      return;
    }
    feedback("");
    setBusy(true);
    fetch(SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" }, // avoids a CORS preflight
      body: JSON.stringify({
        training: TRAINING_ID,
        name: user.name,
        email: user.email,
        answers: answers,
        pdfCompleted: pdfDone(),
        attested: true
      })
    })
      .then(function (r) { return r.json(); })
      .then(function (d) { setBusy(false); handle(d); })
      .catch(function () {
        setBusy(false);
        feedback("We could not reach the training service. Please try again.", "bad", true, submit);
      });
  }
  $("submit-btn").addEventListener("click", submit);
  $("retry-btn").addEventListener("click", function () { if (retryFn && !inFlight) retryFn(); });

  function handle(d) {
    if (!d || typeof d !== "object") throw new Error("x");
    if (d.error === "cooldown") return startCooldown(Number(d.waitSeconds));
    if (d.error === "not_authorized") {
      return feedback("This email isn't authorized for this training. Contact your manager.", "bad", false);
    }
    if (d.error === "already_certified") {
      return feedback("You already received a certificate for this training today. Check your inbox and spam folder.", "warn", false);
    }
    if (d.error === "daily_limit") {
      return feedback("The daily certificate limit for this email has been reached. Contact your manager.", "bad", false);
    }
    if (d.error === "unknown_training") {
      return feedback("This training is not available right now. Contact your manager.", "bad", false);
    }
    if (d.error) {
      return feedback("Something went wrong on our side. Please try again.", "bad", true, submit);
    }
    if (d.passed === true) {
      var email = user.email;
      user = null; questions = [];
      if (d.emailed === true) {
        showResult("Congratulations! Your " + TRAINING_NAME + " certificate has been emailed to " + email +
          ". Check your spam folder if you don\u2019t see it.", "ok", false);
      } else {
        showResult("Your passing result was recorded. If you do not receive your certificate within a few minutes, contact your manager.", "warn", false);
      }
      return;
    }
    if (d.passed === false) {
      var s = parseInt(d.score, 10), t = parseInt(d.total, 10);
      if (isNaN(s) || isNaN(t)) throw new Error("x");
      startCooldown(Number(d.waitSeconds));
      return showResult("You scored " + s + " of " + t + ". 100% is required. Review the slides and retake the quiz.", "bad", true);
    }
    throw new Error("x");
  }
  function showResult(msg, kind, canReview) {
    var m = $("result-msg");
    m.textContent = msg;
    m.className = "feedback " + kind;
    $("review-btn").hidden = !canReview;
    showSection("result");
    announce(msg);
  }
  $("review-btn").addEventListener("click", function () {
    var reviewSeconds = Number.isFinite(Number(MIN_REVIEW_SECONDS_AFTER_FAIL))
      ? Number(MIN_REVIEW_SECONDS_AFTER_FAIL)
      : retrySlideSeconds(MIN_VIEW_SECONDS);
    startSlides(reviewSeconds);
  });

  document.title = TRAINING_NAME + " training";
  $("review-slides-btn").hidden = !ALLOW_SLIDES_DURING_QUIZ;
  if (typeof RESOURCE_ONLY !== "undefined" && RESOURCE_ONLY) {
    document.body.classList.add("resource-only");
    if ($("declination-form")) $("declination-form").hidden = true;
    if ($("declination-print")) $("declination-print").hidden = true;
    if ($("pdf-back-slides-btn")) $("pdf-back-slides-btn").hidden = true;
    var resourceTimers = document.querySelectorAll("#pdf-step .timer-box");
    for (var resourceTimer = 0; resourceTimer < resourceTimers.length; resourceTimer++) {
      resourceTimers[resourceTimer].hidden = true;
    }
    showSection("pdf-step");
  }

  // Server enforces its own cooldown; this only shows it nicely.
  function startCooldown(w) {
    if (!isFinite(w) || w < 1) w = 180;
    w = Math.min(Math.floor(w), 86400);
    cooldownEnd = Date.now() + w * 1000;
    if (cooldownId) { clearInterval(cooldownId); cooldownId = null; }
    function step() {
      var r = Math.ceil((cooldownEnd - Date.now()) / 1000);
      if (r <= 0) {
        clearInterval(cooldownId); cooldownId = null;
        feedback("");
        updateSubmit();
        return;
      }
      var f = $("quiz-feedback");
      f.textContent = "Please wait " + fmt(r) + " before trying again.";
      f.className = "feedback warn";
      f.hidden = false;
      $("retry-btn").hidden = true;
      updateSubmit();
    }
    step();
    announce("Please wait " + fmt(w) + " before trying again.");
    cooldownId = setInterval(step, 1000);
  }
})();