import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");

test("i18n and plugin options define removeBold and removeItalic", () => {
  const zh = JSON.parse(fs.readFileSync(path.join(root, "i18n/zh_CN.json"), "utf8"));
  const en = JSON.parse(fs.readFileSync(path.join(root, "i18n/en_US.json"), "utf8"));
  assert.equal(zh.pasteOptions.removeBold, "去除加粗");
  assert.equal(zh.pasteOptions.removeItalic, "去除倾斜");
  assert.equal(zh.blockOperations.removeBold, "去除加粗");
  assert.equal(zh.blockOperations.removeItalic, "去除倾斜");
  assert.ok(en.pasteOptions.removeBold);
  assert.ok(en.pasteOptions.removeItalic);
  assert.ok(en.blockOperations.removeBold);
  assert.ok(en.blockOperations.removeItalic);
});

test("stripBoldFromMarkdown and stripItalicFromMarkdown handle markdown bold/italic safely", async () => {
  const { stripBoldFromMarkdown, stripItalicFromMarkdown } = await import("../src/utils/text-style-remover.ts");

  assert.equal(stripBoldFromMarkdown("Hello **world** and __test__"), "Hello world and test");
  assert.equal(stripBoldFromMarkdown("***both***"), "*both*");

  assert.equal(stripItalicFromMarkdown("Hello *world* and _test_"), "Hello world and test");
  assert.equal(stripItalicFromMarkdown("Keep **bold** and foo_bar_baz intact"), "Keep **bold** and foo_bar_baz intact");
  assert.equal(stripItalicFromMarkdown("***both***"), "**both**");
});

test("stripBoldFromHtml and stripItalicFromHtml remove tags and inline font styles", async () => {
  const { stripBoldFromHtml, stripItalicFromHtml } = await import("../src/utils/text-style-remover.ts");

  assert.equal(
    stripBoldFromHtml('<p><strong>粗体</strong>和<b>加粗</b>与<span style="font-weight: 700; color: red;">文字</span></p>'),
    '<p>粗体和加粗与<span style="color: red;">文字</span></p>'
  );
  assert.equal(
    stripItalicFromHtml('<p><em>斜体</em>和<i>倾斜</i>与<span style="font-style: italic; color: blue;">文字</span></p>'),
    '<p>斜体和倾斜与<span style="color: blue;">文字</span></p>'
  );
});

test("stripInlineDataTypeFromSiyuanDom removes only target token and unwraps when empty", async () => {
  const { stripInlineDataTypeFromSiyuanDom } = await import("../src/utils/text-style-remover.ts");

  assert.equal(
    stripInlineDataTypeFromSiyuanDom('<div data-node-id="1"><span data-type="strong">粗体</span></div>', "strong"),
    '<div data-node-id="1">粗体</div>'
  );
  assert.equal(
    stripInlineDataTypeFromSiyuanDom('<div data-node-id="1"><span data-type="strong em">粗斜体</span></div>', "strong"),
    '<div data-node-id="1"><span data-type="em">粗斜体</span></div>'
  );
  assert.equal(
    stripInlineDataTypeFromSiyuanDom('<div data-node-id="1"><span data-type="strong em">粗斜体</span></div>', "em"),
    '<div data-node-id="1"><span data-type="strong">粗斜体</span></div>'
  );
  assert.equal(
    stripInlineDataTypeFromSiyuanDom('<div data-node-id="1"><span data-type="em">斜体</span></div>', "em"),
    '<div data-node-id="1">斜体</div>'
  );
});
