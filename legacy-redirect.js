(function () {
  "use strict";
  var script = document.currentScript;
  var params = new URLSearchParams(window.location.search);
  if (!script || params.get("resource") === "1") return;
  var training = script.getAttribute("data-training");
  if (training) {
    window.location.replace("../managed/index.html?training=" + encodeURIComponent(training));
  }
})();
