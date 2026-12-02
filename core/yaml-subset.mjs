/**
 * Strict zero-dependency YAML 1.2 subset parser and Markdown frontmatter extractor.
 * Supports block mappings, nested mappings, block sequences (scalars and nested maps),
 * quoted and plain scalars, numbers, booleans, null, empty []/{}, simple inline scalar
 * arrays, and literal/folded block scalars (| and >).
 * Rejects tab indentation, duplicate mapping keys, unclosed quotes, and unquoted {{...}}.
 */

function stripComment(line, lineNumber, sourceLabel) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inSingle) {
      if (ch === "'") {
        if (line[i + 1] === "'") {
          i += 1;
        } else {
          inSingle = false;
        }
      }
      continue;
    }
    if (inDouble) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
    } else if (ch === '"') {
      inDouble = true;
    } else if (ch === "#" && (i === 0 || line[i - 1] === " ")) {
      return line.slice(0, i);
    }
  }
  if (inSingle || inDouble) {
    throw new Error(`${sourceLabel}:${lineNumber}: Unclosed string quote`);
  }
  return line;
}

function trySplitKeyValue(trimmed, lineNumber, sourceLabel) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (inSingle) {
      if (ch === "'" && trimmed[i + 1] === "'") {
        i += 1;
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
    } else if (ch === '"') {
      inDouble = true;
    } else if (ch === ":" && (i + 1 === trimmed.length || trimmed[i + 1] === " ")) {
      const rawKey = trimmed.slice(0, i).trim();
      const rawVal = trimmed.slice(i + 1).trim();
      if (!rawKey) {
        throw new Error(`${sourceLabel}:${lineNumber}: Empty mapping key`);
      }
      const key = parseScalar(rawKey, lineNumber, sourceLabel);
      if (typeof key !== "string" || key.length === 0) {
        throw new Error(`${sourceLabel}:${lineNumber}: Mapping key must be a non-empty string`);
      }
      return { key, rawVal };
    }
  }
  return null;
}

function splitKeyValue(trimmed, lineNumber, sourceLabel) {
  const pair = trySplitKeyValue(trimmed, lineNumber, sourceLabel);
  if (!pair) {
    throw new Error(`${sourceLabel}:${lineNumber}: Expected mapping "key: value", got "${trimmed}"`);
  }
  return pair;
}

function unescapeDoubleQuoted(raw, lineNumber, sourceLabel) {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    i += 1;
    if (i >= raw.length) {
      throw new Error(`${sourceLabel}:${lineNumber}: Trailing backslash in double-quoted string`);
    }
    const esc = raw[i];
    switch (esc) {
      case '"':
        out += '"';
        break;
      case "\\":
        out += "\\";
        break;
      case "/":
        out += "/";
        break;
      case "n":
        out += "\n";
        break;
      case "r":
        out += "\r";
        break;
      case "t":
        out += "\t";
        break;
      case "u": {
        const hex = raw.slice(i + 1, i + 5);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
          throw new Error(`${sourceLabel}:${lineNumber}: Invalid \\uXXXX escape`);
        }
        out += String.fromCharCode(Number.parseInt(hex, 16));
        i += 4;
        break;
      }
      default:
        throw new Error(`${sourceLabel}:${lineNumber}: Unsupported escape "\\${esc}"`);
    }
  }
  return out;
}

