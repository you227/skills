# 清单、文档与更新约定

本文是 `business-features-create` 的格式与行为规范；流程与确认包见 `SKILL.md`，盘点和拆分方法见 `discovery-patterns.md`。

## 目录结构

```text
.agents/{manifest.yaml, verification.yaml}
.agents/features/<feature-id>/{README.md, <可选子文档>.md}   # 多工程为 <project-dir>/<feature-id>/...
```

- 仓库只保留根目录一份 `.agents/`，子工程或其它目录出现 `.agents/manifest.yaml` 视为重复知识库须合并或删除。`manifest.yaml` 是路由元数据；`verification.yaml` 只存 `code`/`baseline`/`baseline_branch`/`verified`，由脚本读取，不参与日常阅读。
- 扫描根下全部工程（根取 git 顶层，按 `pom.xml`/`package.json`/`pyproject.toml`/`go.mod` 等识别）；多工程 key 为 `<project-dir>/<feature-id>`（feature 内不写 `project`），`projects` 每项须真实存在且有非空 `title`。单工程 id 为 `^[a-z0-9]+(?:-[a-z0-9]+)*$`；两份文件 feature key 集合必须一致。
- 路径统一正斜杠 `/`，`code` 相对仓库根；文档内链接按文档自身位置计算相对路径。

### 文档目录约定

- 文档目录由 feature key 直接映射：多工程 `.agents/features/<project>/<feature-id>/`，单工程 `.agents/features/<feature-id>/`；入口 `README.md`。只允许直接子级 `.md`（不支持嵌套子目录，非 `.md` 忽略），每个 `.md` 必须归属已声明业务域，游离文档报错。
- 有子文档时 README 必须含 `## 子文档` Markdown 表格；校验按目录扫描并双向检查：目录内每个子文档都被表格链接，表格内本地 Markdown 链接只能指向本域子文档。
- 新增/删除子文档只增删文件并更新 README 表格，无需改 manifest；新增业务域须用户确认后在 `manifest.yaml` 与 `verification.yaml` 注册 feature 并创建目录和 README。

## manifest.yaml

多工程示例（`related` 等列表可多行或行内写；单工程省略 `projects`，key 直接写 feature id）：

```yaml
version: 1
language: zh-CN
projects:
  app:
    title: 主应用
features:
  app/scene-strategy:
    title: 场景与策略
    summary: 用户创建、编辑和管理自动化场景策略。
    when_to_read: 修改场景创建、编辑、执行流程前先读。
    keywords: [场景, 策略, 定时]
    related: [app/device-control]
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `version` / `language` | 是/否 | `version` 固定 `1`；`language` 默认 `zh-CN`。 |
| `projects` | 多工程必填 | 工程目录名到 `{title}` 映射；目录须真实存在，省略表示单工程。 |
| `features` | 是 | 业务域映射；单工程键为 feature id，多工程为 `<project>/<feature-id>`。 |
| `title` / `summary` | 是 | 中文业务名和一句话范围，非空。 |
| `related` | 否 | 其他 feature id 列表（多工程写全名、同工程可简写）；不能含自身；专题列出的业务域应反向关联专题。 |
| `when_to_read` | 否 | 阅读提示：什么任务或改动前读该域/专题。 |
| `keywords` | 否 | 任务路由关键词，如 `[启动, 线程池, 内存库]`。 |

`manifest.yaml` 不能包含 `code`、`baseline`、`baseline_branch`、`verified`、`docs`、`project`：前四个写入 `verification.yaml`，文档集合由 feature key 目录约定派生，工程由 key 前缀决定；校验拒绝这些字段回流。

体积控制：只留路由元数据，不写实现细节或规则正文；超过约 24KB 警告。

## verification.yaml

只保存影响检测与同步快照状态，不参与普通会话阅读：

```yaml
version: 1

features:
  app/scene-strategy:
    code:
      - app/src/router/scene.ts
      - app/src/views/scene/
    baseline: ff8f507
    baseline_branch: main
    verified: sha256:...
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `version` | 是 | 固定 `1`。 |
| `features` | 是 | 业务域状态映射；key 与 manifest 的 `features` 完全一致。 |
| `code` | 是 | 真实存在的文件或目录，至少一项；无通配符/绝对路径/`..`。影响检测与快照的归属范围：优先目录/核心入口，建议每域 2～5 项，共享专题可精确到子目录/文件；避免 `web/`、`data/`、`manage/src/` 等共享父目录导致误触发；详细文件/符号放文档 `代码导航`。 |
| `baseline` | 否 | 上次核对的 git 提交；初始化写当前 `HEAD`，非 git 省略。 |
| `baseline_branch` | 否 | `baseline` 对应分支名；由 `--mark-verified` 写入，与当前分支不一致时告警；非 git 省略。 |
| `verified` | 否 | `--mark-verified` 写入的 `code` 范围快照（`sha256:<64位十六进制>`），不要手改。 |

## 文档模板

