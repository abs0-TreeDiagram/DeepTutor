/**
 * GFM table detection and separation for card-sized Markdown.
 *
 * Card stems are rendered through `InlineMarkdown`, which only switches to the
 * rich renderer for maths, emphasis, code and links. A stem whose only markup
 * is a table therefore used to reach the learner as raw `|` rows, pipes and
 * dashes included. These helpers let that renderer recognise and lay out a
 * table without turning every one-line stem into a block document.
 */

import type { Nodes, Root } from "mdast";
import type {} from "mdast-util-to-hast";
import type {} from "remark-math";
import type { Processor } from "unified";

import { mapMarkdownProse } from "./markdown-fences";

// The row GFM reads as a table header separator: cells of hyphens with
// optional alignment colons, at least one pipe somewhere on the line.
const TABLE_DELIMITER_ROW_REGEX =
  /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

function isTableDelimiterRow(line: string): boolean {
  return (
    line.includes("|") &&
    line.includes("-") &&
    TABLE_DELIMITER_ROW_REGEX.test(line)
  );
}

/** Does this string contain a GFM table? */
export function hasMarkdownTable(content: string): boolean {
  if (!content || !content.includes("|")) return false;
  return String(content).split("\n").some(isTableDelimiterRow);
}

// GFM divides a row into cells before remark-math can see the inline spans.
// Markdown's \| escape is a *double* bar in TeX. Keep the original source
// offsets and notation (including array column specifications) through parsing.
const CODE_OR_MATH =
  /(`+)[^`\n]+?\1|(?<!\\)(\${1,2})(?!\$|\d[\d,.]*\s*\|\s*\$)(?:\\.|[^\\`$\n])+\2(?!\$)/g;

function maskTableMath(text: string, marker: string): string {
  const lines = text.split("\n");
  for (let i = 1; i < lines.length; i++) {
    if (!isTableDelimiterRow(lines[i].replace(/^(?:\s*>\s*)+/, ""))) continue;
    const maskRow = (line: string) =>
      line.replace(CODE_OR_MATH, (span, code) =>
        code ? span : span.replaceAll("|", marker),
      );
    lines[i - 1] = maskRow(lines[i - 1]);
    while (lines[i + 1]?.includes("|")) {
      i++;
      lines[i] = maskRow(lines[i]);
    }
  }
  return lines.join("\n");
}

export function remarkTableMath(this: Processor<Root>) {
  const parse = this.parser;
  if (!parse) return;
  this.parser = (text, file) => {
    if (!text.includes("|") || !text.includes("$")) return parse(text, file);
    const marker = ["\uE001", "\uE002", "\uE003"].find(ch => !text.includes(ch));
    if (!marker) return parse(text, file);
    const masked = mapMarkdownProse(text, part => maskTableMath(part, marker));
    if (masked === text) return parse(text, file);

    const root = parse(masked, file);
    const restore = (node: Nodes) => {
      if ("children" in node) node.children.forEach(restore);
      if ("value" in node && node.value.includes(marker)) {
        node.value = node.value.replaceAll(marker, "|");
        // remark-math also stores the text that rehype-katex consumes here.
        if (node.type === "inlineMath" && node.data) {
          node.data.hChildren = [{ type: "text", value: node.value }];
        }
      }
    };
    restore(root);
    return root;
  };
}

/**
 * Put a blank line after every table.
 *
 * GFM has no end marker for a table: it keeps consuming lines as rows until a
 * blank line or a new block starts. A tutor often writes the question right
 * under the table ("…如下：\n| a | b |\n|---|---|\n| 1 | 2 |\n下列说法…"), so that
 * closing sentence was parsed as one more single-cell row. Separating the
 * table restores it as the paragraph it was written as.
 */
export function separateMarkdownTables(content: string): string {
  if (!content || !content.includes("|")) return content;
  return mapMarkdownProse(content, separateProseTables);
}

function separateProseTables(content: string): string {
  const lines = content.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    out.push(line);
    if (!isTableDelimiterRow(line) || i === 0 || !lines[i - 1].includes("|"))
      continue;

    // Consume the body rows that visibly belong to this table.
    let row = i + 1;
    while (row < lines.length && lines[row].includes("|")) {
      out.push(lines[row]);
      row++;
    }
    if (row < lines.length && lines[row].trim() !== "") out.push("");
    i = row - 1;
  }

  return out.join("\n");
}
