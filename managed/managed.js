(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var course = null, user = null, questions = [], inFlight = false, resourceCompleted = false;
  var slideRemaining = 0, resourceRemaining = 0, timerId = null;
  var slideIndex = 0, maxSlideSeen = -1;
  var retrySeconds = 0, cooldownId = null, cooldownEnd = 0;
  var sectionIds = ["loading", "start", "slides", "resource-step", "quiz", "result"];

  function announce(message) { $("status").textContent = message; }
  function show(id) {
    sectionIds.forEach(function (section) { $(section).hidden = section !== id; });
    window.scrollTo(0, 0);
    var heading = $(id).querySelector("h1");
    if (heading) heading.focus();
  }
  function pad(number) { return number < 10 ? "0" + number : String(number); }
  function format(seconds) { return Math.floor(seconds / 60) + ":" + pad(seconds % 60); }
  function retrySlideSeconds(originalSeconds) {
    var original = Number(originalSeconds);
    if (!Number.isFinite(original) || original <= 0) return 0;
    return Math.min(original, Math.max(30, Math.floor(original * 0.5)));
  }
  function post(payload) {
    return fetch(SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload)
    }).then(function (response) {
      if (!response.ok) throw new Error("Training service request failed.");
      return response.json();
    });
  }
  function setLoadError(message) {
    $("load-message").textContent = message;
    $("retry-load").hidden = false;
  }
  function loadCourse() {
    var params = new URLSearchParams(window.location.search);
    var slug = params.get("training") || "";
    $("retry-load").hidden = true;
    $("load-message").textContent = "Please wait while we load the course.";
    if (typeof SCRIPT_URL !== "string" || SCRIPT_URL.indexOf("https://") !== 0 || !slug) {
      setLoadError("This training link is incomplete. Return to the training catalog or contact your manager.");
      return;
    }
    post({ action: "get_training", training: slug }).then(function (data) {
      if (!data || data.error || !Array.isArray(data.questions) || !data.questions.length) {
        throw new Error("This training is not available. Return to the catalog or contact your manager.");
      }
      course = data;
      questions = data.questions;
      $("managed-retry-slides").hidden = true;
      document.title = data.name + " training";
      $("course-title").textContent = data.name;
      $("course-description").textContent = data.description;
      $("slides-embed-wrap").hidden = Array.isArray(data.slideImages) && data.slideImages.length > 0;
      $("slides-images-wrap").hidden = !Array.isArray(data.slideImages) || !data.slideImages.length;
      if (!data.slideImages || !data.slideImages.length) $("slides-frame").src = data.slidesUrl;
      $("to-resource").textContent = data.resourceUrl ? "Continue to required reading" : "Continue to quiz";
      show("start");
    }).catch(function (error) {
      setLoadError(error && error.message ? error.message : "The training could not be loaded. Check your connection and try again.");
    });
  }
  $("retry-load").addEventListener("click", loadCourse);

  function clean(value, maxLength) {
    return String(value || "").replace(/[\u0000-\u001F\u007F<>]/g, "").trim().replace(/^[=+\-@]+/, "").slice(0, maxLength);
  }
  function validateStart() {
    var name = clean($("name").value, 80), email = clean($("email").value, 120).toLowerCase();
    var validEmail = /^[A-Za-z0-9._%+\-]+@[A-Za-z0-9\-]+(\.[A-Za-z0-9\-]+)*\.[A-Za-z]{2,}$/.test(email);
    $("begin").disabled = name.length < 2 || !validEmail || !$("attest").checked;
    return name.length >= 2 && validEmail && $("attest").checked ? { name: name, email: email } : null;
  }
  ["name", "email", "attest"].forEach(function (id) {
    $(id).addEventListener(id === "attest" ? "change" : "input", validateStart);
  });
  $("begin").addEventListener("click", function () {
    user = validateStart();
    if (!user) return;
    openSlides();
  });

  function countdown(step, label, button) {
    if (timerId) clearInterval(timerId);
    function tick() {
      if (document.visibilityState === "visible" && step.remaining > 0) step.remaining--;
      $(label).textContent = format(step.remaining);
      if (button === "to-resource") updateSlideGate();
      else updateResourceGate();
      if (step.remaining === 0) {
        clearInterval(timerId); timerId = null;
        announce("You can continue to the next part of the training.");
      }
    }
    tick();
    if (step.remaining > 0) timerId = setInterval(tick, 1000);
  }
  function openSlides(seconds) {
    slideRemaining = typeof seconds === "number" && Number.isFinite(seconds)
      ? Math.max(0, seconds)
      : course.slideSeconds;
    slideIndex = 0; maxSlideSeen = course.slideImages && course.slideImages.length ? 0 : -1;
    var hasImages = course.slideImages && course.slideImages.length > 0;
    $("slide-hint").textContent = hasImages
      ? "Use Next to view every slide. The next step unlocks when every slide has been viewed and the timer reaches 0:00."
      : (slideRemaining
        ? "Keep the slide deck open while you review it. The next step unlocks when the timer reaches 0:00."
        : "Review the slide deck, then continue when you are ready.");
    if (course.slideImages && course.slideImages.length) renderManagedSlide();
    show("slides");
    countdown({ get remaining() { return slideRemaining; }, set remaining(value) { slideRemaining = value; } },
      "slide-countdown", "to-resource");
  }
  function renderManagedSlide() {
    var images = course.slideImages;
    $("managed-slide-img").src = images[slideIndex];
    $("managed-slide-img").alt = "Training slide " + (slideIndex + 1) + " of " + images.length;
    $("managed-slide-count").textContent = "Slide " + (slideIndex + 1) + " of " + images.length;
    $("managed-progress").max = images.length;
    $("managed-progress").value = slideIndex + 1;
    $("managed-back").disabled = slideIndex === 0;
    $("managed-next").disabled = slideIndex === images.length - 1;
    updateSlideGate();
  }
  function updateSlideGate() {
    var images = course && course.slideImages;
    var allSlidesSeen = !images || !images.length || maxSlideSeen >= images.length - 1;
    $("to-resource").disabled = slideRemaining > 0 || !allSlidesSeen;
    if (images && images.length && !allSlidesSeen) {
      $("slide-hint").textContent = "Use Next to view every slide. The next step unlocks when every slide has been viewed and the timer reaches 0:00.";
    }
  }
  $("managed-back").addEventListener("click", function () {
    if (slideIndex > 0) { slideIndex--; renderManagedSlide(); }
  });
  $("managed-next").addEventListener("click", function () {
    if (slideIndex < course.slideImages.length - 1) {
      slideIndex++;
      maxSlideSeen = Math.max(maxSlideSeen, slideIndex);
      renderManagedSlide();
    }
  });
  $("managed-slide-img").addEventListener("error", function () {
    announce("A training slide could not be loaded. Contact your manager.");
  });
  $("to-resource").addEventListener("click", function () {
    if (slideRemaining > 0) return;
    if (course.resourceUrl) openResource();
    else openQuiz();
  });
  function openResource() {
    resourceRemaining = course.resourceSeconds;
    resourceCompleted = false;
    $("resource-frame").src = course.resourceUrl;
    $("declination-section").hidden = !course.declinationRequired;
    if (course.declinationRequired) {
      $("declination-name").value = user.name;
      var today = new Date();
      $("declination-date").value = today.getFullYear() + "-" + pad(today.getMonth() + 1) + "-" + pad(today.getDate());
    }
    $("resource-hint").textContent = resourceRemaining
      ? "Keep this resource open and this tab active until the timer reaches 0:00."
      : "Review the required resource, then continue when you are ready.";
    show("resource-step");
    countdown({ get remaining() { return resourceRemaining; }, set remaining(value) { resourceRemaining = value; } },
      "resource-countdown", "to-quiz");
    renderDeclinationGate();
  }
  $("to-quiz").addEventListener("click", function () {
    if (resourceRemaining > 0 || !declinationFormComplete()) return;
    resourceCompleted = true;
    openQuiz();
  });
  function declinationFormComplete() {
    if (!course || !course.declinationRequired) return true;
    return $("managed-declination-form").checkValidity();
  }
  function updateResourceGate() {
    $("to-quiz").disabled = resourceRemaining > 0 || !declinationFormComplete();
  }
  function renderDeclinationGate() {
    if (!course.declinationRequired) return;
    var form = $("managed-declination-form");
    $("print-declination-btn").disabled = !form.checkValidity();
    updateResourceGate();
  }
  if ($("managed-declination-form")) {
    $("managed-declination-form").addEventListener("input", renderDeclinationGate);
    $("managed-declination-form").addEventListener("change", renderDeclinationGate);
    $("print-declination-btn").addEventListener("click", function () {
      var form = $("managed-declination-form");
      if (!form.reportValidity()) return;
      $("print-declination-name").textContent = $("declination-name").value.trim();
      $("print-declination-job-title").textContent = $("declination-job-title").value.trim();
      $("print-declination-signature").textContent = $("declination-signature").value.trim();
      $("print-declination-date").textContent = $("declination-date").value;
      window.print();
    });
  }
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible" && (slideRemaining > 0 || resourceRemaining > 0)) announce("The review timer is running.");
  });

  function shuffle(items) {
    var result = items.slice();
    for (var i = result.length - 1; i > 0; i--) {
      var index = Math.floor(Math.random() * (i + 1)), item = result[i];
      result[i] = result[index]; result[index] = item;
    }
    return result;
  }
  function cleanAnswer(value) {
    return String(value || "").replace(/[\u0000-\u001F\u007F<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 500);
  }
  function openQuiz() {
    var list = $("quiz-list");
    while (list.firstChild) list.removeChild(list.firstChild);
    $("quiz-feedback").hidden = true;
    questions.forEach(function (question, index) {
      var fieldset = document.createElement("fieldset"); fieldset.className = "q";
      var legend = document.createElement("legend"); legend.textContent = (index + 1) + ". " + question.question;
      fieldset.appendChild(legend);
      if (question.type === "open") {
        var area = document.createElement("textarea");
        area.id = "answer-" + index; area.maxLength = 500; area.rows = 3; area.autocomplete = "off";
        area.setAttribute("aria-label", question.question);
        area.addEventListener("input", function () {
          fieldset.classList.toggle("answered", cleanAnswer(area.value).length > 0);
          updateSubmit();
        });
        fieldset.appendChild(area);
        var hint = document.createElement("p"); hint.className = "hint"; hint.textContent = "Answer in your own words. Do not include patient information.";
        fieldset.appendChild(hint);
      } else {
        shuffle(question.choices).forEach(function (choice, choiceIndex) {
          var label = document.createElement("label"); label.className = "choice";
          var input = document.createElement("input"); input.type = "radio";
          input.name = "answer-" + index; input.value = choice.id; input.id = "answer-" + index + "-" + choiceIndex;
          input.addEventListener("change", function () {
            fieldset.querySelectorAll(".choice").forEach(function (node) { node.classList.remove("selected"); });
            label.classList.add("selected"); fieldset.classList.add("answered"); updateSubmit();
          });
          var text = document.createElement("span"); text.textContent = choice.text;
          label.appendChild(input); label.appendChild(text); fieldset.appendChild(label);
        });
      }
      list.appendChild(fieldset);
    });
    show("quiz");
    updateSubmit();
  }
  function collectAnswers() {
    return questions.map(function (question, index) {
      if (question.type === "open") {
        var area = $("answer-" + index);
        var answer = area ? cleanAnswer(area.value) : "";
        return answer || null;
      }
      var selected = document.querySelector('input[name="answer-' + index + '"]:checked');
      return selected ? selected.value : null;
    });
  }
  function updateSubmit() {
    var answers = collectAnswers();
    var answered = answers.filter(function (answer) { return answer !== null; }).length;
    $("answered-count").textContent = answered + " of " + questions.length + " answered";
    $("submit").disabled = inFlight || answered !== questions.length || Date.now() < cooldownEnd;
  }
  function feedback(message, kind) {
    var box = $("quiz-feedback");
    box.textContent = message; box.className = "feedback " + kind; box.hidden = !message;
    if (message) announce(message);
  }
  $("submit").addEventListener("click", function () {
    if (inFlight) return;
    if (Date.now() < cooldownEnd) return;
    var answers = collectAnswers();
    if (answers.indexOf(null) !== -1) return;
    inFlight = true; $("spinner").hidden = false; updateSubmit(); feedback("", "");
    post({
      training: course.slug, name: user.name, email: user.email,
      answers: answers, pdfCompleted: !course.resourceUrl || resourceCompleted,
      attested: true, managed: true,
      declinationCompleted: !course.declinationRequired || declinationFormComplete()
    }).then(function (result) {
      inFlight = false; $("spinner").hidden = true; updateSubmit();
      handleResult(result);
    }).catch(function () {
      inFlight = false; $("spinner").hidden = true; updateSubmit();
      feedback("We could not reach the training service. Check your connection and submit again.", "bad");
    });
  });
  function handleResult(result) {
    if (!result || typeof result !== "object") {
      feedback("The training service returned an unexpected response. Contact your manager.", "bad"); return;
    }
    var message = "", kind = "bad";
    if (result.error === "cooldown") {
      message = "Please wait before trying again."; kind = "warn";
      startCooldown(Number(result.waitSeconds));
    } else if (result.error === "not_authorized") {
      message = "This email isn't authorized for this training. Contact your manager.";
    } else if (result.error === "already_certified") {
      message = "You already received a certificate for this training today. Check your inbox and spam folder."; kind = "warn";
    } else if (result.error === "daily_limit") {
      message = "The daily certificate limit for this email has been reached. Contact your manager.";
    } else if (result.error === "unknown_training") {
      message = "This training is no longer available. Contact your manager.";
    } else if (result.error) {
      message = "Something went wrong on our side. Please try again.";
    } else if (result.passed === true) {
      message = result.emailed
        ? "Congratulations! Your " + course.name + " certificate has been emailed to " + user.email + ". Check your spam folder if needed."
        : "Your passing result was recorded. If you do not receive your certificate within a few minutes, contact your manager.";
      kind = result.emailed ? "ok" : "warn";
      user = null;
    } else if (result.passed === false && Number.isFinite(Number(result.score)) && Number.isFinite(Number(result.total))) {
      retrySeconds = retrySlideSeconds(course.slideSeconds);
      message = "You scored " + result.score + " of " + result.total + ". 100% is required. Review the slides and retake the quiz.";
      startCooldown(Number(result.waitSeconds));
    } else {
      message = "The training service returned an unexpected response. Contact your manager.";
    }
    $("managed-retry-slides").hidden = result.passed !== false;
    if (result.passed === true || result.passed === false) {
      $("result-message").textContent = message;
      $("result-message").className = "feedback " + kind;
      show("result"); announce(message);
    } else {
      feedback(message, kind);
    }
  }
  function startCooldown(waitSeconds) {
    var wait = Number(waitSeconds);
    if (!Number.isFinite(wait) || wait < 1) wait = 180;
    wait = Math.min(Math.floor(wait), 86400);
    cooldownEnd = Date.now() + wait * 1000;
    if (cooldownId) clearInterval(cooldownId);
    function tick() {
      var remaining = Math.ceil((cooldownEnd - Date.now()) / 1000);
      if (remaining <= 0) {
        clearInterval(cooldownId);
        cooldownId = null;
        feedback("");
      } else {
        feedback("Take your time. Please wait " + format(remaining) + " before submitting again.", "warn");
      }
      updateSubmit();
    }
    tick();
    cooldownId = setInterval(tick, 1000);
  }
  $("managed-retry-slides").addEventListener("click", function () {
    if (!course) return;
    // Retry the slide deck while preserving the trainee and completed declination.
    // Re-enter the resource timer so PDF/declination courses require review again.
    resourceCompleted = false;
    resourceRemaining = course.resourceSeconds;
    openSlides(retrySeconds);
  });
  loadCourse();
})();