分单文档 README、大域 README（带子文档）、子文档；二级标题须与规范一致。`角色与权限`、`业务对象与状态`、`接口与数据契约` 可选，不适用直接省略（不写“无”或空泛段落）；`待确认 / 当前目录代码未体现` 必备，无内容写 `- 无`。

### 单文档 README

```markdown
# <业务名>

> <一句话定位：面向谁、解决什么问题、边界是什么。可补充“何时读 / 关键词”。>

## 业务概览

- 面向角色、核心目标、业务边界（包含什么、不包含什么）。

## 核心流程

1. <流程名>：入口 → 关键操作 → 结果/异常/后续走向。

## 业务规则

### <子流程或主题>

- **规则名称**：触发条件 → 结果；例外与提示。
  - 代码依据：[文件](../../../src/xxx.ts)（`符号`）

## 代码导航

| 职责 | 代码入口 |
|---|---|
| ... | [文件](../../../src/xxx.ts)（`符号`） |

## 跨域关系与关键约束

- 与其他业务的关系、共享约束。

## 边界与易错点

- 能证明的坑、历史兼容、平台差异、并发/事务边界等。

## 待确认 / 当前目录代码未体现

- **产品/交互**：<待确认问题>（`相关符号或路径`）
```

待确认按实际适用情况选用 `产品/交互`、`跨工程/服务端`、`历史遗留` 前缀，不必凑齐三类；每条必须带反引号符号/路径锚点；无待确认项时只写 `- 无`。

可选章节（确实存在规则时才保留）：`## 角色与权限`、`## 业务对象与状态`、`## 接口与数据契约`（只写当前仓库负责的一侧，可用“场景 | 接口入口 | 关键入参/返回 | 当前处理”表格，入口带链接和符号）。

### 大域 README 与子文档

大域 README 在单文档基础上增加 `## 子文档` 表格，`## 业务规则` 不要求独立章节，核心流程可只写总览并指向子文档：

```markdown
## 子文档

| 子文档 | 覆盖的用户旅程 | 入口 → 下一步 → 保存对象 | 适用场景 |
|---|---|---|---|
| [专题名](xxx.md) | 覆盖哪条链路 | 入口 → 保存对象 | 何时需要阅读 |
```

每个子文档聚焦可独立阅读的业务专题或处理链路；必备章节：`核心流程`、`业务规则`、`代码导航`、`边界与易错点`、`待确认 / 当前目录代码未体现`；可选章节同 README。

**写作要求**：
- **按仓库形态写**：前端写操作、页面状态、校验与提示；后端写入参校验、领域处理、事务/存储、远程调用、幂等与返回语义；全栈写端到端链路；共享库写公共契约和消费方。
- **业务规则**：一条规则一个“条件 → 结果；例外/提示”，按三级标题分组，不写长段落或粘贴源码；关键约束靠前。
- **可选章节**：`角色与权限` 写鉴权/角色/租户/触发限制；`业务对象与状态` 写对象、字段/枚举、状态流转和参数编号。
- **代码导航**：表格覆盖入口、页面/组件/服务、状态/存储、任务/MQ、接口与必要配置，至少一个仓库内链接。
- **边界与易错点**：写当前仓库能证明的坑（隐藏入口、重复路由、平台差异、刷新标记、事务边界、幂等、重试、消息顺序、缓存一致性、软删除、时区、并发、权限校验等）。
- **待确认**：无法证明的内容只写这里，不写进规则正文；跨仓库通用事实放 `AGENTS.md` 或专题文档，不写无锚点泛化条目。
- **篇幅**：信息密度优先，不靠模板凑行数；README 约 40～140 行，大域 README 约 40～110 行，子文档约 30～140 行；校验对 README <40 行、子文档 <30 行、任意文档 >140 行给警告；H1、定位引用和必备章节不能为空，已保留的可选章节也不能为空。
- **子文档拆分**：判断标准见 `discovery-patterns.md`《子文档拆分》节，确认包拆分表与分批流程见 `SKILL.md`；用户确认边界后才写文件或调整。

## 代码定位与证据

- 证据只来自当前仓库实际执行路径上的代码；测试和注释只作线索，与运行代码冲突时以代码为准并把冲突放入待确认。
- 链接用相对路径 Markdown 链接，按文档自身位置计算：单工程 README（`.agents/features/<id>/`）指向 `src/...` 写 `../../../src/...`；多工程 README 通常写 `../../../../<project>/src/...`（按实际目录）。
- 链接后紧跟反引号符号名、路由名、函数名或稳定关键字，如 `（scene-index、Scene）`；生成时搜索确认符号存在。校验按词边界匹配，带点号 token 匹配完整名称（不退回尾部）；目录目标也匹配子目录/文件名与源码文本。
- 不写行号，不引用仓库外路径、绝对路径或逃出仓库的 `..`；校验拒绝并检查链接后符号是否存在。
- 文档链接到的仓库源码/配置文件须纳入某业务域 `verification.yaml` 的 `code` 范围，未覆盖时告警；`code` 是影响检测范围，文档 `代码导航` 是精确导航，不要把每个链接都搬进 `code`。

## 运行架构专题

