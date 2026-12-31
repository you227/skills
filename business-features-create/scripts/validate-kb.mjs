#!/usr/bin/env node
// 校验当前仓库的 .agent 业务知识库与 AGENTS.md 入口。
// 零第三方依赖：使用 Node 内置模块和一个受限 YAML 子集解析器。
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const START_MARKER = "<!-- business-features-create:start -->";
const END_MARKER = "<!-- business-features-create:end -->";
const README_SINGLE_SECTIONS = [
  "业务概览",
  "角色与权限",
  "业务对象与状态",
  "核心流程",
  "业务规则",
  "接口与数据契约",
  "代码导航",
  "跨域关系与关键约束",
  "边界与易错点",
  "待确认 / 当前目录代码未体现",
];
const README_PARENT_SECTIONS = [
  "业务概览",
  "角色与权限",
  "业务对象与状态",
  "核心流程",
  "子文档",
  "代码导航",
  "跨域关系与关键约束",
  "边界与易错点",
  "待确认 / 当前目录代码未体现",
];
const SUBDOC_SECTIONS = [
  "核心流程",
  "业务规则",
  "接口与数据契约",
  "代码导航",
  "边界与易错点",
  "待确认 / 当前目录代码未体现",
];
const ALL_KNOWN_SECTIONS = [...new Set([...README_SINGLE_SECTIONS, ...README_PARENT_SECTIONS, ...SUBDOC_SECTIONS])];

const errors = [];
const warnings = [];
const stats = {
  features: 0,
  docs: 0,
  subdocs: 0,
  localLinks: 0,
};

function fail(category, message) {
  errors.push(`[${category}] ${message}`);
}

function warn(category, message) {
  warnings.push(`[${category}] ${message}`);
}

function toPosix(filePath) {
  return filePath.split(path.sep).join("/");
}

function collectArgs() {
  const args = process.argv.slice(2);
  let rootArg = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--root") {
      rootArg = args[++i];
      if (!rootArg) {
        console.error("用法: node validate-kb.mjs [--root <仓库根目录>]");
        process.exit(2);
      }
    } else if (args[i] === "--help" || args[i] === "-h") {
      console.log("用法: node validate-kb.mjs [--root <仓库根目录>]");
      process.exit(0);
    } else {
      console.error(`未知参数: ${args[i]}`);
      console.error("用法: node validate-kb.mjs [--root <仓库根目录>]");
      process.exit(2);
    }
  }
  return rootArg ? path.resolve(rootArg) : process.cwd();
}

// ---------- 受限 YAML 解析器 ----------
// 支持：缩进映射、块列表、单行标量（可带引号）、空列表 []、简单行内列表 [a, b]。
// 不支持：对象列表、多行字符串、锚点、标签。遇到不支持的结构会报错，避免误解析。
function stripYamlComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (quote === '"' && ch === "\\") {
        i++;
      } else if (ch === quote) {
        if (quote === "'" && line[i + 1] === "'") {
          i++;
        } else {
          quote = null;
        }
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line;
}

function parseYamlScalar(raw) {
  const value = raw.trim();
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    try {
      return JSON.parse(value);
    } catch {
      return value.slice(1, -1);
    }
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  return value;
}

function parseYamlInlineValue(raw) {
  const value = raw.trim();
  if (value === "[]") return [];
  if (value.startsWith("[") && value.endsWith("]")) {
    const inner = value.slice(1, -1).trim();
    if (!inner) return [];
    const parts = [];
    let current = "";
    let quote = null;
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i];
      if (quote) {
        current += ch;
        if (quote === '"' && ch === "\\" && i + 1 < inner.length) {
          current += inner[++i];
        } else if (ch === quote) {
          if (quote === "'" && inner[i + 1] === "'") {
            current += inner[++i];
          } else {
            quote = null;
          }
        }
      } else if (ch === '"' || ch === "'") {
        quote = ch;
        current += ch;
      } else if (ch === ",") {
        parts.push(parseYamlScalar(current));
        current = "";
      } else {
        current += ch;
      }
    }
    parts.push(parseYamlScalar(current));
    return parts.filter((item) => String(item).trim() !== "");
  }
  return parseYamlScalar(value);
}

