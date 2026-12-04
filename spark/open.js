(function () {
  var params = new URLSearchParams(String(location.hash || "").replace(/^#/, ""));
  var bl = params.get("bl") || "";
  var g = params.get("g") || "";
  var status = document.getElementById("status");
  var sparkA = document.getElementById("spark");
  var gmailA = document.getElementById("gmail");
  if (!bl) {
    status.textContent = "This link is missing the email reference, so there is nothing to open.";
    return;
  }
  // Accept wrapped or one-line base64; rebuild the official 64-char CRLF wrap.
  var raw = bl.replace(/\s+/g, "");
  var wrapped = raw.replace(/(.{64})/g, "$1\r\n").replace(/\r\n$/, "");
  var sparkUrl = "readdle-spark://bl=" + encodeURIComponent(wrapped);
  sparkA.href = sparkUrl;
  sparkA.setAttribute("data-show", "1");
  status.textContent = "Tap the button to open this email in Spark. Your phone may ask “Open in Spark?”";
  if (/^[0-9a-fA-F]+$/.test(g)) {
    gmailA.href = "https://mail.google.com/mail/u/0/#inbox/" + g.toLowerCase();
    gmailA.setAttribute("data-show", "1");
  }
  try {
    window.location.href = sparkUrl;
  } catch (e) {}
})();
