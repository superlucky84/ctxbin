const test = require("node:test");
const assert = require("node:assert/strict");

const { parseMarkdown, parseInline, isSafeHttpUrl } = require("../dist/index.js");

test("parseMarkdown handles headings, paragraphs, lists, blockquotes, hr, code blocks, and tables", () => {
  const md = [
    "# Title",
    "",
    "Paragraph with **bold**, *italic*, `code`, and [docs](https://example.com/a).",
    "",
    "- item 1",
    "- item 2",
    "",
    "1. first",
    "2. second",
    "",
    "> quoted line",
    "",
    "---",
    "",
    "```ts",
    "const x = 1 < 2;",
    "```",
    "",
    "| Name | Status |",
    "| --- | --- |",
    "| feat/a | `active` |",
  ].join("\n");

  const blocks = parseMarkdown(md);
  assert.deepEqual(
    blocks.map((b) => b.type),
    ["heading", "paragraph", "list", "list", "blockquote", "hr", "code", "table"]
  );
  assert.equal(blocks[0].level, 1);
  assert.equal(blocks[2].ordered, false);
  assert.equal(blocks[2].items.length, 2);
  assert.equal(blocks[3].ordered, true);
  assert.equal(blocks[3].items.length, 2);
  assert.equal(blocks[6].lang, "ts");
  assert.equal(blocks[6].value, "const x = 1 < 2;");
  assert.equal(blocks[7].headers.length, 2);
  assert.equal(blocks[7].rows.length, 1);
});

test("parseMarkdown keeps raw HTML as literal text and blocks non-http(s) URLs", () => {
  assert.equal(isSafeHttpUrl("https://example.com/path?a=1"), true);
  assert.equal(isSafeHttpUrl("http://127.0.0.1:4317"), true);
  assert.equal(isSafeHttpUrl("javascript:alert(1)"), false);
  assert.equal(isSafeHttpUrl("JAVASCRIPT:alert(1)"), false);
  assert.equal(isSafeHttpUrl("data:text/html,<script>alert(1)</script>"), false);
  assert.equal(isSafeHttpUrl("vbscript:msgbox(1)"), false);
  assert.equal(isSafeHttpUrl("file:///etc/passwd"), false);

  const inline = parseInline(
    '<script>alert(1)</script> <img src=x onerror=alert(1)> [click](javascript:alert(1)) [ok](https://ctxbin.dev)'
  );
  const links = inline.filter((n) => n.type === "link");
  assert.equal(links.length, 1);
  assert.equal(links[0].href, "https://ctxbin.dev");
  assert.equal(links[0].label, "ok");

  // Unsafe link degraded to plain text, raw HTML preserved as plain text nodes
  const textJoined = inline
    .filter((n) => n.type === "text")
    .map((n) => n.value)
    .join("");
  assert.ok(textJoined.includes("<script>alert(1)</script>"));
  assert.ok(textJoined.includes("<img src=x onerror=alert(1)>"));
  assert.ok(textJoined.includes("click"));
});

test("parseMarkdown hardening: CRLF, unclosed fences, control-char URLs, escaped punctuation, and empty input", () => {
  assert.deepEqual(parseMarkdown(""), []);
  assert.deepEqual(parseMarkdown("   \r\n\r\n  "), []);

  const unclosed = parseMarkdown("```js\r\nconsole.log(1)\r\nconsole.log(2)");
  assert.equal(unclosed.length, 1);
  assert.equal(unclosed[0].type, "code");
  assert.equal(unclosed[0].value, "console.log(1)\nconsole.log(2)");

  assert.equal(isSafeHttpUrl("https://example.com/\nfoo"), false);
  assert.equal(isSafeHttpUrl("JaVaScRiPt:alert(1)"), false);

  const escaped = parseInline("\\*not italic\\* and \\`not code\\`");
  assert.deepEqual(escaped, [{ type: "text", value: "*not italic* and `not code`" }]);

  // Intraword underscores (snake_case / ENV_VAR) must not turn into italics
  const snake = parseInline("Set CTXBIN_STORE_URL and my_var_name with _real italic_");
  assert.equal(snake.filter((n) => n.type === "em").length, 1);
  assert.equal(snake.find((n) => n.type === "em").children[0].value, "real italic");
  const plainText = snake
    .filter((n) => n.type === "text")
    .map((n) => n.value)
    .join("");
  assert.ok(plainText.includes("CTXBIN_STORE_URL"));
  assert.ok(plainText.includes("my_var_name"));

  // Deeply nested blockquotes must cap recursion instead of throwing RangeError
  const deepQuote = `${"> ".repeat(200)}deep`;
  const deepBlocks = parseMarkdown(deepQuote);
  assert.equal(deepBlocks.length, 1);
  assert.equal(deepBlocks[0].type, "blockquote");
});
