/**
 * `<agent-share src="/boards/1/sharing">`: a button that opens the share dialog, in any framework or
 * none. `src` answers with `answerSharing`. Set `--agent-share-accent` and `--agent-share-accent-ink`
 * for the project's own colours. It speaks the language of the page (`lang`), if it knows it.
 */
import type { Failure, Listed, Principal, Role } from "./contracts.ts";
import { say, type Words } from "./share-words.ts";
import type { Added, Sharing } from "./sharing.ts";

const ROLE_NAMES: Record<Role, Words> = {
  viewer: "Can view",
  commenter: "Can comment",
  editor: "Can edit",
  owner: "Owner",
};

// Not on the host: a page that has an `--accent` too can then give it to `--agent-share-accent`.
const STYLES = `
:host { display: inline-block; }
button, dialog { --accent: var(--agent-share-accent, #274690); --accent-ink: var(--agent-share-accent-ink, #fff);
  --paper: light-dark(#fff, #1b202b); --ink: light-dark(#171b26, #e8ebf2); --quiet: light-dark(#545c6e, #a5aec0);
  --line: light-dark(#d9dde5, #343c4d); --edge: light-dark(#7f889b, #7d879c); --bad: light-dark(#a8281a, #ff9d8f); }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
button, input, select { font: inherit; color: inherit; }
button { min-height: 2.5rem; padding: 0.375rem 0.875rem; border: 1px solid var(--edge); border-radius: 0.375rem; background: none; font-weight: 600; cursor: pointer; }
button:hover { border-color: currentColor; }
button.main { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }
button.text { min-height: 2rem; padding: 0.25rem; border: 0; font-weight: 400; text-decoration: underline; text-underline-offset: 0.2em; }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
dialog { width: min(34rem, calc(100vw - 1.5rem)); max-height: calc(100dvh - 3rem); overflow: auto; padding: 1.25rem; border: 1px solid var(--line); border-radius: 0.625rem;
  background: var(--paper); color: var(--ink); font-size: 0.9375rem; line-height: 1.45; text-align: start; overflow-wrap: anywhere; }
dialog::backdrop { background: rgb(12 15 22 / 0.5); }
h2 { margin: 0; font-size: 1.1875rem; line-height: 1.25; }
h3 { margin: 1.25rem 0 0.25rem; font-size: 0.8125rem; color: var(--quiet); }
p { margin: 0; }
header, .row { display: flex; align-items: center; gap: 0.625rem; }
header { justify-content: space-between; margin-bottom: 1rem; }
label { font-weight: 600; }
.find { position: relative; margin-top: 0.25rem; }
.find .row { flex-wrap: wrap; }
input { flex: 1 1 12rem; min-width: 0; min-height: 2.5rem; padding: 0.375rem 0.625rem; border: 1px solid var(--edge); border-radius: 0.375rem; background: transparent; font-size: 1rem; }
select { min-height: 2.5rem; padding: 0.25rem 0.5rem; border: 1px solid var(--edge); border-radius: 0.375rem; background: var(--paper); }
[role=listbox] { position: absolute; z-index: 1; top: 2.75rem; left: 0; right: 0; max-height: 15rem; overflow: auto; margin: 0; padding: 0.25rem; list-style: none; border: 1px solid var(--edge); border-radius: 0.375rem; background: var(--paper); box-shadow: 0 8px 24px rgb(12 15 22 / 0.18); }
[role=option] { padding: 0.5rem 0.625rem; border-radius: 0.25rem; cursor: pointer; }
[role=option][aria-selected=true], [role=option]:hover { background: color-mix(in srgb, var(--accent) 14%, transparent); }
form > small { margin-top: 0.375rem; }
small { display: block; font-size: 0.8125rem; color: var(--quiet); }
ul.shares { margin: 0; padding: 0; list-style: none; }
.shares li { display: flex; align-items: center; gap: 0.5rem; min-height: 3.25rem; padding: 0.375rem 0; border-top: 1px solid var(--line); }
.shares li > :first-child { flex: 1; min-width: 0; }
.answer { justify-content: flex-end; margin-top: 1.25rem; }
.link { margin: 0.75rem 0 0; padding: 0.75rem; border: 1px dashed var(--edge); border-radius: 0.375rem; }
.link .row { margin-top: 0.5rem; }
.bad { color: var(--bad); margin-top: 0.5rem; font-weight: 600; }
`;

