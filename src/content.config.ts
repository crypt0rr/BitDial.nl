import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { stationSchema } from "./lib/catalog.ts";
export const collections = {
  stations: defineCollection({
    loader: glob({ pattern: "*.json", base: "./src/data/stations" }),
    schema: stationSchema,
  }),
};
