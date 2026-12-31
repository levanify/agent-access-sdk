/** Draws a page. */
import { Effect } from "effect";
import type { Shown } from "../portal/shown.ts";
import { formTarget, Page } from "../portal/views/layout.tsx";

export const htmlPage = ({ page, status, formsLeadTo, cookies = [] }: Shown) =>
  Effect.sync(() => {
    const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));
    const target = formsLeadTo && formTarget(formsLeadTo);
    const response = new Response(String(<Page page={page} nonce={nonce} />), {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy": [
          "default-src 'none'",
          `script-src 'nonce-${nonce}'`,
          `style-src 'nonce-${nonce}'`,
          "img-src data:",
          `form-action 'self'${target ? ` ${target}` : ""}`,
          "base-uri 'none'",
          "frame-ancestors 'none'",
        ].join("; "),
        "X-Content-Type-Options": "nosniff",
        // Not `no-referrer`: browsers would then send `Origin: null` with our own forms.
        "Referrer-Policy": "same-origin",
      },
    });
    for (const cookie of cookies) response.headers.append("Set-Cookie", cookie);
    return response;
  });
