export function get<T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`Missing ${selector}`);
  return element;
}

let timer: number;
/** Shows a short message at the bottom of the page. Screen readers announce it. */
export function notify(text: string) {
  const toast = get("#toast");
  toast.textContent = text;
  window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    toast.textContent = "";
  }, 3500);
}
