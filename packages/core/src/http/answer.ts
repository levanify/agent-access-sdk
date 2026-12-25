/** What both APIs share: a JSON body in, and JSON or a refusal out. */
import { AccessError, type ErrorCode } from "@agent-access/client";
import { z } from "zod";
import { readText } from "../auth/request.ts";
import { json } from "./respond.ts";

export const refuse = (code: ErrorCode, message: string, status: number, headers = {}) =>
  json({ error: { code, message } }, status, headers);

export async function answer(
  request: Request,
  run: (body: unknown) => Promise<unknown>,
): Promise<Response> {
  try {
    return json(await run(JSON.parse(await readText(request))));
  } catch (error) {
    if (error instanceof AccessError) return refuse(error.code, error.message, error.status);
    if (error instanceof SyntaxError) return refuse("invalid", "The body must be JSON.", 400);
    if (error instanceof z.ZodError) {
      const [issue] = error.issues;
      return refuse("invalid", `${issue?.path.join(".") || "The body"}: ${issue?.message}`, 400);
    }
    throw error;
  }
}
