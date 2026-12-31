---
name: business-features-create
description: 为当前仓库（前端、后端或全栈）生成或更新 .agents 业务知识库，维护 AGENTS.md 知识库入口，把业务规则定位到代码。仅由用户手动调用。
disable-model-invocation: true
---

# 业务知识库生成与更新

把“业务域 → 业务规则 → 代码位置”固化为 `.agents` 文档，只写业务规则、关键约束和定位线索，不复制实现细节。知识库固定一份于仓库根 `.agents/`，覆盖全部工程；发现子工程或其它目录有第二份 `.agents/manifest.yaml`，先以 git 顶层合并或删除。多工程用 `.agents/features/<工程目录>/<业务域>/`，单工程用 `.agents/features/<业务域>/`。

按需读参考，不要一次全部加载：写文档/模板/清单前读 `references/manifest-and-docs.md`；盘点业务域、拆分大域或判断运行架构专题时读 `references/discovery-patterns.md`。

## 边界

- 只处理当前仓库；根优先取 git 顶层，无 git 取包含全部工程的根，不建在子工程下；扫描全部工程，不读/不引用仓库外代码或路径。
- 不区分技术栈；用工程目录或 `pom.xml`、`package.json`、`pyproject.toml`、`go.mod` 等标记识别工程。
- 纯技术基础设施不单独成域；经用户确认可生成 `runtime-architecture` 专题（多工程 `<工程>/runtime-architecture`），只写公共机制和约束，业务域用 `related` 双向关联（判断见 `discovery-patterns.md`，形态见 `manifest-and-docs.md`）。
- 只生成 `.agents/manifest.yaml`、`.agents/verification.yaml`、`.agents/features/` 并维护 `AGENTS.md` 入口块；不改业务代码，不 commit，保留换行和编码。字段分工：manifest 只放 `title/summary/when_to_read/keywords/related`；`code/baseline/baseline_branch/verified` 放 `verification.yaml`；两份文件 feature key 集合一致；`docs`/`project` 不得写回 manifest。
- 规则须能追溯到当前仓库代码；无法证明的写“待确认 / 当前目录代码未体现”并附反引号符号/路径锚点；文档简体中文，feature id 小写 kebab-case。
- 建库和大更新仅由用户手动调用；普通会话同步用 `business-features-sync`。

## 判断模式

1. 确定根目录、确认只有一份 `.agents` 并扫描整个根；根本身是工程用单工程布局，根下有多个工程目录用多工程布局。
2. 无 `.agents/manifest.yaml` 进入“初始化”，存在则进入“更新”；更新时对比 manifest `projects`/`features` 与工程目录，新增/移除工程先确认，用户点名业务域加入范围，找不到 id 先问清楚。
3. 需确认其他工程/服务端逻辑时不读其他工程代码，提示到对应工程目录生成或更新知识库后分别读取。

## 初始化

### 1. 盘点并给出确认包

按 `references/discovery-patterns.md` 盘点全部工程，识别业务域候选与运行架构专题；后端/全栈多业务域仓库涉及多项跨域机制时默认推荐生成专题，与业务文档同批完成。写文件前一次性展示确认包并等用户确认：

1. 仓库根目录、扫描范围、工程列表和布局模式。
2. 业务域表：`工程 / id / 业务名 / 范围 / 代码路径 / 关联业务`，小域标“单文档”。
3. 大域子文档拆分方案表：`子文档 | 覆盖的用户旅程 | 入口 → 下一步 → 保存对象 | 为什么不与其他专题合并`（方法见 `discovery-patterns.md`《子文档拆分》）。
4. 待确认项：按适用情况使用 `产品/交互`、`跨工程/服务端`、`历史遗留` 分类，每条附反引号符号/路径锚点并给建议或优先级。
5. 运行架构专题方案（README、子文档、覆盖代码、关联业务与反向 `related`），或说明不生成的原因。
6. `AGENTS.md` 处理方式：不存在给概述草稿和带代码证据的关键规则候选；已存在说明只替换入口块、不改其他内容，专题入口缺失给建议文本。
7. 业务域/文档较多时附分批生成计划：按工程或核心域拆批，可整体或按批确认；每批只写已确认业务域、专题和清单条目，未确认批次不写，汇报列出未覆盖域，下批前重新巡检。

