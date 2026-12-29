
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { importSkillFromWorkspace, updateSkillFromSource, createAgentWorkspace, getAllWorkspaceSkills, toggleSkillSet, toggleWorkspaceSkill, upgradeDefaultSkillsInWorkspaces } from "./agent-workspace-manager"
import { getDefaultSkillsDir, getInactiveSkillsDir, getWorkspaceSkillsDir } from "./config-paths"
import { deduplicateMarketplaceSkills, getSkillMarketplace, installMarketplaceSkill } from "./skill-marketplace-service"
import type { MarketplaceSkillCandidate } from "./skill-marketplace-service"

const TEST_DIR = "/tmp/proma-skill-marketplace-test"

function writeSkill(dir: string, slug: string, version: string, category: string): void {
  const skillDir = join(dir, slug)
  mkdirSync(skillDir, { recursive: true })
  writeFileSync(join(skillDir, "SKILL.md"), "---\nname: " + slug + "\ndescription: " + slug + " 描述\nversion: " + version + "\ncategory: " + category + "\n---\n内容\n", "utf-8")
}

function marketplaceSkill(name: string, source: MarketplaceSkillCandidate["source"], contentSignature?: string): MarketplaceSkillCandidate {
  return {
    id: source + ":" + name,
    slug: name,
    name,
    source,
    installStatus: "available",
    enabled: true,
    contentSignature,
  }
}