function parseInlineArray(raw, lineNumber, sourceLabel) {
  const inner = raw.slice(1, -1).trim();
  if (inner === "") {
    return [];
  }
  const items = [];
  let token = "";
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (inSingle) {
      token += ch;
      if (ch === "'" && inner[i + 1] === "'") {
        token += inner[i + 1];
        i += 1;
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      token += ch;
      if (ch === "\\" && i + 1 < inner.length) {
        token += inner[i + 1];
        i += 1;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      token += ch;
    } else if (ch === '"') {
      inDouble = true;
      token += ch;
    } else if (ch === ",") {
      const trimmed = token.trim();
      if (!trimmed) {
        throw new Error(`${sourceLabel}:${lineNumber}: Empty item in inline array`);
      }
      items.push(parseScalar(trimmed, lineNumber, sourceLabel));
      token = "";
    } else {
      token += ch;
    }
  }
  const last = token.trim();
  if (!last) {
    throw new Error(`${sourceLabel}:${lineNumber}: Trailing comma in inline array`);
  }
  items.push(parseScalar(last, lineNumber, sourceLabel));
  return items;
}

function parseScalar(raw, lineNumber, sourceLabel) {
  const s = raw.trim();
  if (s === "" || s === "null" || s === "~") {
    return null;
  }
  if (s === "true") {
    return true;
  }
  if (s === "false") {
    return false;
  }
  if (s === "{}") {
    return {};
  }
  if (s === "[]") {
    return [];
  }
  if (s.startsWith('"')) {
    if (!s.endsWith('"') || s.length < 2) {
      throw new Error(`${sourceLabel}:${lineNumber}: Malformed double-quoted scalar`);
    }
    return unescapeDoubleQuoted(s.slice(1, -1), lineNumber, sourceLabel);
  }
  if (s.startsWith("'")) {
    if (!s.endsWith("'") || s.length < 2) {
      throw new Error(`${sourceLabel}:${lineNumber}: Malformed single-quoted scalar`);
    }
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.startsWith("[") && s.endsWith("]")) {
    return parseInlineArray(s, lineNumber, sourceLabel);
  }
  if (s.startsWith("{") || s.startsWith("[")) {
    throw new Error(
      `${sourceLabel}:${lineNumber}: Unsupported or unquoted flow collection (quote placeholders like "{{TOKEN}}")`
    );
  }
  if (/^-?(0|[1-9][0-9]*)$/.test(s)) {
    return Number.parseInt(s, 10);
  }
  if (/^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$/.test(s)) {
    return Number.parseFloat(s);
  }
  return s;
}

function isBlockScalarIndicator(rawVal) {
  return rawVal === "|" || rawVal === "|-" || rawVal === "|+" || rawVal === ">" || rawVal === ">-" || rawVal === ">+";
}

function splitRawLines(text) {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  if (normalized.endsWith("\n")) {
    lines.pop();
  }
  return lines;
}

function readNextToken(rawLines, startIndex, sourceLabel) {
  let idx = startIndex;
  while (idx < rawLines.length) {
    const lineNumber = idx + 1;
    const rawLine = rawLines[idx];
    const indentMatch = rawLine.match(/^[ \t]*/);
    const leading = indentMatch ? indentMatch[0] : "";
    if (leading.includes("\t")) {
      throw new Error(`${sourceLabel}:${lineNumber}: Tabs are forbidden in YAML indentation`);
    }
    const stripped = stripComment(rawLine, lineNumber, sourceLabel);
    const trimmed = stripped.trim();
    idx += 1;
    if (trimmed === "") {
      continue;
    }
    if ((trimmed === "---" || trimmed === "...") && leading.length === 0) {
      continue;
    }
    return {
      token: {
        lineNumber,
        indent: leading.length,
        trimmed,
        rawLine,
      },
      nextIndex: idx,
    };
  }
  return { token: null, nextIndex: rawLines.length };
}

function parseBlockScalar(rawLines, startIndex, parentIndent, indicator, sourceLabel) {
  const mode = indicator[0]; // '|' or '>'
  const chomp = indicator.slice(1); // '' or '-' or '+'
  const collected = [];
  let blockIndent = null;
  let i = startIndex;

  while (i < rawLines.length) {
    const rawLine = rawLines[i];
    if (/^[ ]*$/.test(rawLine)) {
      collected.push({ isBlank: true, rawLine });
      i += 1;
      continue;
    }
    const indentMatch = rawLine.match(/^[ \t]*/);
    const leading = indentMatch ? indentMatch[0] : "";
    const leadingSpaces = rawLine.match(/^ */)[0].length;
    if (blockIndent === null) {
      if (leadingSpaces <= parentIndent) {
        if (leading.includes("\t") && leadingSpaces === parentIndent) {
          throw new Error(`${sourceLabel}:${i + 1}: Tabs are forbidden in YAML indentation`);
        }
        break;
      }
      blockIndent = leadingSpaces;
    } else if (leadingSpaces < blockIndent) {
      break;
    }
    collected.push({ isBlank: false, content: rawLine.slice(blockIndent) });
    i += 1;
  }

  let trailingBlanks = 0;
  while (collected.length > 0 && collected[collected.length - 1].isBlank) {
    collected.pop();
    trailingBlanks += 1;
  }

  const contentLines = collected.map((entry) => {
    if (!entry.isBlank) {
      return entry.content;
    }
    return blockIndent !== null && entry.rawLine.length > blockIndent
      ? entry.rawLine.slice(blockIndent)
      : "";
  });

  if (contentLines.length === 0) {
    return {
      value: chomp === "+" ? "\n".repeat(trailingBlanks) : "",
      nextIndex: i,
    };
  }

  let joined;
  if (mode === ">") {
    let out = "";
    for (let idx = 0; idx < contentLines.length; idx += 1) {
      const line = contentLines[idx];
      if (idx === 0) {
        out += line;
      } else if (line === "") {
        out += "\n";
      } else if (contentLines[idx - 1] === "") {
        out += `\n${line}`;
      } else {
        out += ` ${line}`;
      }
    }
    joined = out;
  } else {
    joined = contentLines.join("\n");
  }

  if (chomp === "+") {
    joined += "\n".repeat(1 + trailingBlanks);
  } else if (chomp !== "-") {
    joined += "\n";
  }
  return { value: joined, nextIndex: i };
}

function parseBlockValue(rawLines, index, parentIndent, sourceLabel, allowSameIndentSeq = false) {
  const peek = readNextToken(rawLines, index, sourceLabel);
  if (!peek.token) {
    return { value: null, nextIndex: index };
  }
  const next = peek.token;
  const isSeqStart = next.trimmed === "-" || next.trimmed.startsWith("- ");
  if (isSeqStart && (next.indent > parentIndent || (allowSameIndentSeq && next.indent === parentIndent))) {
    return parseSequence(rawLines, index, next.indent, sourceLabel);
  }
  if (next.indent <= parentIndent) {
    return { value: null, nextIndex: index };
  }
  if (isSeqStart) {
    return parseSequence(rawLines, index, next.indent, sourceLabel);
  }
  return parseMapping(rawLines, index, next.indent, sourceLabel);
}

function parseSequence(rawLines, startIndex, seqIndent, sourceLabel) {
  const arr = [];
  let i = startIndex;

  while (i < rawLines.length) {
    const peek = readNextToken(rawLines, i, sourceLabel);
    if (!peek.token) {
      i = peek.nextIndex;
      break;
    }
    const tok = peek.token;
    if (tok.indent < seqIndent) {
      break;
    }
    if (tok.indent > seqIndent) {
      throw new Error(`${sourceLabel}:${tok.lineNumber}: Unexpected sequence indentation (${tok.indent} > ${seqIndent})`);
    }
    if (tok.trimmed !== "-" && !tok.trimmed.startsWith("- ")) {
      break;
    }

    const afterDash = tok.trimmed.slice(1).trim();
    if (afterDash === "") {
      const child = parseBlockValue(rawLines, peek.nextIndex, seqIndent, sourceLabel, false);
      arr.push(child.value);
      i = child.nextIndex;
      continue;
    }

    if (isBlockScalarIndicator(afterDash)) {
      const blk = parseBlockScalar(rawLines, peek.nextIndex, seqIndent, afterDash, sourceLabel);
      arr.push(blk.value);
      i = blk.nextIndex;
      continue;
    }

    const inlineMapping = trySplitKeyValue(afterDash, tok.lineNumber, sourceLabel);
    if (inlineMapping) {
      // Inline mapping entry inside a sequence item: "- key: val"
      const obj = {};
      const itemIndent = tok.indent + 2;
      const { key, rawVal } = inlineMapping;
      i = peek.nextIndex;
      if (isBlockScalarIndicator(rawVal)) {
        const blk = parseBlockScalar(rawLines, i, itemIndent, rawVal, sourceLabel);
        obj[key] = blk.value;
        i = blk.nextIndex;
      } else if (rawVal === "") {
        const child = parseBlockValue(rawLines, i, itemIndent, sourceLabel, true);
        obj[key] = child.value;
        i = child.nextIndex;
      } else {
        obj[key] = parseScalar(rawVal, tok.lineNumber, sourceLabel);
      }

      // Consume remaining keys at itemIndent belonging to this same list-item object.
      while (i < rawLines.length) {
        const subPeek = readNextToken(rawLines, i, sourceLabel);
        if (!subPeek.token) {
          i = subPeek.nextIndex;
          break;
        }
        const subTok = subPeek.token;
        if (subTok.indent < itemIndent) {
          break;
        }
        if (subTok.indent > itemIndent) {
          throw new Error(`${sourceLabel}:${subTok.lineNumber}: Unexpected indentation inside sequence mapping`);
        }
        if (subTok.trimmed === "-" || subTok.trimmed.startsWith("- ")) {
          break;
        }
        const subKv = splitKeyValue(subTok.trimmed, subTok.lineNumber, sourceLabel);
        if (Object.hasOwn(obj, subKv.key)) {
          throw new Error(`${sourceLabel}:${subTok.lineNumber}: Duplicate key "${subKv.key}"`);
        }
        i = subPeek.nextIndex;
        if (isBlockScalarIndicator(subKv.rawVal)) {
          const blk = parseBlockScalar(rawLines, i, itemIndent, subKv.rawVal, sourceLabel);
          obj[subKv.key] = blk.value;
          i = blk.nextIndex;
        } else if (subKv.rawVal === "") {
          const child = parseBlockValue(rawLines, i, itemIndent, sourceLabel, true);
          obj[subKv.key] = child.value;
          i = child.nextIndex;
        } else {
          obj[subKv.key] = parseScalar(subKv.rawVal, subTok.lineNumber, sourceLabel);
        }
      }
      arr.push(obj);
      continue;
    }

    arr.push(parseScalar(afterDash, tok.lineNumber, sourceLabel));
    i = peek.nextIndex;
  }

  return { value: arr, nextIndex: i };
}

function parseMapping(rawLines, startIndex, mapIndent, sourceLabel) {
  const obj = {};
  let i = startIndex;

  while (i < rawLines.length) {
    const peek = readNextToken(rawLines, i, sourceLabel);
    if (!peek.token) {
      i = peek.nextIndex;
      break;
    }
    const tok = peek.token;
    if (tok.indent < mapIndent) {
      break;
    }
    if (tok.indent > mapIndent) {
      throw new Error(`${sourceLabel}:${tok.lineNumber}: Unexpected mapping indentation (${tok.indent} > ${mapIndent})`);
    }
    if (tok.trimmed === "-" || tok.trimmed.startsWith("- ")) {
      break;
    }

    const { key, rawVal } = splitKeyValue(tok.trimmed, tok.lineNumber, sourceLabel);
    if (Object.hasOwn(obj, key)) {
      throw new Error(`${sourceLabel}:${tok.lineNumber}: Duplicate mapping key "${key}"`);
    }
    i = peek.nextIndex;

    if (isBlockScalarIndicator(rawVal)) {
      const blk = parseBlockScalar(rawLines, i, mapIndent, rawVal, sourceLabel);
      obj[key] = blk.value;
      i = blk.nextIndex;
    } else if (rawVal === "") {
      const child = parseBlockValue(rawLines, i, mapIndent, sourceLabel, true);
      obj[key] = child.value;
      i = child.nextIndex;
    } else {
      obj[key] = parseScalar(rawVal, tok.lineNumber, sourceLabel);
    }
  }

  return { value: obj, nextIndex: i };
}

export function parseYaml(text, sourceLabel = "<yaml>") {
  const rawLines = splitRawLines(text);
  const firstPeek = readNextToken(rawLines, 0, sourceLabel);
  if (!firstPeek.token) {
    return null;
  }
  const first = firstPeek.token;
  if (first.indent !== 0) {
    throw new Error(`${sourceLabel}:${first.lineNumber}: Root YAML element must start at column 0`);
  }
  const result =
    first.trimmed === "-" || first.trimmed.startsWith("- ")
      ? parseSequence(rawLines, 0, 0, sourceLabel)
      : parseMapping(rawLines, 0, 0, sourceLabel);

  const trailing = readNextToken(rawLines, result.nextIndex, sourceLabel);
  if (trailing.token) {
    const leftover = trailing.token;
    throw new Error(`${sourceLabel}:${leftover.lineNumber}: Unexpected trailing YAML token "${leftover.trimmed}"`);
  }
  return result.value;
}

export function extractFrontmatter(markdownText, sourceLabel = "<markdown>") {
  const normalized = markdownText.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!normalized.startsWith("---\n")) {
    throw new Error(`${sourceLabel}: Missing opening YAML frontmatter delimiter "---" on line 1`);
  }
  const closeIdx = normalized.indexOf("\n---", 3);
  if (closeIdx === -1) {
    throw new Error(`${sourceLabel}: Missing closing YAML frontmatter delimiter "---"`);
  }
  const afterClose = normalized.slice(closeIdx + 4);
  if (afterClose.length > 0 && !afterClose.startsWith("\n")) {
    throw new Error(`${sourceLabel}: Invalid closing YAML frontmatter delimiter`);
  }
  const yamlBlock = normalized.slice(4, closeIdx);
  return parseYaml(yamlBlock, `${sourceLabel} (frontmatter)`);
}

