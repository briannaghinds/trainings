(function () {
  "use strict";
  var list = document.getElementById("managed-course-list");
  var status = document.getElementById("managed-courses-status");
  if (typeof SCRIPT_URL !== "string" || SCRIPT_URL.indexOf("https://") !== 0) {
    status.textContent = "Trainings are temporarily unavailable. Please contact your manager.";
    return;
  }
  fetch(SCRIPT_URL, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ action: "list_trainings" })
  }).then(function (response) {
    if (!response.ok) throw new Error("Training catalog request failed.");
    return response.json();
  }).then(function (courses) {
    if (!Array.isArray(courses)) throw new Error("Training catalog response is invalid.");
    if (!courses.length) {
      status.textContent = "There are no published trainings available right now.";
      return;
    }
    status.textContent = "";
    courses.forEach(function (course) {
      if (!course || typeof course.slug !== "string" || typeof course.name !== "string") {
        throw new Error("Training catalog contains an invalid course.");
      }
      var item = document.createElement("li");
      var link = document.createElement("a");
      link.href = "managed/index.html?training=" + encodeURIComponent(course.slug);
      link.textContent = course.name;
      var description = document.createElement("p");
      description.textContent = String(course.description || "");
      item.appendChild(link);
      item.appendChild(description);
      list.appendChild(item);
    });
  }).catch(function () {
    status.textContent = "Trainings could not be loaded. Please contact your manager.";
  });
})();