关键规则只能来自当前仓库可确认的配置、脚本、目录结构、现有文档或用户补充，不编造流程和约定；确认后才能写文件，调整根目录、工程列表或拆分边界时重新给确认包。

### 2. 生成文档与清单

按确认批次和业务域读相关代码，生成 `.agents/features/<id>/README.md` 或 `.agents/features/<工程目录>/<id>/README.md`（目录由 key 推导，只放直接子级 `.md`）。小域用单文档 README；大域 README 保留总览和 `## 子文档` 表格链接全部子文档；分批时只登记本批已确认业务域。

按 `references/manifest-and-docs.md` 的模板、篇幅、可选章节与证据要求写文档和两份清单：只写业务规则、关键约束和定位线索，不粘贴源码；每条非显而易见规则附仓库内相对链接和符号，不写行号；文档目录与集合由 feature key 推导，不在 manifest 登记。

### 3. 维护 AGENTS.md

- 不存在：按首次骨架生成，写入规范入口块、经确认的项目概述和关键规则；有专题时关键规则含专题阅读入口和硬约束。
- 已存在：只插入或更新 `business-features-create` 入口块并保留其他内容；标记外人工内容不自动修改。入口块只通过 `validate-kb.mjs --print-agents-block` 获取，详细规则见 `manifest-and-docs.md`《AGENTS.md 行为》。

### 4. 校验并汇报

在仓库根运行 `node "<skill目录>/scripts/validate-kb.mjs"`，修复全部错误再交付；警告需修复或说明，不得删除必备章节、子文档表条目或放宽检查绕过错误。汇报业务域数、文档清单、`AGENTS.md` 处理方式、校验结果、待确认项数量；分批时说明本批范围、已完成批次和未覆盖域。

校验脚本支持 `--root`、`--changed`、`--mark-verified <feature-id|工程/*|all>`、`--print-agents-block`、`--verbose`，行为见 `references/manifest-and-docs.md` 或 `--help`。

## 更新

1. 结合 `verified` 与 `baseline` 运行 `--changed`，读取直接/related 间接受影响域与未覆盖变更文件并做轻量结构巡检（新入口、已删除入口、失效路径）；无 git/baseline 时用巡检和用户指定范围代替 diff 并说明降级。
2. 普通同步用 `business-features-sync`；手动按 `--changed` → 判断是否影响规则/入口 → 局部修改受影响文档和相关代码（纯实现细节可跳过改文档，校验后直接 `--mark-verified`）→ 完整校验 → `--mark-verified`。
3. 清单外变更：新业务能力先确认是否新增业务域；非业务变更不新增域；删除/改名入口同步导航；拆分边界调整先给方案并等确认；无受影响域只校验并汇报。
4. 更新文档：先读旧文档再局部修改，保留人工文字和踩坑记录；冲突以代码为准并在待确认说明；重命名用 `git diff --name-status --find-renames <baseline>` 批量替换；新跨域硬约束建议补 `AGENTS.md`。
5. 运行同一脚本修复全部错误，只对实际核对域 `--mark-verified`；汇报受影响域、改动、失效路径、保留内容、新增待确认、校验与降级原因。

## 完成标准

- `.agents/manifest.yaml` 与 `.agents/verification.yaml` 可解析且 feature key 集合一致，文档、关联、代码范围、分支与快照通过校验；多工程 key 前缀是已声明工程目录；manifest 不含 `docs`/`project` 等禁止字段；根外无重复 `.agents/manifest.yaml`。
- 专题结构完整且有阅读入口和双向关联；文档必备章节非空、可选章节按需保留；各域目录有 `README.md` 且只含扁平 `.md`；大域 README `## 子文档` 表与目录子文档双向一致；规则有代码证据，猜测和其他工程事项写待确认；分批时已登记域通过校验，未生成域不写 manifest。
- `AGENTS.md` 有且仅有一个合法入口块且与脚本模板一致；本地链接在仓库内且目标存在；未改业务代码、未提交 git、未读写其他工程代码。
