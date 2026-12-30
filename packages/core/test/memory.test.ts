import { conformance } from "./conformance.ts";
import { memorySql } from "./support.ts";

conformance("In memory", async () => {
  const empty = memorySql();
  return { db: memorySql(), empty: [empty, empty], old: memorySql(), close: async () => {} };
});