function parseYaml(text) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const tokens = [];
  lines.forEach((rawLine, index) => {
    if (!rawLine.trim()) return;
    if (/^\s*#/.test(rawLine)) return;
    if (rawLine.includes("\t")) {
      throw new Error(`第 ${index + 1} 行包含 Tab，请用空格缩进`);
    }
    const indent = rawLine.match(/^ */)[0].length;
    const content = stripYamlComment(rawLine.slice(indent)).trimEnd();
    if (!content.trim()) return;
    tokens.push({ indent, content, line: index + 1 });
  });

  if (tokens.length === 0) {
    throw new Error("文件为空");
  }

  let cursor = 0;
  const tokenInfo = (token) => `第 ${token.line} 行`;

  function parseBlock(indent) {
    const token = tokens[cursor];
    if (!token || token.indent < indent) return null;
    if (token.indent > indent) {
      throw new Error(`${tokenInfo(token)}缩进不一致`);
    }
    if (token.content === "-" || token.content.startsWith("- ")) {
      return parseSequence(indent);
    }
    return parseMapping(indent);
  }

  function parseSequence(indent) {
    const result = [];
    while (cursor < tokens.length) {
      const token = tokens[cursor];
      if (token.indent < indent) break;
      if (token.indent > indent) {
        throw new Error(`${tokenInfo(token)}不支持列表项内嵌结构`);
      }
      if (!(token.content === "-" || token.content.startsWith("- "))) break;
      const itemText = token.content.slice(1).trim();
      if (!itemText) {
        throw new Error(`${tokenInfo(token)}列表项不能为空`);
      }
      result.push(parseYamlInlineValue(itemText));
      cursor++;
    }
    return result;
  }

  function parseMapping(indent) {
    const result = {};
    while (cursor < tokens.length) {
      const token = tokens[cursor];
      if (token.indent < indent) break;
      if (token.indent > indent) {
        throw new Error(`${tokenInfo(token)}缩进不一致`);
      }
      if (token.content === "-" || token.content.startsWith("- ")) break;
      const match = /^([A-Za-z0-9_.-]+):(?:\s*(.*))?$/.exec(token.content);
      if (!match) {
        throw new Error(`${tokenInfo(token)}无法解析映射行: ${token.content}`);
      }
      const key = match[1];
      const rest = match[2] ?? "";
      if (Object.prototype.hasOwnProperty.call(result, key)) {
        throw new Error(`${tokenInfo(token)}键重复: ${key}`);
      }
      cursor++;
      if (rest === "") {
        const next = tokens[cursor];
        if (next && next.indent > indent) {
          result[key] = parseBlock(next.indent);
        } else {
          result[key] = null;
        }
      } else {
        result[key] = parseYamlInlineValue(rest);
      }
    }
    return result;
  }

  const rootValue = parseBlock(tokens[0].indent);
  if (tokens[0].indent !== 0) {
    throw new Error(`${tokenInfo(tokens[0])}顶层不能缩进`);
  }
  if (cursor < tokens.length) {
    throw new Error(`${tokenInfo(tokens[cursor])}缩进或结构无法解析`);
  }
  return rootValue;
}

// ---------- 路径与链接工具 ----------
function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim() !== "";
}

function validateRepoRelativePath(raw) {
  if (!isNonEmptyString(raw)) return "必须是非空字符串";
  if (raw.includes("\\")) return "必须使用正斜杠 /";
  if (/^[A-Za-z]:/.test(raw)) return "不能是 Windows 绝对路径";
  if (raw.startsWith("/")) return "不能是绝对路径";
  const trimmed = raw.replace(/\/+$/, "");
  if (!trimmed) return "不能指向文件系统根";
  for (const segment of trimmed.split("/")) {
    if (segment === "" || segment === "." || segment === "..") {
      return "路径不能为空段、包含 . 或 ..";
    }
  }
  return null;
}

function isInsideRoot(rootReal, targetPath) {
  const relative = path.relative(rootReal, targetPath);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function parseLinkTarget(raw) {
  let target = raw.trim();
  if (target.startsWith("<")) {
    const end = target.indexOf(">");
    if (end !== -1) return target.slice(1, end);
  }
  target = target.replace(/\s+(?:"[^"]*"|'[^']*')\s*$/, "");
  return target.trim();
}

function extractMarkdownLinks(content) {
  const links = [];
  const pattern = /(!?)\[[^\]]*\]\(([^)\n]+)\)/g;
  let match;
  while ((match = pattern.exec(content)) !== null) {
    links.push({ image: match[1] === "!", raw: match[2] });
  }
  return links;
}

