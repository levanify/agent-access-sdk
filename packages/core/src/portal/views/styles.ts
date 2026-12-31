/**
 * The look: a guest list. Everybody who can get in is shown as a tag, and its shape says how far the
 * trust goes: solid for people inside the organization, square for groups, dashed for someone from
 * outside. The rest is quiet tables, because this is where people come to check and change things.
 *
 * Colours are pairs checked for WCAG AA. System fonts only.
 */
export const STYLES = `
.kit-choice:not(:has(input[name="organization"]:checked)) > fieldset { display: none; }
:root {
  color-scheme: light dark;
  --ground: #f5f6f8;
  --raised: #ffffff;
  --ink: #171b26;
  --quiet: #545c6e;
  --line: #d9dde5;
  --edge: #7f889b;
  --side: #1c2233;
  --side-ink: #eef1f7;
  --side-quiet: #a9b2c6;
  --brass: #e0b252;
  --main: #274690;
  --main-ink: #ffffff;
  --good: #1a6b45;
  --danger: #a8281a;
  --focus: #1d5fd0;
  --tag: #e4e9f5;
  --tag-ink: #22356b;
  --text: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --head: "Avenir Next", "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif;
  --code: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
}
@media (prefers-color-scheme: dark) {
  :root {
    --ground: #12151d;
    --raised: #1b202b;
    --ink: #e8ebf2;
    --quiet: #a5aec0;
    --line: #2c3342;
    --edge: #7d879c;
    --side: #0c0f16;
    --main: #8fb0ff;
    --main-ink: #0d1530;
    --good: #6fd3a0;
    --danger: #ff9d8f;
    --focus: #8ab6ff;
    --tag: #263154;
    --tag-ink: #d3deff;
  }
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--ground); color: var(--ink); font: 0.9375rem/1.5 var(--text); overflow-wrap: break-word; }
h1, h2, h3, p, ul, dl, dd, fieldset { margin: 0; padding: 0; }
ul { list-style: none; }
fieldset { border: 0; min-width: 0; }
h1, h2, h3 { font-family: var(--head); font-weight: 600; line-height: 1.2; text-wrap: balance; }
h1 { font-size: 1.625rem; letter-spacing: -0.01em; }
h1 strong { font-weight: inherit; }
h2 { font-size: 1.125rem; }
a { color: inherit; text-underline-offset: 0.2em; text-decoration-thickness: 1px; }
a:hover { text-decoration-thickness: 2px; }
:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; border-radius: 3px; }
small, .quiet { color: var(--quiet); }
small { font-size: 0.8125rem; }
[hidden] { display: none !important; }
.skip { position: absolute; left: -999px; }
.skip:focus { left: 1rem; top: 1rem; z-index: 2; background: var(--raised); padding: 0.5rem 1rem; }

/* Frame: where you are on the left, what you do there on the right. */
.frame { display: grid; min-height: 100vh; grid-template-columns: 15rem minmax(0, 1fr); }
.side { background: var(--side); color: var(--side-ink); padding: 1.25rem 0.75rem; display: flex; flex-direction: column; gap: 1.5rem; --focus: var(--brass); }
.brand { display: flex; align-items: center; gap: 0.625rem; padding: 0 0.5rem; font: 600 1rem var(--head); text-decoration: none; }
.brand svg { width: 1.25rem; height: 1.25rem; fill: none; stroke: var(--brass); stroke-width: 2; }
.side nav { display: grid; gap: 1.5rem; }
.side h2 { padding: 0 0.5rem 0.375rem; font: 600 0.8125rem var(--text); color: var(--side-quiet); }
.side a.item { display: flex; align-items: center; min-height: 2.25rem; padding: 0.25rem 0.5rem; border-radius: 0.375rem; text-decoration: none; color: var(--side-ink); }
.side a.item:hover { background: rgb(255 255 255 / 0.08); }
.side a.item[aria-current=page] { background: rgb(255 255 255 / 0.12); box-shadow: inset 3px 0 0 var(--brass); }
.side .sub a.item { padding-left: 1.25rem; color: var(--side-quiet); }
.side .sub a.item[aria-current=page] { color: var(--side-ink); }
.side form { margin-top: auto; padding: 0 0.5rem; display: grid; justify-items: start; }
.side form small { color: var(--side-quiet); }
.side button { color: var(--side-ink); }
main { max-width: 64rem; width: 100%; padding: 2rem clamp(1.25rem, 4vw, 3rem) 5rem; display: grid; align-content: start; gap: 2.25rem; grid-template-columns: minmax(0, 1fr); }
main.narrow { max-width: 27rem; margin: 0 auto; padding-top: 12vh; }
main.narrow .button, main.narrow button.main { width: 100%; }
main.narrow .row > button { flex: 1 1 8rem; width: auto; }
.plain { min-height: 100vh; }
@media (max-width: 48rem) {
  .frame { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto 1fr; }
  .side { gap: 0.75rem; padding: 1rem 0.75rem; }
  .side nav { gap: 0.75rem; }
  .side nav > div { display: flex; flex-wrap: wrap; align-items: center; }
  .side h2 { width: 100%; }
  .side .sub a.item { padding-left: 0.5rem; }
  .side a.item { min-height: 2.75rem; }
  .side a.item[aria-current=page] { box-shadow: inset 0 -3px 0 var(--brass); }
}
.stack { display: grid; gap: 1rem; grid-template-columns: minmax(0, 1fr); justify-items: start; }
.stack > * { max-width: 100%; }
.stack > :is(ul, dl, form, details, .field, .scroll, .copy, .empty, .figures) { width: 100%; }
.tight { gap: 0.25rem; }
.row { display: flex; flex-wrap: wrap; align-items: end; gap: 0.625rem 0.75rem; }
.row > .field { flex: 1 1 12rem; }
.row.middle { align-items: center; }
.between { justify-content: space-between; }
section { display: grid; gap: 1rem; grid-template-columns: minmax(0, 1fr); }
section > p { max-width: 42rem; }

/* Tags: solid inside, square for a group, dashed from outside. */
.tag { display: inline-flex; align-items: center; min-height: 1.5rem; padding: 0.0625rem 0.625rem; border: 1px solid transparent; border-radius: 1rem; background: var(--tag); color: var(--tag-ink); font-size: 0.8125rem; font-weight: 600; white-space: nowrap; }
.tag.outside { background: transparent; border: 1px dashed var(--edge); color: var(--ink); }
.tag.square { border-radius: 0.25rem; }

/* Figures an admin looks for first. */
.figures { display: grid; grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr)); gap: 1px; background: var(--line); border: 1px solid var(--line); border-radius: 0.5rem; overflow: hidden; }
.figures > div { background: var(--raised); padding: 1rem 1.125rem; display: grid; align-content: start; gap: 0.125rem; }
.figures dt { color: var(--quiet); font-size: 0.8125rem; }
.figures dd { font: 600 1.625rem/1.2 var(--head); font-variant-numeric: tabular-nums; }
.figures dd small { font: 0.8125rem/1.4 var(--text); display: block; }

.scroll { overflow-x: auto; background: var(--raised); border: 1px solid var(--line); border-radius: 0.5rem; }
table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
th, td { text-align: left; padding: 0.625rem 1rem; border-top: 1px solid var(--line); vertical-align: middle; }
thead th { border-top: 0; font-size: 0.8125rem; font-weight: 600; color: var(--quiet); white-space: nowrap; }
tbody th { font-weight: 600; }
td small, th small { display: block; font-weight: 400; }
.number { text-align: right; white-space: nowrap; }
.do { text-align: right; width: 1%; white-space: nowrap; }
.do > * { justify-content: end; flex-wrap: nowrap; }
.bar { height: 0.375rem; min-width: 6rem; border-radius: 1rem; background: var(--line); overflow: hidden; }
.bar > svg { display: block; width: 100%; height: 100%; }
.bar rect { fill: var(--main); }
.empty { border: 1px dashed var(--edge); border-radius: 0.5rem; padding: 1.25rem; color: var(--quiet); }

.cards { display: grid; gap: 0.75rem; grid-template-columns: repeat(auto-fill, minmax(min(15rem, 100%), 1fr)); width: 100%; }
.cards a { display: grid; gap: 0.25rem; background: var(--raised); border: 1px solid var(--line); border-radius: 0.5rem; padding: 1rem 1.125rem; text-decoration: none; }
.cards a:hover { border-color: var(--edge); }
.cards strong { font: 600 1.0625rem var(--head); }

.flash { border-left: 4px solid var(--good); padding: 0.25rem 0 0.25rem 0.875rem; font-weight: 600; }
.failed { border-left: 4px solid var(--danger); padding: 0.25rem 0 0.25rem 0.875rem; color: var(--danger); font-weight: 600; }

.button, button { display: inline-flex; align-items: center; justify-content: center; min-height: 2.5rem; padding: 0.375rem 0.875rem; border: 1px solid var(--edge); border-radius: 0.375rem; background: var(--raised); color: var(--ink); font: 600 0.9375rem/1.2 var(--text); text-decoration: none; cursor: pointer; }
.button:hover, button:hover { border-color: var(--ink); }
.button.main, button.main { background: var(--main); border-color: var(--main); color: var(--main-ink); }
.button.main:hover, button.main:hover { filter: brightness(1.12); }
button.danger { color: var(--danger); border-color: var(--danger); }
button.text { padding: 0.375rem 0; border: 0; background: none; font-weight: 400; text-decoration: underline; text-underline-offset: 0.2em; }
.field { display: grid; gap: 0.25rem; max-width: 28rem; }
.field > label, legend { font-weight: 600; padding: 0; }
input:not([type=checkbox], [type=radio]), select { width: 100%; min-height: 2.5rem; padding: 0.375rem 0.625rem; border: 1px solid var(--edge); border-radius: 0.375rem; background: var(--raised); color: var(--ink); font: 1rem/1.2 var(--text); }
select.short { width: auto; }
input[type=checkbox], input[type=radio] { width: 1.125rem; height: 1.125rem; margin: 0.1875rem 0 0; accent-color: var(--main); }
.choice { display: grid; grid-template-columns: 1.125rem minmax(0, 1fr); gap: 0.625rem; padding: 0.375rem 0; }
.choice small { display: block; }
details > summary { cursor: pointer; min-height: 2.5rem; display: flex; align-items: center; font-weight: 600; }
details > .inside { padding: 0.5rem 0 1rem; }

.copy { display: flex; align-items: stretch; border: 1px solid var(--edge); border-radius: 0.375rem; background: var(--raised); overflow: hidden; }
.copy pre { flex: 1; min-width: 0; margin: 0; padding: 0.625rem 0.75rem; white-space: pre-wrap; user-select: all; font: 0.8125rem/1.5 var(--code); }
.copy button { flex: none; border: 0; border-left: 1px solid var(--edge); border-radius: 0; min-width: 5.5rem; }
.copy :focus-visible { outline-offset: -3px; }

dialog { border: 1px solid var(--edge); border-radius: 0.5rem; background: var(--raised); color: var(--ink); max-width: min(26rem, calc(100vw - 2.5rem)); padding: 1.5rem; }
dialog::backdrop { background: rgb(12 15 22 / 0.6); }
dialog p { margin-bottom: 1.25rem; }
`;
