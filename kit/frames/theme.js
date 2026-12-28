// The app's colors and text sizes (frameTheme in kit/viewer/frame.tsx), as custom properties of the same names.
function wearTheme(theme) {
  const { style } = document.documentElement;
  for (const key in theme) style.setProperty("--" + key, typeof theme[key] === "number" ? theme[key] + "px" : theme[key]);
  // The browser's own parts too: sliders, lists, the player.
  style.colorScheme = theme.dark ? "dark" : "light";
}