/** Text only, so that no name can become part of the page. */
function el<Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  attributes: Record<string, string | boolean> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[Tag] {
  const made = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes))
    if (value !== false) made.setAttribute(name, value === true ? "" : value);
  made.append(...children);
  return made;
}

type Share = Sharing["shares"][number];

export class AgentShare extends HTMLElement {
  readonly #root = this.attachShadow({ mode: "open" });
  readonly #dialog = el("dialog", { "aria-labelledby": "title" });
  readonly #problem = el("p", { class: "bad", role: "alert", hidden: true });
  #sharing: Sharing | null = null;
  #ready = false;

  connectedCallback() {
    if (this.#ready) return;
    this.#ready = true;
    // Not a <style> element, which a strict Content-Security-Policy refuses.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLES);
    this.#root.adoptedStyleSheets = [sheet];
    const button = el(
      "button",
      { type: "button", part: "button" },
      el("slot", {}, this.#say("Share")),
    );
    button.addEventListener("click", () => this.open());
    this.#root.append(button, this.#dialog);
    this.#dialog.addEventListener("click", (event) => {
      if (event.target === this.#dialog) this.#dialog.close();
    });
  }

  /** Opens the dialog, also from a menu of the project's own. */
  async open(): Promise<void> {
    this.#sharing = null;
    this.#dialog.replaceChildren(
      this.#heading(this.#say("Share")),
      el("p", {}, this.#say("Loading…")),
    );
    if (!this.#dialog.open) this.#dialog.showModal();
    await this.#load();
  }

  #say(words: Words, name?: string): string {
    return say(this.closest<HTMLElement>("[lang]")?.lang ?? "", words, name);
  }

  async #load() {
    try {
      this.#sharing = await this.#ask<Sharing>("GET");
      this.#draw();
    } catch (error) {
      this.#dialog.replaceChildren(this.#heading(this.#say("Share")), this.#problem);
      this.#fail(error);
    }
  }

  async #ask<Answer>(method: string, body?: object, search?: string): Promise<Answer> {
    const url = new URL(this.getAttribute("src") ?? "", document.baseURI);
    if (search !== undefined) url.searchParams.set("search", search);
    const response = await fetch(url, {
      method,
      headers: body ? { "content-type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    }).catch(() => null);
    const answer: unknown = await response?.json().catch(() => null);
    if (response?.ok) return answer as Answer;
    throw new Error(
      (answer as Partial<Failure> | null)?.error?.message ??
        this.#say("This did not work. Check your connection and try again."),
    );
  }

  #fail(error: unknown) {
    this.#problem.textContent = error instanceof Error ? error.message : String(error);
    this.#problem.hidden = false;
  }

  /** Makes one change, then shows the list as it is now. `newcomer` had no access until now. */
  async #change(method: "POST" | "DELETE", body: object, newcomer?: string): Promise<Added | null> {
    this.#problem.hidden = true;
    if (newcomer && this.#sharing?.warning) {
      const agreed = await this.#agree(newcomer, this.#sharing.warning);
      this.#draw();
      if (!agreed) return null;
    }
    try {
      const answer = await this.#ask<Added>(method, body);
      this.dispatchEvent(new CustomEvent("change", { bubbles: true }));
      this.#sharing = await this.#ask<Sharing>("GET");
      this.#draw();
      return answer;
    } catch (error) {
      // Puts a choice that was refused back to what is true.
      this.#draw();
      this.#fail(error);
      return null;
    }
  }

