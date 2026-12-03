// Applies the light or dark theme the person chose before the page is drawn, so it never flashes.
// Without a choice the app follows the device (color-scheme: light dark in app.css).
// The tool bar width, the ribbon and the interface text size are set here too, so the start screen does not jump when main.js loads.
{
  let railWide = true, ribbon = true, collapsed = false;
  try {
    const t = localStorage.getItem("anchor-pdf:theme");
    if (t === "light" || t === "dark") document.documentElement.dataset.theme = t;
    const a = localStorage.getItem("anchor-pdf:accent");
    if (a && /^[a-z]+$/.test(a) && a !== "red") document.documentElement.dataset.accent = a;
    if (localStorage.getItem("anchor-pdf:night") === "1") document.documentElement.dataset.night = "1";
    // contrast: High, or Automatic when the device asks for more contrast (Appearance)
    const k = localStorage.getItem("anchor-pdf:contrast");
    if (k === "more" || (k !== "normal" && matchMedia("(prefers-contrast: more)").matches)) document.documentElement.dataset.contrast = "more";
    railWide = localStorage.getItem("anchor-pdf:rail-wide") !== "0";
    ribbon = localStorage.getItem("anchor-pdf:layout") !== "side";
    collapsed = localStorage.getItem("anchor-pdf:ribbon-collapsed") === "1";
    // text size of the interface (Appearance), before the first paint so nothing jumps
    const z = Number(localStorage.getItem("anchor-pdf:text-size"));
    if ([0.9, 1.15, 1.3, 1.5].includes(z)) document.documentElement.style.setProperty("--text-scale", String(z));
  } catch {}
  // same rules as main.js: the ribbon on top unless the tool bar on the left was chosen, in windows of 761 px or
  // more; the left bar wide unless chosen narrow, and only in windows of 1100 px or more
  if (ribbon && window.innerWidth >= 761) {
    document.documentElement.dataset.layout = "ribbon";
    if (collapsed) document.documentElement.dataset.ribbonCollapsed = "1";
  } else if (railWide && window.innerWidth >= 1100) document.documentElement.dataset.railWide = "1";
}