function checkLinksInContent(content, docAbs, rootReal, category) {
  let localCount = 0;
  for (const link of extractMarkdownLinks(content)) {
    const target = parseLinkTarget(link.raw);
    if (!target || target.startsWith("#")) continue;
    if (/^[A-Za-z]:[\\/]/.test(target)) {
      fail(category, `不允许绝对路径链接: ${target}`);
      continue;
    }
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(target)) continue; // 外部链接
    if (target.includes("\\")) {
      fail(category, `链接必须使用正斜杠 /: ${target}`);
      continue;
    }
    const withoutFragment = target.split("#")[0].split("?")[0];
    if (!withoutFragment) continue;
    if (withoutFragment.startsWith("/")) {
      fail(category, `不允许仓库根绝对链接，请用相对路径: ${target}`);
      continue;
    }
    let decoded;
    try {
      decoded = decodeURIComponent(withoutFragment);
    } catch {
      fail(category, `链接包含无法解码的转义: ${target}`);
      continue;
    }
    const resolved = path.resolve(path.dirname(docAbs), decoded);
    if (!isInsideRoot(rootReal, resolved)) {
      fail(category, `链接指向仓库外: ${target}`);
      continue;
    }
    if (!fs.existsSync(resolved)) {
      fail(category, `链接目标不存在: ${target}`);
      continue;
    }
    try {
      const realTarget = fs.realpathSync(resolved);
      if (!isInsideRoot(rootReal, realTarget)) {
        fail(category, `链接经符号链接指向仓库外: ${target}`);
        continue;
      }
    } catch {
      // existsSync 已通过，realpath 失败时按普通错误处理
      fail(category, `无法解析链接目标: ${target}`);
      continue;
    }
    localCount++;
  }
  return localCount;
}

function hasLocalMarkdownLink(content) {
  return extractMarkdownLinks(content).some((link) => {
    const target = parseLinkTarget(link.raw);
    if (!target || target.startsWith("#")) return false;
    if (/^[A-Za-z]:[\\/]/.test(target)) return false;
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(target)) return false;
    return true;
  });
}

function listMarkdownFiles(dir) {
  const result = [];
  if (!fs.existsSync(dir)) return result;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        result.push(full);
      }
    }
  }
  return result;
}

function hasMarkdownTable(content) {
  return content
    .split(/\r?\n/)
    .some((line) => line.trim().startsWith("|") && line.includes("|"));
}