  /** Asks in place of the list. Closing the dialog is no answer, and opening it starts again. */
  #agree(name: string, warning: string): Promise<boolean> {
    return new Promise((resolve) => {
      const button = (text: Words, answer: boolean, look: string) => {
        const made = el("button", { type: "button", class: look }, this.#say(text));
        made.addEventListener("click", () => resolve(answer));
        return made;
      };
      const cancel = button("Cancel", false, "");
      this.#dialog.replaceChildren(
        this.#heading(this.#say("Share with {name}?", name)),
        el("p", {}, warning),
        el("div", { class: "row answer" }, cancel, button("Share", true, "main")),
      );
      // Not on "Share": the key that brought us here may still be held down.
      cancel.focus();
    });
  }

  #heading(text: string) {
    const close = el("button", { type: "button", class: "text" }, this.#say("Close"));
    close.addEventListener("click", () => this.#dialog.close());
    return el("header", {}, el("h2", { id: "title" }, text), close);
  }

  #draw() {
    const sharing = this.#sharing;
    if (!sharing) return;
    const { roles, shares, organization, rules } = sharing;
    // These two always have a line of their own, so that nobody has to know that they exist.
    const whole: Principal | null = organization && `organization:${organization.id}`;
    const isWide = ({ principal }: Share) => principal === "everyone" || principal === whole;
    const people = shares.filter((share) => !isWide(share));
    const find = (principal: Principal | null) =>
      shares.find((share) => share.principal === principal);
    const wide: Node[] = [];
    const narrow = roles.filter((role) => role !== "owner");
    if (whole && organization)
      wide.push(
        this.#line(
          this.#say("Everyone in {name}", organization.name),
          "",
          whole,
          find(whole)?.role,
          narrow,
          true,
        ),
      );
    if (rules.sharePublicly || find("everyone"))
      wide.push(
        this.#line(
          this.#say("Everyone on the internet"),
          this.#say(rules.sharePublicly ? "Without signing in" : "Not allowed any more"),
          "everyone",
          find("everyone")?.role,
          roles.slice(0, 1),
          true,
        ),
      );
    this.#dialog.replaceChildren(
      this.#heading(this.#say("Share “{name}”", sharing.name)),
      ...(roles.length && organization ? [this.#adding(narrow)] : []),
      this.#problem,
      el("h3", {}, this.#say("People with access")),
      el(
        "ul",
        { class: "shares" },
        ...people.map((share) =>
          this.#line(
            share.name,
            share.waiting
              ? this.#say("Invited. Add the address again for a new link.")
              : share.detail,
            ...([share.principal, share.role, roles, false] as const),
          ),
        ),
        ...(people.length ? [] : [el("li", {}, this.#say("Nobody yet."))]),
      ),
      ...(wide.length
        ? [el("h3", {}, this.#say("Wider access")), el("ul", { class: "shares" }, ...wide)]
        : []),
    );
    this.#problem.hidden = true;
  }

  /** One principal: who, and what they may do. `always` keeps the line when they may do nothing. */
  #line(
    name: string,
    detail: string,
    principal: Principal,
    role: Role | undefined,
    roles: readonly Role[],
    always: boolean,
  ) {
    const who = el("div", {}, name, ...(detail ? [el("small", {}, detail)] : []));
    const none = this.#say(always ? "No access" : "Remove");
    // Something this person may not give, they may not change either.
    if (!roles.length || (role && !roles.includes(role)))
      return el("li", {}, who, el("span", {}, role ? this.#say(ROLE_NAMES[role]) : none));
    const choice = this.#choice(roles, role, this.#say("What {name} can do", name));
    const nothing = el("option", { value: "", selected: !role }, none);
    if (always) choice.prepend(nothing);
    else choice.append(nothing);
    choice.addEventListener("change", () =>
      choice.value
        ? this.#change("POST", { principal, role: choice.value }, role ? undefined : name)
        : this.#change("DELETE", { principal }),
    );
    return el("li", {}, who, choice);
  }

  #choice(roles: readonly Role[], chosen: Role | undefined, label: string) {
    return el(
      "select",
      { "aria-label": label },
      ...roles.map((role) =>
        el("option", { value: role, selected: role === chosen }, this.#say(ROLE_NAMES[role])),
      ),
    );
  }

  /** Finds a colleague or group while typing. An address that is not found is invited. */
  #adding(roles: readonly Role[]) {
    const input = el("input", {
      ...{ id: "who", type: "text", role: "combobox", autocomplete: "off", autocapitalize: "none" },
      ...{ "aria-expanded": "false", "aria-controls": "found", "aria-autocomplete": "list" },
    });
    const list = el("ul", {
      id: "found",
      role: "listbox",
      "aria-label": this.#say("Found"),
      hidden: true,
    });
    const role = this.#choice(roles, roles[0], this.#say("What they can do"));
    const add = el("button", { type: "submit", class: "main" }, this.#say("Add"));
    const link = el("div", { class: "link", role: "status", hidden: true });
    let found: Listed[] = [];
    let at = -1;
    let asked = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const mark = (index: number) => {
      at = index;
      for (const [i, option] of [...list.children].entries()) {
        option.setAttribute("aria-selected", String(i === at));
        if (i === at) option.scrollIntoView({ block: "nearest" });
      }
      if (at < 0) input.removeAttribute("aria-activedescendant");
      else input.setAttribute("aria-activedescendant", `found-${at}`);
    };
    const show = (listed: Listed[]) => {
      found = listed;
      list.replaceChildren(
        ...listed.map((each, i) => {
          const option = el(
            "li",
            { id: `found-${i}`, role: "option", "aria-selected": "false" },
            ...[each.name, el("small", {}, each.detail)],
          );
          // Before the input loses the focus.
          option.addEventListener("pointerdown", (event) => {
            event.preventDefault();
            void share(each);
          });
          return option;
        }),
      );
      list.hidden = listed.length === 0;
      input.setAttribute("aria-expanded", String(!list.hidden));
      mark(-1);
    };
    const share = async (who: Listed | string) => {
      clearTimeout(timer);
      asked++;
      show([]);
      const target = typeof who === "string" ? { email: who } : { principal: who.principal };
      add.disabled = true;
      const typed = input.value;
      const chosen = role.value;
      const name = typeof who === "string" ? who : who.name;
      const added = await this.#change("POST", { ...target, role: chosen }, name);
      // The dialog was drawn again meanwhile.
      const again = this.#root.querySelector<HTMLInputElement>("#who");
      if (!added && again) again.value = typed;
      again?.focus();
      if (added?.url) this.#showLink(added.share, added.url, added.emailed);
    };

    input.addEventListener("input", () => {
      clearTimeout(timer);
      const text = input.value.trim();
      const mine = ++asked;
      if (!text) return show([]);
      timer = setTimeout(async () => {
        const listed = await this.#ask<Listed[]>("GET", undefined, text).catch(() => []);
        // Answers can overtake each other.
        if (mine !== asked) return;
        const already = new Set(this.#sharing?.shares.map((each) => each.principal));
        show(listed.filter((each) => !already.has(each.principal)));
      }, 150);
    });
    input.addEventListener("keydown", (event) => {
      if (list.hidden) return;
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (step) mark((at + step + (at < 0 && step < 0 ? 1 : 0) + found.length) % found.length);
      else if (event.key === "Escape") show([]);
      else return;
      event.preventDefault();
    });
    input.addEventListener("blur", () => show([]));

    const form = el(
      "form",
      {},
      el("label", { for: "who" }, this.#say("Add people")),
      el("div", { class: "find" }, el("div", { class: "row" }, input, role, add), list),
      el("small", {}, this.#say("A name, a group, or the email address of somebody outside.")),
      link,
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const typed = input.value.trim();
      const only = found.length === 1 && !typed.includes("@") ? found[0] : undefined;
      const picked = found[at] ?? only;
      if (picked || typed.includes("@")) void share(picked ?? typed);
      else if (typed)
        this.#fail(
          new Error(this.#say("Pick somebody from the list, or type a full email address.")),
        );
    });
    return form;
  }

  /** Whoever shares can pass the link on, and has to when no email was sent. */
  #showLink(share: Share, url: string, emailed = false) {
    const box = this.#root.querySelector<HTMLElement>(".link");
    if (!box) return;
    const field = el("input", {
      readonly: true,
      value: url,
      "aria-label": this.#say("Link for them"),
    });
    const copy = el("button", { type: "button" }, this.#say("Copy"));
    copy.addEventListener("click", async () => {
      field.select();
      const copied = await navigator.clipboard.writeText(url).then(
        () => true,
        () => false,
      );
      copy.textContent = this.#say(copied ? "Copied" : "Selected");
    });
    box.replaceChildren(
      el(
        "p",
        {},
        this.#say(
          emailed
            ? "We emailed this link to {name}. It works once, and only for them."
            : "Send this link to {name}. It works once, and only for them.",
          share.name,
        ),
      ),
      el("div", { class: "row" }, field, copy),
    );
    box.hidden = false;
  }
}

if (!customElements.get("agent-share")) customElements.define("agent-share", AgentShare);

declare global {
  interface HTMLElementTagNameMap {
    "agent-share": AgentShare;
  }
}
