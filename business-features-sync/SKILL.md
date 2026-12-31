---
name: business-features-sync
description: 在完成业务规则、入口或跨工程契约改动后，或用户要求同步、更新 .agent 业务知识库时使用；只做受影响业务域的轻量增量同步，不用于首次建库、新增业务域或大范围重构。会在修改文档后运行校验并推进 baseline 与代码快照。
---

# 业务知识库轻量同步

用于普通编码会话结束前或用户要求同步知识库时，按变更影响范围局部更新文档。完整建库、新增业务域、调整子文档拆分边界不在本技能内，遇到时提示使用 `business-features-create` 并先给确认包。格式与证据规则见同级 `business-features-create/references/manifest-and-docs.md`，仅在核对模板时读取。

1. **确认根目录与布局**：仓库根须为 git 顶层目录；整个仓库只能有根目录一份 `.agent/`，发现嵌套 `.agent/manifest.yaml` 时先报告并停止写入。
2. **计算受影响业务域**：在仓库根运行同级 `business-features-create/scripts/validate-kb.mjs` 的 `--changed`。Windows PowerShell 常用路径示例：`node "$env:USERPROFILE\.config\opencode\skills\business-features-create\scripts\validate-kb.mjs" --changed`（实际技能目录不同时替换路径）。
3. **区分变更类型**：仅规则、入口、字段、配置或代码位置变化继续下一步；出现新业务能力、需新增/合并业务域、调整子文档拆分边界或工程布局时，告知用户使用 `business-features-create` 并先确认；无受影响业务域时只运行完整校验并汇报无变更。
4. **外科手术式更新文档**：只读取受影响业务域现有文档和相关代码，保留成立的人工文字与踩坑记录，只改失效或与代码不符的部分；新增规则附仓库内代码链接和符号，无法证明的内容写入“待确认 / 当前目录代码未体现”，新旧冲突以代码为准并在待确认说明。涉及跨域基础设施时同步检查 `runtime-architecture` 专题及双向 `related`；发现新的跨域硬约束时在汇报中建议补入 `AGENTS.md` 关键规则。
5. **完整校验**：运行同一脚本（不带 `--changed`），修复全部错误；警告修复或在汇报中说明，不得删除必备章节、文档登记或放宽检查绕过错误。
6. **推进快照**：对实际核对并完成更新的业务域运行 `--mark-verified <feature-id>`（支持逗号分隔、`<工程>/*`、`all`），不要为无关业务域批量更新。
7. **汇报**：受影响业务域、实际修改、修复的失效路径或符号、保留的人工内容、新增待确认项、校验与 `--mark-verified` 结果；涉及新硬约束或边界调整时补充建议。

约束：不修改业务代码、不执行 git commit；不修改 `AGENTS.md` 入口块之外的人工章节；不新增 manifest 业务域或扩大/缩小已有 `code` 范围（除非用户明确确认）；文档用简体中文，规则一条一个条件 → 结果，带仓库内代码依据，不写行号、不引用仓库外路径。