function extractSections(content) {
  const sections = new Map();
  const matches = [...content.matchAll(/^##[ \t]+(.+?)[ \t]*$/gm)];
  for (let i = 0; i < matches.length; i++) {
    const title = matches[i][1].trim();
    const start = matches[i].index + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : content.length;
    sections.set(title, content.slice(start, end).trim());
  }
  return sections;
}

function lineNumberOf(content, index) {
  return content.slice(0, index).split(/\r?\n/).length;
}

// ---------- 主流程 ----------
const root = collectArgs();
if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
  console.error(`根目录不存在: ${root}`);
  process.exit(2);
}
const rootReal = fs.realpathSync(root);
const manifestAbs = path.join(root, ".agent", "manifest.yaml");
const featuresDirAbs = path.join(root, ".agent", "features");

if (!fs.existsSync(manifestAbs)) {
  fail("manifest", `找不到 ${toPosix(path.relative(root, manifestAbs))}`);
  finish();
}

let manifest;
try {
  const rawManifest = fs.readFileSync(manifestAbs, "utf8");
  manifest = parseYaml(rawManifest);
} catch (error) {
  fail("manifest", `YAML 解析失败: ${error.message}`);
  finish();
}

if (!isPlainObject(manifest)) {
  fail("manifest", "顶层必须是映射");
  finish();
}

if (String(manifest.version ?? "") !== "1") {
  fail("manifest", `version 必须为 1，当前为 ${JSON.stringify(manifest.version)}`);
}
if (manifest.language !== undefined && !isNonEmptyString(manifest.language)) {
  fail("manifest", "language 必须是非空字符串");
}
if (!isPlainObject(manifest.features) || Object.keys(manifest.features).length === 0) {
  fail("manifest", "features 必须是非空映射");
  finish();
}

const featureIds = Object.keys(manifest.features);
const featureIdSet = new Set(featureIds);
const registeredDocs = new Map(); // 仓库相对路径 -> feature id
const readmeByFeature = new Map();
const featureInfo = new Map();
let hasGit = false;
let gitHead = null;

try {
  const inside = execFileSync("git", ["-C", root, "rev-parse", "--is-inside-work-tree"], {
    stdio: ["ignore", "pipe", "ignore"],
  })
    .toString()
    .trim();
  hasGit = inside === "true";
  if (hasGit) {
    gitHead = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], {
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  }
} catch {
  hasGit = false;
}

function checkBaselineCommit(featureId, baseline) {
  if (!hasGit) {
    warn("baseline", `${featureId}.baseline 已填写，但当前目录不是可用的 git 仓库，无法核对提交`);
    return;
  }
  try {
    execFileSync("git", ["-C", root, "cat-file", "-e", `${baseline}^{commit}`], {
      stdio: "ignore",
    });
  } catch {
    fail("baseline", `${featureId}.baseline 不是当前仓库中的有效提交: ${baseline}`);
  }
}

for (const featureId of featureIds) {
  stats.features++;
  const feature = manifest.features[featureId];
  const category = `feature:${featureId}`;

  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(featureId)) {
    fail(category, "feature id 必须是小写字母、数字和连字符");
  }
  if (!isPlainObject(feature)) {
    fail(category, "配置必须是映射");
    continue;
  }

  if (!isNonEmptyString(feature.title)) fail(category, "title 必须是非空字符串");
  if (!isNonEmptyString(feature.summary)) fail(category, "summary 必须是非空字符串");

  // docs
  const docs = [];
  if (!Array.isArray(feature.docs) || feature.docs.length === 0) {
    fail(category, "docs 必须是非空列表");
  } else {
    const seenInFeature = new Set();
    feature.docs.forEach((rawDoc, index) => {
      const label = `docs[${index}]`;
      const pathError = validateRepoRelativePath(rawDoc);
      if (pathError) {
        fail(category, `${label} ${pathError}: ${JSON.stringify(rawDoc)}`);
        return;
      }
      const normalized = rawDoc.replace(/\/+$/, "");
      if (seenInFeature.has(normalized)) {
        fail(category, `${label} 重复登记: ${normalized}`);
        return;
      }
      seenInFeature.add(normalized);
      if (!normalized.toLowerCase().endsWith(".md")) {
        fail(category, `${label} 必须是 .md 文档: ${normalized}`);
        return;
      }
      const prefix = `.agent/features/${featureId}/`;
      if (!normalized.startsWith(prefix)) {
        fail(category, `${label} 必须位于 ${prefix} 下: ${normalized}`);
        return;
      }
      const abs = path.join(root, ...normalized.split("/"));
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        fail(category, `${label} 文件不存在: ${normalized}`);
        return;
      }
      if (registeredDocs.has(normalized)) {
        fail(category, `${label} 与 ${registeredDocs.get(normalized)} 重复登记: ${normalized}`);
        return;
      }
      registeredDocs.set(normalized, featureId);
      docs.push(normalized);
    });

    const expectedReadme = `.agent/features/${featureId}/README.md`;
    if (!seenInFeature.has(expectedReadme)) {
      fail(category, `docs 必须包含 ${expectedReadme}`);
    } else {
      readmeByFeature.set(featureId, expectedReadme);
    }
  }

  // code
  const codePaths = [];
  if (!Array.isArray(feature.code) || feature.code.length === 0) {
    fail(category, "code 必须是非空列表");
  } else {
    const seenCode = new Set();
    feature.code.forEach((rawCode, index) => {
      const label = `code[${index}]`;
      const pathError = validateRepoRelativePath(rawCode);
      if (pathError) {
        fail(category, `${label} ${pathError}: ${JSON.stringify(rawCode)}`);
        return;
      }
      const normalized = rawCode.replace(/\/+$/, "");
      if (/[*?[\]{}]/.test(normalized)) {
        fail(category, `${label} 不支持通配符，只能写真实文件或目录: ${normalized}`);
        return;
      }
      if (seenCode.has(normalized)) {
        fail(category, `${label} 重复: ${normalized}`);
        return;
      }
      seenCode.add(normalized);
      const abs = path.join(root, ...normalized.split("/"));
      if (!fs.existsSync(abs)) {
        fail(category, `${label} 路径不存在: ${normalized}`);
        return;
      }
      try {
        if (!isInsideRoot(rootReal, fs.realpathSync(abs))) {
          fail(category, `${label} 经符号链接指向仓库外: ${normalized}`);
          return;
        }
      } catch {
        fail(category, `${label} 无法解析路径: ${normalized}`);
        return;
      }
      codePaths.push(normalized);
    });
  }

  // related
  const related = [];
  if (feature.related !== undefined && feature.related !== null) {
    if (!Array.isArray(feature.related)) {
      fail(category, "related 必须是列表");
    } else {
      const seenRelated = new Set();
      feature.related.forEach((item, index) => {
        if (!isNonEmptyString(item)) {
          fail(category, `related[${index}] 必须是 feature id 字符串`);
          return;
        }
        if (item === featureId) {
          fail(category, "related 不能包含自身");
          return;
        }
        if (seenRelated.has(item)) {
          warn(category, `related 重复项: ${item}`);
          return;
        }
        seenRelated.add(item);
        related.push(item);
      });
    }
  }

  // baseline
  let baseline = null;
  if (feature.baseline !== undefined && feature.baseline !== null && feature.baseline !== "") {
    if (!isNonEmptyString(feature.baseline) || !/^[0-9a-fA-F]{7,40}$/.test(feature.baseline)) {
      fail(category, `baseline 必须是 7-40 位十六进制提交哈希: ${JSON.stringify(feature.baseline)}`);
    } else {
      baseline = feature.baseline;
      checkBaselineCommit(featureId, baseline);
    }
  } else if (hasGit) {
    warn(category, "未设置 baseline，自动增量检测会降级");
  }

  featureInfo.set(featureId, { docs, codePaths, related, baseline });
}

