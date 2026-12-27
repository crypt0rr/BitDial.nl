import { getCollection } from "astro:content";
import { published } from "./catalog.ts";

export async function directory() {
  const stations = await getCollection("stations");
  return published(stations.map((s) => s.data));
}
