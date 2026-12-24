import { fileURLToPath } from "node:url";
import { build } from "esbuild";

/** The share dialog for the browser. A project that has a bundler imports it there instead. */
export async function bundleShareElement(): Promise<string> {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(import.meta.resolve("@agent-access/client/share-element"))],
    ...{ bundle: true, minify: true, format: "esm", target: "es2022", write: false },
  });
  return outputFiles[0]?.text ?? "";
}
