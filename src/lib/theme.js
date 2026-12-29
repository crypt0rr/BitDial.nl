// Load this in the head. The page scripts run last and would first show the light theme.
{
  let saved;
  try {
    saved = localStorage.getItem("theme");
  } catch {
    /* Storage is optional. */
  }
  if (saved ? saved === "dark" : matchMedia("(prefers-color-scheme: dark)").matches)
    document.documentElement.classList.add("dark");
}
