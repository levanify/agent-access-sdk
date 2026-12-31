/** Text from people stays text, wherever a page puts it. */
import { expect, test } from "vitest";
import { type Child, raw } from "../src/html/jsx-runtime.ts";

const HOSTILE = `</p><script>alert("1")</script><b onclick='x'>&lt;`;
const SAFE =
  "&lt;/p&gt;&lt;script&gt;alert(&quot;1&quot;)&lt;/script&gt;&lt;b onclick=&#39;x&#39;&gt;&amp;lt;";
/** As it comes from a request, where the types say nothing. */
const given = (value: unknown) => value as Child;

test("hostile text stays text in every place of a page", () => {
  const Card = ({ title, children }: { title: Child; children?: Child }) => (
    <section title={String(title)}>
      <h2>{title}</h2>
      {children}
    </section>
  );
  const Bare = ({ text }: { text: string }) => text;
  expect(String(<p>{HOSTILE}</p>)).toBe(`<p>${SAFE}</p>`);
  expect(String(<a href={HOSTILE}>x</a>)).toBe(`<a href="${SAFE}">x</a>`);
  expect(String(<p>{[HOSTILE, [HOSTILE]]}</p>)).toBe(`<p>${SAFE}${SAFE}</p>`);
  expect(String(<Bare text={HOSTILE} />)).toBe(SAFE);
  expect(
    String(
      <Card title={HOSTILE}>
        <i>{HOSTILE}</i>
      </Card>,
    ),
  ).toBe(`<section title="${SAFE}"><h2>${SAFE}</h2><i>${SAFE}</i></section>`);
  expect(String(<p title={"it's"}>{'"'}</p>)).toBe('<p title="it&#39;s">&quot;</p>');
});

test("nothing that comes as data can pass for markup", () => {
  const markup = "<b>hello</b>";
  const forged = [
    { isEscaped: true, toString: () => markup },
    Object.assign(new String(markup), { isEscaped: true }),
    JSON.parse(`{"isEscaped":true,"value":"${markup}"}`),
    Promise.resolve(markup),
    () => markup,
    JSON.parse(JSON.stringify(raw(markup))),
    structuredClone({ ...raw(markup), toString: undefined }),
  ];
  for (const each of forged) {
    expect(() => String(<p>{given(each)}</p>)).toThrow(TypeError);
    expect(() => String(<p title={given(each) as string}>x</p>)).toThrow(TypeError);
  }
  expect(String(<p>{raw(markup)}</p>)).toBe(`<p>${markup}</p>`);
});

test("a name cannot bring another attribute or tag with it", () => {
  for (const name of ['x" onclick="y', "a b", "a>", "a=b", "", "<a", "a\n", "a/"]) {
    expect(() => String(<p {...{ [name]: "1" }} />)).toThrow(TypeError);
    const Named = name as "p";
    if (name) expect(() => String(<Named />)).toThrow(TypeError);
  }
});

test("tags are written as HTML wants them", () => {
  expect(String(<input type="checkbox" checked disabled={false} />)).toBe(
    '<input type="checkbox" checked=""/>',
  );
  // Only these are on or off. For all others `true` is a word that somebody reads.
  expect(String(<p aria-hidden={true} data-copy data-off={false} />)).toBe(
    '<p aria-hidden="true" data-copy="true" data-off="false"></p>',
  );
  expect(String(<p class={undefined}>{[0, null, undefined, true, false, "", 1.5]}</p>)).toBe(
    "<p>01.5</p>",
  );
  expect(String(<br />)).toBe("<br/>");
  expect(String(<svg viewBox="0 0 1 1" />)).toBe('<svg viewBox="0 0 1 1"></svg>');
  expect(String(<agent-share address="/a?b&c" open />)).toBe(
    '<agent-share address="/a?b&amp;c" open=""></agent-share>',
  );
  expect(String(<li key="1">a</li>)).toBe("<li>a</li>");
});

test("a tag or an attribute that HTML does not have is a mistake for TypeScript", () => {
  // @ts-expect-error -- there is no such tag
  expect(String(<buton />)).toBe("<buton></buton>");
  // @ts-expect-error -- HTML calls it `class`
  expect(String(<p className="a" />)).toBe('<p className="a"></p>');
  // @ts-expect-error -- a page waits for nothing: read it before
  expect(() => <p>{Promise.resolve("a")}</p>).toThrow(TypeError);
});