// related 引用是否存在
for (const featureId of featureIds) {
  const info = featureInfo.get(featureId);
  if (!info) continue;
  for (const relatedId of info.related) {
    if (!featureIdSet.has(relatedId)) {
      fail(`feature:${featureId}`, `related 指向不存在的业务域: ${relatedId}`);
    }
  }
}

// features 目录下的文档必须全部登记，且只能登记在自己的目录下
const allFeatureDocs = listMarkdownFiles(featuresDirAbs);
for (const abs of allFeatureDocs) {
  const relativePosix = toPosix(path.relative(root, abs));
  if (!registeredDocs.has(relativePosix)) {
    fail("docs", `文档未登记到 manifest: ${relativePosix}`);
  }
}

// 文档内容
for (const [relativePosix, featureId] of registeredDocs.entries()) {
  stats.docs++;
  const abs = path.join(root, ...relativePosix.split("/"));
  let content;
  try {
    content = fs.readFileSync(abs, "utf8").replace(/^\uFEFF/, "");
  } catch (error) {
    fail(`doc:${relativePosix}`, `无法读取: ${error.message}`);
    continue;
  }

  const category = `doc:${relativePosix}`;
  stats.localLinks += checkLinksInContent(content, abs, rootReal, category);

  if (!/^#\s+\S/m.test(content)) {
    fail(category, "缺少 H1 标题");
  }
  if (!/^>\s+\S/m.test(content)) {
    fail(category, "缺少非空的一行定位引用（> ...）");
  }

  const isReadme = readmeByFeature.get(featureId) === relativePosix;
  const info = featureInfo.get(featureId);
  const readmePath = readmeByFeature.get(featureId);
  const subdocPaths = info ? info.docs.filter((docPath) => docPath !== readmePath) : [];
  const sections = extractSections(content);

  let requiredSections;
  if (!isReadme) {
    stats.subdocs++;
    requiredSections = SUBDOC_SECTIONS;
  } else if (subdocPaths.length > 0) {
    requiredSections = README_PARENT_SECTIONS;
  } else {
    requiredSections = README_SINGLE_SECTIONS;
  }

  for (const required of requiredSections) {
    if (!sections.has(required)) {
      fail(category, `缺少必备章节: ## ${required}`);
      continue;
    }
    if (!sections.get(required).trim()) {
      fail(category, `章节内容为空: ## ${required}`);
    }
  }

  const nav = sections.get("代码导航");
  if (nav) {
    const hasTable = nav
      .split(/\r?\n/)
      .some((line) => line.trim().startsWith("|") && line.includes("|"));
    if (!hasTable) {
      fail(category, "## 代码导航 必须包含 Markdown 表格");
    }
    if (!hasLocalMarkdownLink(nav)) {
      fail(category, "## 代码导航 至少包含一个仓库内 Markdown 链接");
    }
  }

  if (isReadme && subdocPaths.length > 0) {
    const subdocSection = sections.get("子文档");
    if (subdocSection) {
      if (!hasMarkdownTable(subdocSection)) {
        fail(category, "## 子文档 必须包含 Markdown 表格");
      }
      for (const subdocPath of subdocPaths) {
        const base = path.posix.basename(subdocPath);
        const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const linkPattern = new RegExp(`\\]\\((?:\\.\\/)?${escaped}(?:#[^)]*)?\\)`);
        if (!linkPattern.test(subdocSection)) {
          fail(category, `## 子文档 缺少对子文档的链接: ${subdocPath}`);
        }
      }
    }
  }
}