使用普通 feature 结构登记，命名 `runtime-architecture`（多工程 `<project>/runtime-architecture`），不新增 manifest 字段；只承载跨业务域公共机制（启动/装配、线程池/调度、持久层/内存同步、Web/实时通信、前端共享层等），不重复业务域规则，业务域通过 `related` 双向关联；生成条件见 `discovery-patterns.md`《运行架构专题》节。

- 遵循普通模板；`code` 覆盖实际承载跨域机制的启动、线程、持久层、Web、前端共享目录；每条规则附代码依据，不写实现复制。
- 建议填 `when_to_read` 与 `keywords`；存在专题时 `AGENTS.md` 应有阅读入口或关键规则（首次生成写确认内容，已有 `AGENTS.md` 只提示建议文本）。

## AGENTS.md 行为

固定入口块由校验脚本唯一定义（标记 `<!-- business-features-create:start -->` / `<!-- business-features-create:end -->`，不改标记名）。写入或更新时运行 `node "<skill目录>/scripts/validate-kb.mjs" --print-agents-block` 获取规范块，不要手写或复制旧版；校验比对入口块与脚本模板。

- `AGENTS.md` 不存在：生成 `# <项目名> — Agent Guide` + 规范入口块 + `## 项目概述` + `## 关键规则`（项目名取仓库名/README 标题/包名中最贴近者；概述和规则用确认包内容，只写可确认事实并附依据，无可确认规则时保留通用阅读规则；首次写入后归人工维护）。
- `AGENTS.md` 已存在：有入口块只替换两标记间内容；无则在首个 H1 及紧邻开头说明后插入，找不到位置插末尾并前后留空行；重复或半个标记时合并/补齐并保留标记外全部内容；不确定先保留原文并告知冲突；永远不自动改标记外内容。

## 更新协议

- 受影响检测：读 `verification.yaml` 的 `code`/`baseline`/`baseline_branch`/`verified`；先比较 `code` 当前内容快照，与 `verified` 不一致才结合 `baseline` 用 `git diff --name-only <baseline>`（含暂存/未暂存）与未跟踪文件匹配 `code` 前缀；`baseline` 缺失、提交不存在、无 git 或当前分支与 `baseline_branch` 不一致时降级/告警并需结构巡检或切回分支。`--changed` 另输出按 `related` 关联的间接受影响域和未归属任何业务域 `code` 范围的现有变更文件（只提示，不自动更新快照）；轻量结构巡检只确认清单外新入口、已删除入口或失效路径，不重读实现。
- 更新原则：先读旧文档再局部编辑，保留人工内容，只替换失效或与代码冲突部分（冲突以代码为准并在待确认记录，无法确认的进待确认）；核对后用 `--mark-verified` 更新 `baseline`（当前 `HEAD`）、`baseline_branch`（当前分支）、`verified`（当前 `code` 快照），未核对的不改；新业务域和调整拆分边界须先经用户确认再加入 manifest 与 `verification.yaml`，无 git 不写 `baseline` 但仍可写快照。

## 校验脚本

在仓库根运行 `node "<skill目录>/scripts/validate-kb.mjs"`；支持 `--root`、`--changed`、`--mark-verified <feature-id[,feature-id]>|<project>/*|all`、`--print-agents-block`、`--verbose`、`--help`。零第三方依赖，主要检查：

- `manifest.yaml`：字段/id/工程/路径/`related` 合法；不得含 `code`/`baseline`/`baseline_branch`/`verified`/`docs`/`project`；根为 git 顶层且无重复 `.agents/manifest.yaml`。
- `verification.yaml`：`version` 为 1、key 与 manifest 一致；`code` 路径存在且无通配符/绝对路径/`..`；`baseline`/`baseline_branch`/`verified` 合法；分支不一致或 detached HEAD 给聚合警告。
- 布局与文档：key 与 `projects` 一致；各域目录须有 `README.md` 且只允许扁平 `.md`，游离文档或嵌套子目录报错；必备章节非空、保留的可选章节非空；代码导航有表格和仓库内链接；大域 README `## 子文档` 表格与目录子文档双向一致。
- 链接与符号：本地链接在仓库内且目标存在；括号内反引号符号按词边界与完整点号匹配（目录目标也匹配子目录/文件名与源码文本）；文档引用源码未纳入任何域 `code` 给警告。
- 警告项：README <40 行、子文档 <30 行、任意文档 >140 行、待确认 >5 条、无锚点待确认（正文 `无`/`无。`/`（无）` 豁免）、manifest >24KB、verification >32KB、单域 `code` >20 项、专题 `AGENTS.md` 无入口或业务域未反向 `related`、缺 `项目概述`/`关键规则` 标题、发现未声明工程目录。
- `AGENTS.md`：有且仅有一个合法入口块且与 `--print-agents-block` 模板一致，标记外无业务入口标记片段。
- `--changed` 输出直接受影响域及文件、related 间接受影响域、未归属任何域 `code` 的现有变更文件；`--mark-verified` 只更新指定 feature 的 `baseline`/`baseline_branch`（git）与当前 `code` 的 `verified` 快照。
