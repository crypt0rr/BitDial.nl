// Load this in the head. The page scripts run last and would first show the light theme.
try {
  if (localStorage.getItem("theme") === "dark") document.documentElement.classList.add("dark");
} catch {
  /* Storage is optional. */
}
