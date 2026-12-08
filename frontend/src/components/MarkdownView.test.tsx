import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MarkdownView } from "./MarkdownView";

describe("MarkdownView", () => {
  it("syntax highlights fenced code blocks with a language tag", () => {
    const html = renderToStaticMarkup(<MarkdownView content={"```js\nconst answer = 42;\n```"} />);

    expect(html).toContain("language-js");
    expect(html).toContain("hljs-keyword");
  });

  it("supports languages outside the default common registry", () => {
    const html = renderToStaticMarkup(<MarkdownView content={"```bnf\na ::= 'a' | 'A'\n```"} />);

    expect(html).toContain("language-bnf");
    expect(html).toContain("hljs-string");
  });
});
