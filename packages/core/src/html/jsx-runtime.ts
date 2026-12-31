/**
 * Draws pages on the server: `<p>{text}</p>` becomes the markup right away. Every text is escaped. What is
 * markup already is marked with a symbol, which no JSON and no form can hold, so nothing that came as data
 * can pass for it. TypeScript finds this file by `jsxImportSource`.
 */
// By its name, because a program can have two copies of this file.
const MARKUP = Symbol.for("agent-kit/markup");
export interface Html {
  readonly [MARKUP]: string;
  toString(): string;
}
const html = (markup: string): Html => ({ [MARKUP]: markup, toString: () => markup });
const isHtml = (value: object): value is Html => Object.hasOwn(value, MARKUP);

export type Child = string | number | boolean | null | undefined | Html | readonly Child[];
/** `true` is written as the word, except in the attributes of HTML that are on or off. */
type Attribute = string | number | boolean | null | undefined;

/** For our own styles and scripts. Never give it anything that came from outside. */
export const raw = (markup: string): Html => html(markup);

const ESCAPED: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
const escaped = (text: string) => text.replace(/[&<>"']/g, (sign) => ESCAPED[sign] ?? sign);

const words = (text: string) => new Set(text.split(" "));
const EMPTY = words("area base br col embed hr img input link meta param source track wbr");
const ON_OR_OFF = words(
  "allowfullscreen async autofocus autoplay checked controls default defer disabled download " +
    "formnovalidate hidden inert ismap itemscope loop multiple muted nomodule novalidate open " +
    "playsinline readonly required reversed selected",
);
const isName = (name: string) => /^[a-z][\w.:-]*$/i.test(name);

function drawn(child: Child): string {
  if (child === null || child === undefined || typeof child === "boolean") return "";
  if (typeof child === "string") return escaped(child);
  if (typeof child === "number") return String(child);
  if (Array.isArray(child)) return child.map(drawn).join("");
  if (typeof child === "object" && isHtml(child)) return child[MARKUP];
  throw new TypeError("A page can show text, numbers, tags and lists of them.");
}

function attribute([name, value]: [string, unknown]): string {
  if (value === null || value === undefined || name === "children" || name === "key") return "";
  // A name with a quote or a space in it would become an attribute of its own.
  if (!isName(name)) throw new TypeError("This is not the name of an attribute.");
  if (typeof value === "boolean" && ON_OR_OFF.has(name)) return value ? ` ${name}=""` : "";
  if (typeof value === "object" || typeof value === "function" || typeof value === "symbol")
    throw new TypeError(`The attribute ${name} takes a text, a number or a boolean.`);
  return ` ${name}="${escaped(String(value))}"`;
}

type Props = Record<string, unknown> & { children?: Child };
type Component = (props: never) => Child;

export function jsx(tag: string | Component, props: Props): Html {
  if (typeof tag === "function") return html(drawn(tag(props as never)));
  if (!isName(tag)) throw new TypeError("This is not the name of a tag.");
  const start = `<${tag}${Object.entries(props).map(attribute).join("")}`;
  if (EMPTY.has(tag)) return html(`${start}/>`);
  return html(`${start}>${drawn(props.children)}</${tag}>`);
}
export const jsxs = jsx;
export const jsxDEV = jsx;
export const Fragment = ({ children }: { children?: Child }): Child => children;

/** Those of HTML and SVG, and elements of our own, which have a hyphen in their name. */
type Tag = keyof HTMLElementTagNameMap | keyof SVGElementTagNameMap | `${string}-${string}`;
/** By the names that HTML has, so not `className`. */
type Attributes = { [name: string]: Attribute | Child } & {
  children?: Child;
  className?: never;
  htmlFor?: never;
  style?: string;
};
/** What TypeScript wants to know about tags. A tag that HTML does not have is refused. */
export declare namespace JSX {
  type Element = Html;
  /** A component gives a tag, or a text, or nothing. */
  type ElementType = Tag | Component;
  interface ElementChildrenAttribute {
    children: unknown;
  }
  type IntrinsicElements = Record<Tag, Attributes>;
}