describe("Skills 集市与 Skill Set", () => {
  beforeAll(() => { process.env.PROMA_TEST_CONFIG_DIR = TEST_DIR })
  beforeEach(() => { rmSync(TEST_DIR, { recursive: true, force: true }); mkdirSync(TEST_DIR, { recursive: true }) })
  afterAll(() => { rmSync(TEST_DIR, { recursive: true, force: true }); delete process.env.PROMA_TEST_CONFIG_DIR })

  test("Given 内置 Agent Reach When 从集市安装 Then 元数据和参考文件均可用", () => {
    const source = join(import.meta.dir, "../../../default-skills/agent-reach")
    cpSync(source, join(getDefaultSkillsDir(), "agent-reach"), { recursive: true })
    const workspace = createAgentWorkspace("Agent Reach")
    expect(getSkillMarketplace(workspace.slug).find((item) => item.slug === "agent-reach" && item.source === "builtin")?.version).toBe("1.0.0")
    installMarketplaceSkill(workspace.slug, { source: "builtin" }, "agent-reach")
    const installed = join(getWorkspaceSkillsDir(workspace.slug), "agent-reach")
    for (const file of ["SKILL.md", "references/capabilities.md", "references/maintenance.md", "references/sessions.md"]) {
      expect(existsSync(join(installed, file))).toBe(true)
    }
  })

  test("Given 明确的 Skill Set 成员 When 批量停用再启用 Then 仅移动对应 Skills", () => {
    const workspace = createAgentWorkspace("批量切换")
    writeSkill(getWorkspaceSkillsDir(workspace.slug), "marketing-brand", "1.0.0", "营销")
    writeSkill(getWorkspaceSkillsDir(workspace.slug), "research-note", "1.0.0", "研究")
    writeSkill(getInactiveSkillsDir(workspace.slug), "marketing-copy", "1.0.0", "营销")
    expect(toggleSkillSet(workspace.slug, ["marketing-brand", "marketing-copy"], false)).toEqual(["marketing-brand"])
    expect(existsSync(join(getInactiveSkillsDir(workspace.slug), "marketing-brand"))).toBe(true)
    expect(existsSync(join(getWorkspaceSkillsDir(workspace.slug), "research-note"))).toBe(true)
    expect(toggleSkillSet(workspace.slug, ["marketing-brand", "marketing-copy"], true).sort()).toEqual(["marketing-brand", "marketing-copy"])
    expect(getAllWorkspaceSkills(workspace.slug).filter((skill) => skill.slug.startsWith("marketing-")).every((skill) => skill.enabled)).toBe(true)
  })

  test("Given 新建工作区 When 初始化默认 Skills Then 只启用核心集合", () => {
    const defaults = getDefaultSkillsDir()
    writeSkill(defaults, "find-skills", "1.0.0", "工具")
    writeSkill(defaults, "skill-creator", "1.0.0", "工具")
    writeSkill(defaults, "proma-coach", "1.0.0", "工具")
    writeSkill(defaults, "proma-memory", "1.0.0", "工具")
    writeSkill(defaults, "pdf", "1.0.0", "文档")

    const workspace = createAgentWorkspace("精简默认 Skills")

    expect(getAllWorkspaceSkills(workspace.slug).map((skill) => skill.slug).sort()).toEqual([
      "find-skills",
      "proma-coach",
      "skill-creator",
    ])
  })

  test("Given 已有工作区 When 启动升级 Then 不把非核心内置 Skill 补回", () => {
    const workspace = createAgentWorkspace("升级精简默认 Skills")
    writeSkill(getDefaultSkillsDir(), "pdf", "1.0.0", "文档")

    upgradeDefaultSkillsInWorkspaces()

    expect(getAllWorkspaceSkills(workspace.slug).some((skill) => skill.slug === "pdf")).toBe(false)
  })

  test("Given 集市来源 When 安装和更新 Then 分类可发现且保留停用状态", () => {
    const target = createAgentWorkspace("目标工作区")
    const source = createAgentWorkspace("来源工作区")
    writeSkill(getWorkspaceSkillsDir(source.slug), "marketing-brand", "1.0.0", "营销")
    const available = getSkillMarketplace(target.slug).find((item) => item.sourceWorkspaceSlug === source.slug && item.slug === "marketing-brand")
    expect(available?.category).toBe("营销")
    expect(available?.installStatus).toBe("available")
    installMarketplaceSkill(target.slug, { source: "workspace", sourceWorkspaceSlug: source.slug }, "marketing-brand")
    expect(getAllWorkspaceSkills(target.slug).find((skill) => skill.slug === "marketing-brand")?.enabled).toBe(true)
    toggleWorkspaceSkill(target.slug, "marketing-brand", false)
    writeSkill(getWorkspaceSkillsDir(source.slug), "marketing-brand", "1.1.0", "营销")
    const update = getSkillMarketplace(target.slug).find((item) => item.sourceWorkspaceSlug === source.slug && item.slug === "marketing-brand")
    expect(update?.installStatus).toBe("update_available")
    installMarketplaceSkill(target.slug, { source: "workspace", sourceWorkspaceSlug: source.slug }, "marketing-brand")
    const installed = getAllWorkspaceSkills(target.slug).find((skill) => skill.slug === "marketing-brand")
    expect(installed?.enabled).toBe(false)
    expect(installed?.version).toBe("1.1.0")
  })

  test("来源一致也不得覆盖本地附件，失效来源不能接管禁用项", () => {
    const a = createAgentWorkspace("Origin A")
    const b = createAgentWorkspace("Independent B")
    const c = createAgentWorkspace("Destination C")
    const slug = "same"
    writeSkill(getWorkspaceSkillsDir(a.slug), slug, "1.0.0", "工具")
    writeSkill(getWorkspaceSkillsDir(b.slug), slug, "3.0.0", "工具")
    importSkillFromWorkspace(c.slug,a.slug,slug)
    toggleWorkspaceSkill(c.slug,slug,false)
    const local = join(getInactiveSkillsDir(c.slug),slug,"notes.txt")
    writeFileSync(local,"personal")
    writeSkill(getWorkspaceSkillsDir(a.slug),slug,"2.0.0","工具")
    expect(() => updateSkillFromSource(c.slug,slug)).toThrow(/本地/)
    expect(() => installMarketplaceSkill(c.slug,{source:"workspace",sourceWorkspaceSlug:b.slug},slug)).toThrow(/冲突/)
    expect(existsSync(local)).toBe(true)
    rmSync(local)
    expect(updateSkillFromSource(c.slug,slug).enabled).toBe(false)
    expect(existsSync(join(getWorkspaceSkillsDir(c.slug),slug))).toBe(false)
  })

  test("Given 同名镜像和增长调度包装 When 构建集市 Then 只保留优先来源与可执行 Skill", () => {
    const items = deduplicateMarketplaceSkills([
      marketplaceSkill("pdf", "builtin"),
      marketplaceSkill("pdf", "claude"),
      marketplaceSkill("pdf", "personal"),
      marketplaceSkill("pdf-processor", "personal"),
      marketplaceSkill("guizang-ppt-skill", "builtin"),
      marketplaceSkill("pptx", "builtin"),
      marketplaceSkill("growth-copilot", "personal"),
      marketplaceSkill("growth-scout", "personal"),
    ])
    expect(items.map((item) => item.name)).toEqual(["pdf", "pptx", "growth-scout"])
    expect(items[0]?.source).toBe("builtin")
  })

  test("Given 不同名称但正文相同的来源镜像 When 构建集市 Then 只保留优先来源", () => {
    const items = deduplicateMarketplaceSkills([
      marketplaceSkill("adaptyv", "builtin", "same-content"),
      marketplaceSkill("claude-plugin-adaptyv", "personal", "same-content"),
      marketplaceSkill("adaptyv", "personal", "same-content"),
    ])
    expect(items.map((item) => item.name)).toEqual(["adaptyv"])
  })

  test("Given 块标量 description 的 SKILL.md When 构建集市 Then 多行描述完整保留", () => {
    const builtinDir = getDefaultSkillsDir()
    const slug = "block-scalar-fixture"
    mkdirSync(join(builtinDir, slug), { recursive: true })
    writeFileSync(
      join(builtinDir, slug, "SKILL.md"),
      "---\nname: " + slug + "\nversion: 1.0.0\ndescription: |\n  第一行摘要。\n  第二行触发词说明。\nod:\n  mode: prototype\n---\n正文\n",
      "utf-8",
    )
    try {
      const items = getSkillMarketplace("workspace-block-scalar-fixture")
      const found = items.find((item) => item.slug === slug)
      expect(found?.description).toBe("第一行摘要。\n第二行触发词说明。")
      expect(found?.version).toBe("1.0.0")
      expect(found?.name).toBe(slug)
    } finally {
      rmSync(join(builtinDir, slug), { recursive: true, force: true })
    }
  })
})
