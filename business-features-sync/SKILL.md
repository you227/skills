---
name: business-features-sync
description: 在完成业务规则、入口或跨工程契约改动后，或用户要求同步、更新 .agents 业务知识库时使用；只做受影响业务域的轻量增量同步，不用于首次建库、新增业务域或大范围重构。会在修改文档后运行校验并推进 baseline、baseline_branch 与代码快照。
---

# 业务知识库轻量同步

普通会话结束前或用户要求时，按变更影响范围局部更新文档。完整建库、新增业务域、调整子文档拆分边界不在本技能内，遇到时提示使用 `business-features-create` 并先给确认包。格式与证据规则见同级 `business-features-create/references/manifest-and-docs.md`，仅在核对模板时读取。

1. **确认根目录与布局**：仓库根为 git 顶层；全仓库只能有根目录一份 `.agents/`，发现嵌套 `.agents/manifest.yaml` 先报告并停止写入。定位读 `.agents/manifest.yaml`；文档路径由 feature key 推导 `.agents/features/<feature-key>/README.md`，子文档见 README `## 子文档` 表；`.agents/verification.yaml` 仅由脚本读，不要整篇加载。
2. **计算受影响业务域**：在仓库根运行同级 `business-features-create/scripts/validate-kb.mjs --changed`。输出含直接受影响域、related 间接受影响域、未归属任何域 `code` 的现有变更文件；后者若属新业务入口，先评估补 `code` 或确认新增域。
3. **区分变更类型**：仅实现细节、重构或注释变化（不改规则、入口、字段、校验、边界）不重写文档，校验后直接对该域 `--mark-verified`；涉及规则、入口、字段、配置或代码位置变化继续下一步。出现新业务能力、需新增/合并业务域、调整拆分边界或工程布局时，告知用户使用 `business-features-create` 并先确认；无受影响域只校验并汇报。
4. **更新文档**：只读受影响域文档和相关代码，优先 diff、相关小节和涉及符号，不默认整篇重读。
   - 保留人工文字与踩坑记录，只改失效或与代码不符处；新增规则附仓库内链接和符号；无法证明的写“待确认 / 当前目录代码未体现”并带反引号符号/路径锚点；新旧冲突以代码为准并记录待确认。
   - 新增/删除子文档只增删 `.agents/features/<feature-key>/` 下 `.md` 并更新 README `## 子文档` 表，不改 manifest。
   - 涉及跨域基础设施时检查 `runtime-architecture` 专题及双向 `related`；新跨域硬约束在汇报中建议补入 `AGENTS.md`。
   - 路由元数据改 `.agents/manifest.yaml`（不写回 `docs`/`project`），代码归属改 `.agents/verification.yaml`；提示文档引用源码未覆盖时补 `code` 或调整依据。
5. **完整校验**：运行同一脚本，修复全部错误；警告修复或说明，不得删除必备章节、子文档表条目或放宽检查绕过错误。
6. **推进快照**：对实际核对并更新的业务域运行 `--mark-verified <feature-id>`（多域/`<工程>/*`/`all`），不要为无关域批量更新；无需改文档但已核对的域也要推进。它同时更新 `baseline`、`baseline_branch`、`verified`；提示分支不一致时先切回或核对后再推进。
7. **汇报**：受影响域、实际改动、修复的失效路径或符号、保留的人工内容、新增待确认项、校验与 `--mark-verified` 结果；涉及新硬约束或边界调整时补充建议。

约束：不改业务代码、不 commit；不改 `AGENTS.md` 入口块之外的人工章节；不新增 manifest 业务域或随意扩大/缩小 `verification.yaml` 已有 `code` 范围（需用户确认）；不向 manifest 写回 `docs`/`project`；不手改 `verification.yaml` 的 `baseline`/`baseline_branch`/`verified`；文档简体中文，一条规则一个“条件 → 结果”，带仓库内代码依据，不写行号、不引用仓库外路径。