function serializeScalar(val) {
  if (val === null || val === undefined) {
    return "null";
  }
  if (typeof val === "boolean" || typeof val === "number") {
    return String(val);
  }
  return JSON.stringify(String(val));
}

function serializeMappingLines(obj, indent) {
  const pad = " ".repeat(indent);
  const lines = [];
  for (const [key, val] of Object.entries(obj)) {
    if (val === undefined) {
      continue;
    }
    if (Array.isArray(val)) {
      if (val.length === 0) {
        lines.push(`${pad}${key}: []`);
      } else {
        lines.push(`${pad}${key}:`);
        for (const item of val) {
          if (item !== null && typeof item === "object" && !Array.isArray(item)) {
            const entries = Object.entries(item).filter(([, v]) => v !== undefined);
            if (entries.length === 0) {
              lines.push(`${pad}  - {}`);
              continue;
            }
            const [firstKey, firstVal] = entries[0];
            if (firstVal !== null && typeof firstVal === "object") {
              if (Array.isArray(firstVal) && firstVal.length === 0) {
                lines.push(`${pad}  - ${firstKey}: []`);
              } else if (!Array.isArray(firstVal) && Object.keys(firstVal).length === 0) {
                lines.push(`${pad}  - ${firstKey}: {}`);
              } else {
                lines.push(`${pad}  - ${firstKey}:`);
                if (Array.isArray(firstVal)) {
                  for (const sub of firstVal) {
                    lines.push(`${pad}      - ${serializeScalar(sub)}`);
                  }
                } else {
                  lines.push(...serializeMappingLines(firstVal, indent + 6));
                }
              }
            } else {
              lines.push(`${pad}  - ${firstKey}: ${serializeScalar(firstVal)}`);
            }
            for (const [subKey, subVal] of entries.slice(1)) {
              lines.push(...serializeMappingLines({ [subKey]: subVal }, indent + 4));
            }
          } else if (Array.isArray(item)) {
            if (item.length === 0) {
              lines.push(`${pad}  - []`);
            } else {
              lines.push(`${pad}  -`);
              for (const sub of item) {
                lines.push(`${pad}    - ${serializeScalar(sub)}`);
              }
            }
          } else {
            lines.push(`${pad}  - ${serializeScalar(item)}`);
          }
        }
      }
    } else if (val !== null && typeof val === "object") {
      const childKeys = Object.entries(val).filter(([, v]) => v !== undefined);
      if (childKeys.length === 0) {
        lines.push(`${pad}${key}: {}`);
      } else {
        lines.push(`${pad}${key}:`);
        lines.push(...serializeMappingLines(val, indent + 2));
      }
    } else {
      lines.push(`${pad}${key}: ${serializeScalar(val)}`);
    }
  }
  return lines;
}

/**
 * Serializes a plain JavaScript object into strict YAML compatible with parseYaml().
 */
export function serializeYaml(obj, { headerComment = null } = {}) {
  const lines = [];
  if (headerComment) {
    lines.push(`# ${headerComment}`);
  }
  lines.push(...serializeMappingLines(obj, 0));
  return `${lines.join("\n")}\n`;
}