// 重复标题只给警告（例如同一文档有两个同名二级标题，提醒人工确认）
for (const [relativePosix] of registeredDocs.entries()) {
  const abs = path.join(root, ...relativePosix.split("/"));
  const content = fs.readFileSync(abs, "utf8");
  for (const sectionName of ALL_KNOWN_SECTIONS) {
    const occurrences = [...content.matchAll(new RegExp(`^##[ \\t]+${sectionName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[ \\t]*$`, "gm"))].length;
    if (occurrences > 1) {
      warn(`doc:${relativePosix}`, `章节重复出现 ${occurrences} 次: ## ${sectionName}`);
    }
  }
}

// AGENTS.md
const agentsAbs = path.join(root, "AGENTS.md");
if (!fs.existsSync(agentsAbs)) {
  fail("agents", "找不到 AGENTS.md");
} else {
  const agentsContent = fs.readFileSync(agentsAbs, "utf8").replace(/^\uFEFF/, "");
  const startCount = agentsContent.split(START_MARKER).length - 1;
  const endCount = agentsContent.split(END_MARKER).length - 1;

  if (startCount === 0 && endCount === 0) {
    fail("agents", "缺少知识库入口块标记");
  } else if (startCount !== 1 || endCount !== 1) {
    fail("agents", `入口块标记必须各出现一次，当前 start=${startCount}, end=${endCount}`);
  } else {
    const startIndex = agentsContent.indexOf(START_MARKER);
    const endIndex = agentsContent.indexOf(END_MARKER);
    if (endIndex < startIndex) {
      fail("agents", "入口块结束标记位于开始标记之前");
    } else {
      const block = agentsContent.slice(startIndex + START_MARKER.length, endIndex).trim();
      if (!block) {
        fail("agents", "知识库入口块内容为空");
      } else if (!block.includes(".agent/manifest.yaml")) {
        fail("agents", "知识库入口块没有指向 .agent/manifest.yaml");
      }
    }

    // 标记外不允许再出现业务入口标记片段
    const outside = agentsContent.slice(0, startIndex) + agentsContent.slice(endIndex + END_MARKER.length);
    if (outside.includes("business-features-create:start") || outside.includes("business-features-create:end")) {
      fail("agents", "入口块之外出现多余的业务知识库标记");
    }
  }

  if (!/^##[ \t]+项目概述[ \t]*$/m.test(agentsContent)) {
    warn("agents", "缺少“## 项目概述”章节（已有 AGENTS.md 可由人维护，不强制）");
  }
  if (!/^##[ \t]+关键规则[ \t]*$/m.test(agentsContent)) {
    warn("agents", "缺少“## 关键规则”章节（已有 AGENTS.md 可由人维护，不强制）");
  }
}

finish();

function finish() {
  if (warnings.length > 0) {
    console.log(`警告 (${warnings.length}):`);
    for (const message of warnings) console.log(`  - ${message}`);
  }
  if (errors.length > 0) {
    console.log(`错误 (${errors.length}):`);
    for (const message of errors) console.log(`  - ${message}`);
  }
  console.log(
    `\n业务知识库校验: ${errors.length === 0 ? "通过" : "失败"} | 业务域 ${stats.features} | 文档 ${stats.docs}（子文档 ${stats.subdocs}） | 仓库内链接 ${stats.localLinks} | 警告 ${warnings.length} | 错误 ${errors.length}`
  );
  if (errors.length > 0) process.exit(1);
  process.exit(0);
}
