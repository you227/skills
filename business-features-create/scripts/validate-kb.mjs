#!/usr/bin/env node
// 校验当前仓库的 .agents 业务知识库与 AGENTS.md 入口。
// 零第三方依赖：使用 Node 内置模块和一个受限 YAML 子集解析器。
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const START_MARKER = "<!-- business-features-create:start -->";
const END_MARKER = "<!-- business-features-create:end -->";
const AGENTS_BLOCK = [
  START_MARKER,
  "> AI 助手导航入口。业务知识见 [.agents/manifest.yaml](.agents/manifest.yaml)。",
  "",
  "## 业务知识库",
  "",
  "处理业务需求、修改业务规则或定位业务代码前，先读 `.agents/manifest.yaml`，按当前任务涉及的工程和业务域只加载相关文档，再按文档里的代码定位读取源码；文档目录由 feature key 推导（`.agents/features/<feature-key>/`），入口为 `README.md`，子文档见其 `## 子文档` 表格；只有校验或同步代码快照时才需要查看 `.agents/verification.yaml`。知识库覆盖仓库内全部工程，是业务导航，不替代源码；发现文档与代码不一致时，以代码为准，修改后用 `business-features-sync` 流程同步受影响文档并运行校验脚本。知识库固定位于仓库根目录 `.agents/`，不要在子工程内创建第二份。不要一次加载全部业务文档。",
  END_MARKER,
].join("\n");
const AGENTS_BLOCK_BODY = AGENTS_BLOCK.slice(
  START_MARKER.length + 1,
  AGENTS_BLOCK.length - END_MARKER.length - 1
).trim();
const README_SINGLE_SECTIONS = [
  "业务概览",
  "核心流程",
  "业务规则",
  "代码导航",
  "跨域关系与关键约束",
  "边界与易错点",
  "待确认 / 当前目录代码未体现",
];
const README_PARENT_SECTIONS = [
  "业务概览",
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
  "代码导航",
  "边界与易错点",
  "待确认 / 当前目录代码未体现",
];
const OPTIONAL_SECTIONS = ["角色与权限", "业务对象与状态", "接口与数据契约"];
const ALL_KNOWN_SECTIONS = [...new Set([...README_SINGLE_SECTIONS, ...README_PARENT_SECTIONS, ...SUBDOC_SECTIONS, ...OPTIONAL_SECTIONS])];
const IGNORED_DIRS = new Set(["node_modules", "target", "dist", "build", ".git", ".idea"]);
const MIN_README_LINES = 40;
const MIN_SUBDOC_LINES = 30;
const MAX_DOC_LINES = 140;
const MAX_MANIFEST_WARN_BYTES = 24 * 1024;
const MAX_VERIFICATION_WARN_BYTES = 32 * 1024;
const MAX_FEATURE_CODE_WARN_ITEMS = 20;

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

function canonicalRealPath(targetPath) {
  const abs = path.resolve(targetPath);
  try {
    return fs.realpathSync.native ? fs.realpathSync.native(abs) : fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

function samePath(a, b) {
  const left = canonicalRealPath(a);
  const right = canonicalRealPath(b);
  if (process.platform === "win32") {
    return left.toLowerCase() === right.toLowerCase();
  }
  return left === right;
}

function findRootUpward(startDir) {
  let current = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(current, ".agents", "manifest.yaml"))) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

const USAGE =
  "用法: node validate-kb.mjs [--root <仓库根目录>] [--changed] [--mark-verified <feature-id|all|工程/*>] [--verbose] [--print-agents-block]";

function collectArgs() {
  const args = process.argv.slice(2);
  let rootArg = null;
  let changed = false;
  let verbose = false;
  let printAgentsBlock = false;
  const markVerified = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--root") {
      rootArg = args[++i];
      if (!rootArg) {
        console.error(USAGE);
        process.exit(2);
      }
    } else if (args[i] === "--changed") {
      changed = true;
    } else if (args[i] === "--verbose") {
      verbose = true;
    } else if (args[i] === "--print-agents-block") {
      printAgentsBlock = true;
    } else if (args[i] === "--mark-verified") {
      const value = args[++i];
      if (!value) {
        console.error(USAGE);
        process.exit(2);
      }
      markVerified.push(...value.split(",").map((item) => item.trim()).filter(Boolean));
    } else if (args[i] === "--help" || args[i] === "-h") {
      console.log(USAGE);
      process.exit(0);
    } else {
      console.error(`未知参数: ${args[i]}`);
      console.error(USAGE);
      process.exit(2);
    }
  }
  let root;
  if (rootArg) {
    root = path.resolve(rootArg);
  } else {
    // 默认从当前目录向上寻找 .agents/manifest.yaml，避免在子目录执行时找不到知识库
    const discovered = findRootUpward(process.cwd());
    root = discovered || process.cwd();
  }
  return { root, changed, verbose, markVerified, printAgentsBlock };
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
      const match = /^([A-Za-z0-9_.\-\/]+):(?:\s*(.*))?$/.exec(token.content);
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

function isPathInCodeScope(file, codePath) {
  return file === codePath || file.startsWith(codePath.endsWith("/") ? codePath : `${codePath}/`);
}

const CODE_LINK_EXTENSIONS = /\.(java|ts|tsx|js|jsx|vue|xml|properties|json|ya?ml)$/i;

