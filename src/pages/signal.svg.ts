// One continuous family of curves, rendered once at build time.
export function GET() {
  const lines = Array.from({ length: 52 }, (_, i) => {
    const t = i / 51;
    const d = [
      [0, 140],
      [104, 140, 110, 65 + t * 168, 213, 129 + t * 13],
      [316, 193 - 142 * t, 341, -133 + 428 * t, 462, 92 + 68 * t],
      [583, 317 - 292 * t, 567, -8 + 193 * t, 724, 106 + 35 * t],
      [881, 220 - 123 * t, 866, 115, 940, 138],
    ]
      .map((points) => points.map((n) => n.toFixed(1)).join(" "))
      .join(" C");
    return `<path d="M${d}"/>`;
  }).join("");
  return new Response(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 940 270">
    <defs><linearGradient id="wave" gradientUnits="userSpaceOnUse" x1="0" x2="940">
      <stop stop-color="#6574ff" stop-opacity="0"/>
      <stop offset=".23" stop-color="#8391ff" stop-opacity=".46"/>
      <stop offset=".48" stop-color="#3e50fa" stop-opacity=".92"/>
      <stop offset=".72" stop-color="#7777ff" stop-opacity=".66"/>
      <stop offset="1" stop-color="#7386ff" stop-opacity="0"/>
    </linearGradient></defs>
    <g fill="none" stroke="url(#wave)" stroke-width="1">${lines}</g></svg>`,
    { headers: { "Content-Type": "image/svg+xml" } },
  );
}
