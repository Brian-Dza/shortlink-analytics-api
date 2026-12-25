(function () {
  var THEME_KEY = "shortlink_theme";
  try {
    var saved = window.localStorage.getItem(THEME_KEY);
    var theme = saved === "dark" || saved === "light" ? saved : "light";
    document.documentElement.setAttribute("data-theme", theme);
  } catch (_err) {
    document.documentElement.setAttribute("data-theme", "light");
  }
})();