function collectLinkedCodeFiles(content, docAbs, rootReal) {
  const result = new Set();
  for (const link of extractMarkdownLinks(content)) {
    if (link.image) continue;
    const target = parseLinkTarget(link.raw);
    if (!target || target.startsWith("#")) continue;
    if (/^[A-Za-z]:[\\/]/.test(target)) continue;
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(target)) continue;
    if (target.includes("\\")) continue;
    const withoutFragment = target.split("#")[0].split("?")[0];
    if (!withoutFragment || withoutFragment.startsWith("/")) continue;
    let decoded;
    try {
      decoded = decodeURIComponent(withoutFragment);
    } catch {
      continue;
    }
    const resolved = path.resolve(path.dirname(docAbs), decoded);
    if (!isInsideRoot(rootReal, resolved) || !fs.existsSync(resolved)) continue;
    let stat;
    try {
      stat = fs.statSync(resolved);
    } catch {
      continue;
    }
    if (!stat.isFile() || !CODE_LINK_EXTENSIONS.test(resolved)) continue;
    const relativePosix = toPosix(path.relative(root, resolved));
    if (relativePosix.startsWith(".agents/")) continue;
    result.add(relativePosix);
  }
  return [...result];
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

function findNestedAgentManifests(rootReal) {
  const result = [];
  const rootAgentAbs = path.join(rootReal, ".agents");
  const stack = [rootReal];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || IGNORED_DIRS.has(entry.name)) continue;
      const full = path.join(current, entry.name);
      if (entry.name === ".agents") {
        if (path.resolve(full) !== path.resolve(rootAgentAbs) && fs.existsSync(path.join(full, "manifest.yaml"))) {
          result.push(toPosix(path.relative(rootReal, path.join(full, "manifest.yaml"))));
        }
        continue;
      }
      stack.push(full);
    }
  }
  return result.sort();
}

function collectCodeFiles(absPath, rootReal, files) {
  let stat;
  try {
    stat = fs.statSync(absPath);
  } catch {
    return;
  }
  if (stat.isFile()) {
    files.push(absPath);
    return;
  }
  if (!stat.isDirectory()) return;
  const stack = [absPath];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        stack.push(path.join(current, entry.name));
      } else if (entry.isFile()) {
        files.push(path.join(current, entry.name));
      }
    }
  }
}

function computeCodeSnapshot(codePaths, rootReal) {
  const files = [];
  for (const codePath of codePaths) {
    collectCodeFiles(path.join(rootReal, ...codePath.split("/")), rootReal, files);
  }
  const unique = [...new Set(files.map((file) => path.resolve(file)))];
  const relativeFiles = unique
    .map((abs) => ({ abs, rel: toPosix(path.relative(rootReal, abs)) }))
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const hash = createHash("sha256");
  for (const item of relativeFiles) {
    hash.update(item.rel, "utf8");
    hash.update("\0");
    try {
      hash.update(fs.readFileSync(item.abs));
    } catch {
      // 读不到的文件不参与内容哈希，只保留路径，避免因权限问题中断校验
    }
    hash.update("\0");
  }
  return `sha256:${hash.digest("hex")}`;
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

// ---------- 符号与工程发现辅助 ----------
function isSimpleSymbolToken(token) {
  if (!token || token.length < 3) return false;
  if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(token)) return false;
  return true;
}

