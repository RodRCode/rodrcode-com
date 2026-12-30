// Applies the saved Simple/Advanced choice before first paint to avoid a flash.
// Simple is the default. Kept in a separate file to satisfy the strict CSP.
(function () {
  var view = "simple";
  try {
    if (localStorage.getItem("rodrcode_tx_ho_view_v1") === "advanced") view = "advanced";
  } catch (e) {
    // Storage unavailable: stay on the default.
  }
  document.documentElement.setAttribute("data-view", view);
})();
