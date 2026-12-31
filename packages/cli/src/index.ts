/** What programs use to connect products. */
export { settingsText } from "./env.ts";
export { KIT_GATEWAY, PRODUCTS, type ProductDefaults, type ProductId } from "./products.ts";
export { projectAt } from "./projects.ts";
export {
  connectOperator,
  ensureOrganization,
  ensurePermits,
  ensureProject,
  readEnv,
  readServer,
  readSettings,
  SecretMissing,
  writeEnv,
  writeSettings,
} from "./promises.ts";
export type { Ensured, Operator, Settings } from "./types.ts";