function containsSymbolToken(text, token) {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(^|[^A-Za-z0-9_])${escaped}([^A-Za-z0-9_]|$)`);
  return pattern.test(text);
}

function isNoPendingItem(item) {
  const body = item.replace(/^\*\*[^*]+\*\*\s*[：:]\s*/, "").trim();
  return /^(?:无|无。|（无）|\(无\))$/.test(body);
}

const symbolFileCache = new Map();
function readTextFile(abs) {
  if (!symbolFileCache.has(abs)) {
    let text = "";
    try {
      text = fs.readFileSync(abs, "utf8");
    } catch {
      text = "";
    }
    symbolFileCache.set(abs, text);
  }
  return symbolFileCache.get(abs);
}

function symbolExistsInDir(dirAbs, symbol) {
  const stack = [dirAbs];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (["node_modules", "target", "dist", "build", ".git"].includes(entry.name)) continue;
      if (containsSymbolToken(entry.name, symbol)) return true;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && /\.(java|ts|tsx|js|jsx|vue|xml|properties|json)$/.test(entry.name)) {
        if (containsSymbolToken(readTextFile(full), symbol)) return true;
      }
    }
  }
  return false;
}

function checkReferencedSymbols(content, docAbs, rootReal, category) {
  const pattern = /\]\(([^)\n]+)\)（([^）\n]*)）/g;
  let match;
  let checked = 0;
  while ((match = pattern.exec(content)) !== null) {
    const rawTarget = match[1];
    const paren = match[2];
    const tokens = [...paren.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim());
    if (tokens.length === 0) continue;
    const target = parseLinkTarget(rawTarget);
    if (!target || target.startsWith("#")) continue;
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(target)) continue;
    const withoutFragment = target.split("#")[0].split("?")[0];
    if (!withoutFragment) continue;
    let decoded;
    try {
      decoded = decodeURIComponent(withoutFragment);
    } catch {
      continue;
    }
    const resolved = path.resolve(path.dirname(docAbs), decoded);
    if (!isInsideRoot(rootReal, resolved) || !fs.existsSync(resolved)) continue;
    const stat = fs.statSync(resolved);
    for (const token of tokens) {
      if (!isSimpleSymbolToken(token)) continue;
      checked++;
      const found = stat.isFile()
        ? containsSymbolToken(readTextFile(resolved), token)
        : symbolExistsInDir(resolved, token);
      if (!found) {
        fail(category, `链接后的符号在目标中不存在: ${token}（${target}）`);
      }
    }
  }
  return checked;
}

function discoverProjectDirs(rootReal) {
  const markers = ["pom.xml", "package.json", "pyproject.toml", "go.mod", "Cargo.toml", "build.gradle", "settings.gradle"];
  const hasMarker = (dir) => markers.some((marker) => fs.existsSync(path.join(dir, marker)));
  if (hasMarker(rootReal)) return ["."];
  const result = [];
  let entries;
  try {
    entries = fs.readdirSync(rootReal, { withFileTypes: true });
  } catch {
    return result;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (["node_modules", "target", "dist", "build", ".git", ".idea"].includes(entry.name)) continue;
    if (hasMarker(path.join(rootReal, entry.name))) result.push(entry.name);
  }
  return result.sort();
}

// ---------- 主流程 ----------
const cli = collectArgs();
if (cli.printAgentsBlock) {
  console.log(AGENTS_BLOCK);
  process.exit(0);
}
const root = cli.root;
if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
  console.error(`根目录不存在: ${root}`);
  process.exit(2);
}
const rootReal = fs.realpathSync(root);
const manifestAbs = path.join(root, ".agents", "manifest.yaml");
const verificationAbs = path.join(root, ".agents", "verification.yaml");
const featuresDirAbs = path.join(root, ".agents", "features");

if (!fs.existsSync(manifestAbs)) {
  fail("manifest", `找不到 ${toPosix(path.relative(root, manifestAbs))}`);
  finish();
}

let manifest;
try {
  const rawManifest = fs.readFileSync(manifestAbs, "utf8");
  const manifestBytes = Buffer.byteLength(rawManifest, "utf8");
  if (manifestBytes > MAX_MANIFEST_WARN_BYTES) {
    warn(
      "manifest",
      `manifest.yaml 体积较大（${Math.round(manifestBytes / 1024)}KB），建议精简摘要/阅读提示等路由元数据`
    );
  }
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

// projects 声明：存在则使用多工程布局 .agents/features/<工程>/<业务域>/，省略则使用单工程布局 .agents/features/<业务域>/
let multiProject = false;
const projects = new Map();
if (manifest.projects !== undefined && manifest.projects !== null) {
  if (!isPlainObject(manifest.projects) || Object.keys(manifest.projects).length === 0) {
    fail("manifest", "projects 必须是非空映射");
  } else {
    multiProject = true;
    for (const [projectDir, info] of Object.entries(manifest.projects)) {
      const category = `project:${projectDir}`;
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(projectDir) || projectDir.includes("..")) {
        fail(category, "工程目录名只能包含字母、数字、点、下划线和连字符，且不能包含 ..");
        continue;
      }
      if (!isPlainObject(info)) {
        fail(category, "工程配置必须是映射");
        continue;
      }
      if (!isNonEmptyString(info.title)) fail(category, "title 必须是非空字符串");
      const projectAbs = path.join(root, projectDir);
      if (!fs.existsSync(projectAbs) || !fs.statSync(projectAbs).isDirectory()) {
        fail(category, `工程目录不存在: ${projectDir}`);
        continue;
      }
      try {
        if (!isInsideRoot(rootReal, fs.realpathSync(projectAbs))) {
          fail(category, `工程目录经符号链接指向仓库外: ${projectDir}`);
          continue;
        }
      } catch {
        fail(category, `工程目录无法解析: ${projectDir}`);
        continue;
      }
      projects.set(projectDir, info);
    }
  }
}

if (!isPlainObject(manifest.features) || Object.keys(manifest.features).length === 0) {
  fail("manifest", "features 必须是非空映射");
  finish();
}

const featureIds = Object.keys(manifest.features);
const featureIdSet = new Set(featureIds);

// verification.yaml：代码范围与同步状态，仅由校验/同步脚本使用
let verificationFeatures = null;
if (!fs.existsSync(verificationAbs)) {
  fail("verification", "找不到 .agents/verification.yaml");
} else {
  try {
    const rawVerification = fs.readFileSync(verificationAbs, "utf8");
    const verificationBytes = Buffer.byteLength(rawVerification, "utf8");
    if (verificationBytes > MAX_VERIFICATION_WARN_BYTES) {
      warn(
        "verification",
        `verification.yaml 体积较大（${Math.round(verificationBytes / 1024)}KB），建议将 code 精简为目录/核心入口，详细文件定位放文档代码导航`
      );
    }
    const verification = parseYaml(rawVerification);
    if (!isPlainObject(verification)) {
      fail("verification", "顶层必须是映射");
    } else {
      if (String(verification.version ?? "") !== "1") {
        fail("verification", `version 必须为 1，当前为 ${JSON.stringify(verification.version)}`);
      }
      if (!isPlainObject(verification.features) || Object.keys(verification.features).length === 0) {
        fail("verification", "features 必须是非空映射");
      } else {
        verificationFeatures = verification.features;
        for (const key of Object.keys(verificationFeatures)) {
          if (!featureIdSet.has(key)) {
            fail("verification", `发现未在 manifest.features 声明的业务域: ${key}`);
          }
        }
      }
    }
  } catch (error) {
    fail("verification", `YAML 解析失败: ${error.message}`);
  }
}

function parseFeatureKey(rawKey) {
  if (rawKey.includes("/")) {
    if (!multiProject) {
      return { error: "单工程布局的 feature id 不能包含 /；多工程布局请先声明 projects" };
    }
    const parts = rawKey.split("/");
    if (parts.length !== 2) {
      return { error: "多工程 feature key 必须是 <工程目录>/<业务域 id>" };
    }
    const [project, id] = parts;
    if (!projects.has(project)) {
      return { error: `feature 引用了未在 projects 中声明的工程: ${project}` };
    }
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) {
      return { error: "业务域 id 必须是小写字母、数字和连字符" };
    }
    return { project, id };
  }
  if (multiProject) {
    return { error: "多工程布局的 feature key 必须是 <工程目录>/<业务域 id>" };
  }
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(rawKey)) {
    return { error: "feature id 必须是小写字母、数字和连字符" };
  }
  return { project: null, id: rawKey };
}
const registeredDocs = new Map(); // 仓库相对路径 -> feature id
const readmeByFeature = new Map();
const docsByFeature = new Map(); // feature id -> 文档仓库相对路径列表（README 优先）
const featureInfo = new Map();
const baselineBranchRecords = [];
let hasGit = false;
let gitHead = null;
let gitBranch = null;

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
    try {
      const branch = execFileSync("git", ["-C", root, "rev-parse", "--abbrev-ref", "HEAD"], {
        stdio: ["ignore", "pipe", "ignore"],
      })
        .toString()
        .trim();
      gitBranch = branch && branch !== "HEAD" ? branch : null;
    } catch {
      gitBranch = null;
    }
    try {
      const gitTop = execFileSync("git", ["-C", root, "rev-parse", "--show-toplevel"], {
        stdio: ["ignore", "pipe", "ignore"],
      })
        .toString()
        .trim();
      if (gitTop) {
        const gitTopResolved = canonicalRealPath(gitTop);
        if (!samePath(rootReal, gitTopResolved)) {
          fail(
            "layout",
            `知识库根目录不是 git 顶层目录：根目录=${toPosix(rootReal)}，git 顶层=${toPosix(gitTopResolved)}；请把 .agents 和 AGENTS.md 放在仓库根目录`
          );
        }
      }
    } catch {
      // --show-toplevel 失败时保留原有检测结果，避免非标准 git 环境误报
    }
  }
} catch {
  hasGit = false;
}

const nestedManifests = findNestedAgentManifests(rootReal);
for (const nested of nestedManifests) {
  fail("layout", `发现重复知识库（子目录 .agents/manifest.yaml）: ${nested}；整个仓库只能在根目录保留一份 .agents`);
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

  const parsedKey = parseFeatureKey(featureId);
  if (parsedKey.error) {
    fail(category, parsedKey.error);
    continue;
  }
  const featureProject = parsedKey.project;
  const featureShortId = parsedKey.id;

  if (!isPlainObject(feature)) {
    fail(category, "配置必须是映射");
    continue;
  }

  const forbiddenManifestFields = {
    code: "code 应写在 .agents/verification.yaml，不要保留在 manifest.yaml",
    baseline: "baseline 应写在 .agents/verification.yaml，不要保留在 manifest.yaml",
    verified: "verified 应写在 .agents/verification.yaml，不要保留在 manifest.yaml",
    docs: "文档集合由 feature key 的目录约定派生，不要写进 manifest.yaml",
    project: "工程由 feature key 前缀决定，不要写进 manifest.yaml",
  };
  for (const [field, message] of Object.entries(forbiddenManifestFields)) {
    if (feature[field] !== undefined && feature[field] !== null) {
      fail(category, message);
    }
  }
  const verificationEntry =
    verificationFeatures && Object.prototype.hasOwnProperty.call(verificationFeatures, featureId)
      ? verificationFeatures[featureId]
      : null;
  if (verificationFeatures && !Object.prototype.hasOwnProperty.call(verificationFeatures, featureId)) {
    fail(category, "verification.yaml 缺少该业务域条目");
  }

  if (!isNonEmptyString(feature.title)) fail(category, "title 必须是非空字符串");
  if (!isNonEmptyString(feature.summary)) fail(category, "summary 必须是非空字符串");
  if (feature.when_to_read !== undefined && feature.when_to_read !== null) {
    if (!isNonEmptyString(feature.when_to_read)) fail(category, "when_to_read 必须是非空字符串");
  }
  if (feature.keywords !== undefined && feature.keywords !== null) {
    if (!Array.isArray(feature.keywords) || feature.keywords.length === 0) {
      fail(category, "keywords 必须是非空列表");
    } else {
      feature.keywords.forEach((keyword, index) => {
        if (!isNonEmptyString(keyword)) fail(category, `keywords[${index}] 必须是非空字符串`);
      });
    }
  }
  const docsPrefix = multiProject
    ? `.agents/features/${featureProject}/${featureShortId}/`
    : `.agents/features/${featureShortId}/`;

  // docs（目录驱动：feature key 映射目录，扁平 .md，README.md 为入口）
  const docs = [];
  const featureDirAbs = path.join(root, ...docsPrefix.replace(/\/+$/, "").split("/"));
  if (!fs.existsSync(featureDirAbs) || !fs.statSync(featureDirAbs).isDirectory()) {
    fail(category, `文档目录不存在: ${docsPrefix}`);
  } else {
    const entries = fs
      .readdirSync(featureDirAbs, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.isDirectory()) {
        fail(category, `文档目录只允许直接子级 .md 文件，不支持嵌套子目录: ${docsPrefix}${entry.name}/`);
        continue;
      }
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".md")) continue;
      docs.push(`${docsPrefix}${entry.name}`);
    }
    docs.sort((a, b) => {
      const aReadme = a === `${docsPrefix}README.md`;
      const bReadme = b === `${docsPrefix}README.md`;
      if (aReadme !== bReadme) return aReadme ? -1 : 1;
      return a < b ? -1 : a > b ? 1 : 0;
    });
    const expectedReadme = `${docsPrefix}README.md`;
    if (!docs.includes(expectedReadme)) {
      fail(category, `缺少入口文档: ${expectedReadme}`);
    } else {
      readmeByFeature.set(featureId, expectedReadme);
    }
    for (const docPath of docs) {
      if (registeredDocs.has(docPath)) {
        fail(category, `文档与 ${registeredDocs.get(docPath)} 重复: ${docPath}`);
        continue;
      }
      registeredDocs.set(docPath, featureId);
    }
  }
  docsByFeature.set(featureId, docs);

  // code（来自 verification.yaml）
  const codePaths = [];
  if (verificationEntry !== null && !isPlainObject(verificationEntry)) {
    fail(category, "verification.yaml 中该业务域配置必须是映射");
  } else if (verificationEntry !== null) {
    if (!Array.isArray(verificationEntry.code) || verificationEntry.code.length === 0) {
      fail(category, "verification.yaml 中 code 必须是非空列表");
    } else {
      const seenCode = new Set();
      verificationEntry.code.forEach((rawCode, index) => {
        const label = `verification.code[${index}]`;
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
      if (codePaths.length > MAX_FEATURE_CODE_WARN_ITEMS) {
        warn(
          category,
          `verification.yaml 中 code 条目较多（${codePaths.length} 项），建议只保留核心目录/入口，详细文件定位放文档代码导航`
        );
      }
    }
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
        // 多工程布局允许同工程简写，统一转换为 <工程>/<业务域>
        const canonical = item.includes("/") || !featureProject ? item : `${featureProject}/${item}`;
        if (canonical === featureId) {
          fail(category, "related 不能包含自身");
          return;
        }
        if (seenRelated.has(canonical)) {
          warn(category, `related 重复项: ${canonical}`);
          return;
        }
        seenRelated.add(canonical);
        related.push(canonical);
      });
    }
  }

  // baseline 与 verified（来自 verification.yaml）
  let baseline = null;
  let baselineBranch = null;
  let verifiedValue = null;
  if (verificationEntry !== null && isPlainObject(verificationEntry)) {
    if (verificationEntry.baseline !== undefined && verificationEntry.baseline !== null && verificationEntry.baseline !== "") {
      if (!isNonEmptyString(verificationEntry.baseline) || !/^[0-9a-fA-F]{7,40}$/.test(verificationEntry.baseline)) {
        fail(category, `verification.yaml 中 baseline 必须是 7-40 位十六进制提交哈希: ${JSON.stringify(verificationEntry.baseline)}`);
      } else {
        baseline = verificationEntry.baseline;
        checkBaselineCommit(featureId, baseline);
      }
      if (verificationEntry.baseline_branch !== undefined && verificationEntry.baseline_branch !== null && verificationEntry.baseline_branch !== "") {
        if (!isNonEmptyString(verificationEntry.baseline_branch)) {
          fail(category, "verification.yaml 中 baseline_branch 必须是非空分支名字符串");
        } else {
          baselineBranch = verificationEntry.baseline_branch;
        }
      } else if (hasGit) {
        warn(category, "verification.yaml 未设置 baseline_branch，分支切换保护降级");
      }
    } else if (hasGit) {
      warn(category, "verification.yaml 未设置 baseline，自动增量检测会降级");
    }
    if (verificationEntry.verified !== undefined && verificationEntry.verified !== null && verificationEntry.verified !== "") {
      if (!isNonEmptyString(verificationEntry.verified) || !/^sha256:[0-9a-f]{64}$/.test(verificationEntry.verified)) {
        fail(category, `verification.yaml 中 verified 必须是 sha256 快照校验值: ${JSON.stringify(verificationEntry.verified)}`);
      } else {
        verifiedValue = verificationEntry.verified;
      }
    }
  }
  if (baselineBranch) baselineBranchRecords.push({ featureId, branch: baselineBranch });

  featureInfo.set(featureId, {
    codePaths,
    related,
    baseline,
    verified: verifiedValue,
  });
}

// baseline_branch 分支一致性检查（聚合告警）
if (hasGit) {
  if (!gitBranch) {
    warn("baseline", "当前 git 处于分离 HEAD 或无法读取分支名，无法校验 baseline_branch");
  } else {
    const mismatches = new Map();
    for (const record of baselineBranchRecords) {
      if (record.branch !== gitBranch) {
        if (!mismatches.has(record.branch)) mismatches.set(record.branch, []);
        mismatches.get(record.branch).push(record.featureId);
      }
    }
    for (const [recorded, ids] of mismatches) {
      const detail =
        ids.length <= 3
          ? ids.join(", ")
          : `${ids.slice(0, 3).join(", ")} 等 ${ids.length} 个业务域`;
      warn(
        "baseline",
        `当前 git 分支 ${gitBranch} 与 verification.yaml 中 baseline_branch ${recorded} 不一致（${detail}），--changed 可能包含其他分支差异；请切回分支或核对后重新 --mark-verified`
      );
    }
  }
}

// 工程目录声明检查
const discoveredProjects = discoverProjectDirs(rootReal);
if (multiProject) {
  const declared = new Set(projects.keys());
  for (const dir of discoveredProjects) {
    if (dir === ".") continue;
    if (!declared.has(dir)) {
      warn("projects", `发现未在 manifest.projects 声明的工程目录: ${dir}`);
    }
  }
} else if (discoveredProjects.length > 1) {
  warn("projects", `检测到多个工程目录（${discoveredProjects.join(", ")}）但 manifest 未声明 projects，请确认布局`);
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

// 运行架构专题与业务域应双向关联，便于从业务域文档入口发现专题
for (const runtimeId of featureIds.filter((id) => id === "runtime-architecture" || id.endsWith("/runtime-architecture"))) {
  const runtimeInfo = featureInfo.get(runtimeId);
  if (!runtimeInfo) continue;
  for (const relatedId of runtimeInfo.related) {
    const relatedInfo = featureInfo.get(relatedId);
    if (relatedInfo && !relatedInfo.related.includes(runtimeId)) {
      warn(`feature:${relatedId}`, `已出现在 ${runtimeId} 的 related 中，但自身 related 未反向包含 ${runtimeId}`);
    }
  }
}

// features 目录下的文档必须归属于某个已声明业务域
const allFeatureDocs = listMarkdownFiles(featuresDirAbs);
for (const abs of allFeatureDocs) {
  const relativePosix = toPosix(path.relative(root, abs));
  if (!registeredDocs.has(relativePosix)) {
    fail("docs", `文档未归属任何已声明业务域: ${relativePosix}`);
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
  const symbolCount = checkReferencedSymbols(content, abs, rootReal, category);
  if (cli.verbose) console.log(`[symbols] ${relativePosix}: 检查 ${symbolCount} 个符号`);
  const allCodePaths = [...featureInfo.values()].flatMap((info) => info.codePaths);
  for (const linkedCode of collectLinkedCodeFiles(content, abs, rootReal)) {
    if (allCodePaths.some((codePath) => isPathInCodeScope(linkedCode, codePath))) continue;
    warn(
      category,
      `文档引用的源码未纳入任何业务域 code 范围: ${linkedCode}（请在所属业务域 verification.yaml 增补 code 或调整文档依据）`
    );
  }

  if (!/^#\s+\S/m.test(content)) {
    fail(category, "缺少 H1 标题");
  }
  if (!/^>\s+\S/m.test(content)) {
    fail(category, "缺少非空的一行定位引用（> ...）");
  }

  const isReadme = readmeByFeature.get(featureId) === relativePosix;
  const readmePath = readmeByFeature.get(featureId);
  const subdocPaths = (docsByFeature.get(featureId) || []).filter((docPath) => docPath !== readmePath);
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

  const lineCount = content.split(/\r?\n/).length;
  const minLines = isReadme ? MIN_README_LINES : MIN_SUBDOC_LINES;
  if (lineCount < minLines) {
    warn(category, `文档篇幅较短（${lineCount} 行，建议不少于 ${minLines} 行）`);
  }
  if (lineCount > MAX_DOC_LINES) {
    warn(category, `文档篇幅过长（${lineCount} 行，建议拆分或精简到约 ${MAX_DOC_LINES} 行以内）`);
  }
  const pendingSection = sections.get("待确认 / 当前目录代码未体现");
  if (pendingSection) {
    const pendingItems = pendingSection
      .split(/\r?\n/)
      .map((line) => line.match(/^-\s+(.*)$/))
      .filter(Boolean)
      .map((match) => match[1].trim());
    const pendingCount = pendingItems.length;
    if (pendingCount > 5) {
      warn(category, `待确认项较多（${pendingCount} 条），建议确认或拆分`);
    }
    const unanchored = pendingItems.filter((item) => !/`[^`]+`/.test(item) && !isNoPendingItem(item));
    if (unanchored.length > 0) {
      warn(
        category,
        `待确认项存在无锚点条目（${unanchored.length} 条），请用反引号标注相关符号/路径，或移到 AGENTS.md / 专题文档`
      );
    }
  }

  const checkedSections = new Set();
  for (const required of requiredSections) {
    checkedSections.add(required);
    if (!sections.has(required)) {
      fail(category, `缺少必备章节: ## ${required}`);
      continue;
    }
    if (!sections.get(required).trim()) {
      fail(category, `章节内容为空: ## ${required}`);
    }
  }
  for (const sectionName of ALL_KNOWN_SECTIONS) {
    if (checkedSections.has(sectionName)) continue;
    if (sections.has(sectionName) && !sections.get(sectionName).trim()) {
      fail(category, `章节内容为空: ## ${sectionName}（不适用请直接省略该章节）`);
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

  if (isReadme) {
    const subdocSection = sections.get("子文档");
    if (subdocPaths.length > 0 && subdocSection) {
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
    if (subdocSection) {
      const featureDirPrefix = readmePath.slice(0, readmePath.lastIndexOf("/") + 1);
      const subdocSet = new Set(subdocPaths);
      for (const link of extractMarkdownLinks(subdocSection)) {
        if (link.image) continue;
        const rawTarget = parseLinkTarget(link.raw);
        if (!rawTarget || rawTarget.startsWith("#")) continue;
        if (/^[A-Za-z]:[\\/]/.test(rawTarget)) continue;
        if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(rawTarget)) continue;
        if (rawTarget.includes("\\")) continue;
        const withoutFragment = rawTarget.split("#")[0].split("?")[0];
        if (!withoutFragment || withoutFragment.startsWith("/")) continue;
        let decoded;
        try {
          decoded = decodeURIComponent(withoutFragment);
        } catch {
          continue;
        }
        const resolved = path.resolve(path.dirname(path.join(root, ...readmePath.split("/"))), decoded);
        if (!isInsideRoot(rootReal, resolved)) continue;
        const rel = toPosix(path.relative(root, resolved));
        if (!rel.startsWith(featureDirPrefix) || !subdocSet.has(rel)) {
          fail(category, `## 子文档 链接了不属于本域子文档的文件: ${rawTarget}`);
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
      const block = agentsContent
        .slice(startIndex + START_MARKER.length, endIndex)
        .replace(/\r\n/g, "\n")
        .trim();
      if (!block) {
        fail("agents", "知识库入口块内容为空");
      } else if (!block.includes(".agents/manifest.yaml")) {
        fail("agents", "知识库入口块没有指向 .agents/manifest.yaml");
      } else if (block !== AGENTS_BLOCK_BODY.replace(/\r\n/g, "\n").trim()) {
        fail("agents", "知识库入口块与规范模板不一致，请运行 node validate-kb.mjs --print-agents-block 替换标记之间内容");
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

// 运行架构专题入口检查
const runtimeArchitectureFeatures = featureIds.filter(
  (id) => id === "runtime-architecture" || id.endsWith("/runtime-architecture")
);
if (runtimeArchitectureFeatures.length > 0) {
  const agentsCheckAbs = path.join(root, "AGENTS.md");
  if (fs.existsSync(agentsCheckAbs)) {
    const agentsCheckContent = fs.readFileSync(agentsCheckAbs, "utf8");
    if (!agentsCheckContent.includes("runtime-architecture")) {
      warn(
        "agents",
        `存在运行架构专题（${runtimeArchitectureFeatures.join(", ")}）但 AGENTS.md 未提及专题入口`
      );
    }
  }
}

function reportChangedFeatures() {
  const affected = [];
  const untracked = [];
  if (hasGit) {
    untracked.push(
      ...execFileSync("git", ["-C", root, "ls-files", "--others", "--exclude-standard"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      })
        .split(/\r?\n/)
        .filter(Boolean)
        .map(toPosix)
    );
  }
  const diffByBaseline = new Map();
  const diffFor = (baseline) => {
    if (!baseline) return [];
    if (!diffByBaseline.has(baseline)) {
      try {
        const text = execFileSync("git", ["-C", root, "diff", "--name-only", baseline], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        });
        diffByBaseline.set(
          baseline,
          text
            .split(/\r?\n/)
            .filter(Boolean)
            .map(toPosix)
        );
      } catch {
        diffByBaseline.set(baseline, []);
      }
    }
    return diffByBaseline.get(baseline);
  };
  const allChanged = new Set(untracked);
  const snapshotByFeature = new Map();
  const snapshotFor = (featureId, info) => {
    if (!snapshotByFeature.has(featureId)) {
      snapshotByFeature.set(featureId, computeCodeSnapshot(info.codePaths, rootReal));
    }
    return snapshotByFeature.get(featureId);
  };
  const skippedVerified = [];
  for (const featureId of featureIds) {
    const info = featureInfo.get(featureId);
    if (!info) continue;
    const currentSnapshot = snapshotFor(featureId, info);
    if (info.verified && info.verified === currentSnapshot) {
      skippedVerified.push(featureId);
      continue;
    }
    const files = [];
    if (!hasGit) {
      if (info.verified) {
        files.push("(代码内容已相对上次核对快照变化)");
      } else {
        files.push("(当前目录不是可用的 git 仓库且无 verified 快照，需要结构巡检)");
      }
    } else if (!info.baseline) {
      files.push("(无有效 baseline，需要结构巡检)");
      if (info.verified) files.push("(代码内容已相对上次核对快照变化)");
    } else {
      const changed = new Set(allChanged);
      for (const file of diffFor(info.baseline)) changed.add(file);
      const hits = [...changed].filter((file) =>
        info.codePaths.some((code) => isPathInCodeScope(file, code))
      );
      files.push(...hits.sort());
      if (files.length === 0 && info.verified) {
        files.push("(代码内容已相对上次核对快照变化，但未在 git 差异中定位到具体文件)");
      }
    }
    if (files.length > 0) affected.push({ featureId, files });
  }
  console.log("\n受影响业务域:");
  if (affected.length === 0) {
    console.log("  无");
  } else {
    for (const item of affected) {
      console.log(`  ${item.featureId}:`);
      for (const file of item.files.slice(0, 20)) console.log(`    - ${file}`);
      if (item.files.length > 20) console.log(`    - ... 其余 ${item.files.length - 20} 个文件`);
    }
  }
  if (skippedVerified.length > 0) {
    console.log(`\n已跳过 ${skippedVerified.length} 个 verified 快照一致的业务域: ${skippedVerified.join(", ")}`);
  }

  const directSet = new Set(affected.map((item) => item.featureId));
  const indirect = new Map();
  for (const item of affected) {
    const info = featureInfo.get(item.featureId);
    if (!info) continue;
    for (const relatedId of info.related) {
      if (relatedId === item.featureId || directSet.has(relatedId)) continue;
      if (!featureInfo.has(relatedId)) continue;
      if (!indirect.has(relatedId)) indirect.set(relatedId, new Set());
      indirect.get(relatedId).add(item.featureId);
    }
  }
  console.log("\n间接受影响业务域（按 related 关联，需核对跨域规则）:");
  if (indirect.size === 0) {
    console.log("  无");
  } else {
    for (const [relatedId, sources] of [...indirect.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      console.log(`  - ${relatedId} ← ${[...sources].sort().join(", ")}`);
    }
  }

  const uncovered = [];
  if (hasGit) {
    const changedExisting = new Set(untracked);
    const baselines = new Set();
    for (const info of featureInfo.values()) {
      if (info.baseline) baselines.add(info.baseline);
    }
    for (const baseline of baselines) {
      for (const file of diffFor(baseline)) changedExisting.add(file);
    }
    const allCodePaths = [...featureInfo.values()].flatMap((info) => info.codePaths);
    for (const file of changedExisting) {
      if (file.startsWith(".agents/") || !CODE_LINK_EXTENSIONS.test(file)) continue;
      const abs = path.join(root, ...file.split("/"));
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
      if (allCodePaths.some((codePath) => isPathInCodeScope(file, codePath))) continue;
      uncovered.push(file);
    }
    uncovered.sort();
  }
  console.log("\n未归属任何业务域 code 范围的变更文件（如为新入口请评估补充）:");
  if (uncovered.length === 0) {
    console.log("  无");
  } else {
    for (const file of uncovered.slice(0, 20)) console.log(`    - ${file}`);
    if (uncovered.length > 20) console.log(`    - ... 其余 ${uncovered.length - 20} 个文件`);
  }
}

function applyMarkVerified() {
  const targets = new Set();
  for (const raw of cli.markVerified) {
    if (raw === "all" || raw === "*") {
      for (const id of featureIds) targets.add(id);
      continue;
    }
    if (raw.endsWith("/*")) {
      const prefix = raw.slice(0, -1);
      const matched = featureIds.filter((id) => id.startsWith(prefix));
      if (matched.length === 0) {
        fail("mark-verified", `没有匹配 ${raw} 的业务域`);
      }
      for (const id of matched) targets.add(id);
      continue;
    }
    if (!featureIdSet.has(raw)) {
      fail("mark-verified", `未知业务域: ${raw}`);
      continue;
    }
    targets.add(raw);
  }
  if (errors.length > 0) return;
  const verificationRaw = fs.readFileSync(verificationAbs, "utf8");
  const eol = verificationRaw.includes("\r\n") ? "\r\n" : "\n";
  const rawLines = verificationRaw.replace(/^\uFEFF/, "").split(/\r?\n/);
  const lines = [...rawLines];
  let updated = 0;
  const canUpdateBaseline = hasGit && Boolean(gitHead);
  for (const target of targets) {
    const info = featureInfo.get(target);
    if (!info) continue;
    const snapshot = computeCodeSnapshot(info.codePaths, rootReal);
    let blockStart = -1;
    for (let i = 0; i < lines.length; i++) {
      const match = lines[i].match(/^  ([^:\s]+):$/);
      if (match && match[1] === target) {
        blockStart = i;
        break;
      }
    }
    if (blockStart === -1) {
      fail("mark-verified", `verification.yaml 中找不到业务域块: ${target}`);
      continue;
    }
    const findBlockEnd = () => {
      let end = blockStart + 1;
      while (end < lines.length && !/^  \S/.test(lines[end])) end++;
      return end;
    };
    const findLine = (pattern) => {
      const end = findBlockEnd();
      for (let k = blockStart + 1; k < end; k++) {
        if (pattern.test(lines[k])) return k;
      }
      return -1;
    };
    if (canUpdateBaseline) {
      let baselineIndex = findLine(/^    baseline:/);
      if (baselineIndex !== -1) {
        lines[baselineIndex] = `    baseline: ${gitHead}`;
      } else {
        let insertAt = findBlockEnd();
        while (insertAt > blockStart + 1 && lines[insertAt - 1].trim() === "") insertAt--;
        lines.splice(insertAt, 0, `    baseline: ${gitHead}`);
      }
      if (gitBranch) {
        baselineIndex = findLine(/^    baseline:/);
        const branchIndex = findLine(/^    baseline_branch:/);
        if (branchIndex !== -1) {
          lines[branchIndex] = `    baseline_branch: ${gitBranch}`;
        } else if (baselineIndex !== -1) {
          lines.splice(baselineIndex + 1, 0, `    baseline_branch: ${gitBranch}`);
        }
      }
    }
    const verifiedIndex = findLine(/^    verified:/);
    if (verifiedIndex !== -1) {
      lines[verifiedIndex] = `    verified: ${snapshot}`;
    } else {
      const baselineIndex = findLine(/^    baseline:/);
      const branchIndex = findLine(/^    baseline_branch:/);
      const insertAt =
        branchIndex !== -1 ? branchIndex + 1 : baselineIndex !== -1 ? baselineIndex + 1 : findBlockEnd();
      lines.splice(insertAt, 0, `    verified: ${snapshot}`);
    }
    updated++;
  }
  if (updated > 0) {
    fs.writeFileSync(verificationAbs, lines.join(eol), "utf8");
  }
  if (canUpdateBaseline) {
    const branchInfo = gitBranch ? `、baseline_branch 为 ${gitBranch}` : "";
    console.log(
      `\n已更新 verification.yaml 中 ${updated} 个业务域的 baseline 为 ${gitHead.slice(0, 8)}${branchInfo}，并记录代码快照校验值`
    );
  } else {
    console.log(`\n已记录 verification.yaml 中 ${updated} 个业务域的 code 快照校验值（当前目录不是可用的 git 仓库，未更新 baseline）`);
  }
}

if (cli.changed) reportChangedFeatures();
if (cli.markVerified.length > 0) {
  if (errors.length > 0) {
    console.log("\n存在校验错误，跳过 baseline 更新");
  } else {
    applyMarkVerified();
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
