const fs = require("node:fs/promises");
const path = require("node:path");

const BUNDLED_SKILLS = [
  {
    name: "ctxbin",
    description:
      "Use ctxbin for context handoff, remote skill and agent management, backup and recovery, and explicitly requested local sync into Claude Code, Codex, or Antigravity.",
    shortDescription: "Context handoff, selected local sync, and backup/recovery",
  },
  {
    name: "ctxbin-branch",
    description:
      "Use right after making the first git commit of a session on any working branch other than main, master, or develop, to register it once with ctxbin branch set. Also use when the user marks a branch done or asks to list or clean up tracked branches.",
    shortDescription: "Register working branches on first commit; list and complete them",
  },
];

async function main() {
  const root = path.resolve(__dirname, "..");
  const pkgPath = path.join(root, "package.json");
  const addonSrc = path.join(root, "agent-addon.md");
  const distRoot = path.join(root, "dist");
  const addonDest = path.join(distRoot, "agent-addon.md");

  try {
    await fs.mkdir(distRoot, { recursive: true });
    const pkg = JSON.parse(await fs.readFile(pkgPath, "utf8"));

    for (const skill of BUNDLED_SKILLS) {
      const src = path.join(root, "skills", skill.name, "SKILL.md");
      const destDir = path.join(root, "dist", "skills", skill.name);
      const dest = path.join(destDir, "SKILL.md");
      const skillText = await fs.readFile(src, "utf8");
      const frontmatter = [
        "---",
        `name: ${skill.name}`,
        `description: ${skill.description}`,
        "metadata:",
        `  short-description: ${skill.shortDescription}`,
        `  version: ${pkg.version}`,
        "---",
        "",
        "",
      ].join("\n");
      await fs.mkdir(destDir, { recursive: true });
      await fs.writeFile(dest, frontmatter + skillText, "utf8");
    }

    await fs.copyFile(addonSrc, addonDest);
  } catch (err) {
    if (err && err.code === "ENOENT") {
      return;
    }
    throw err;
  }
}

main().catch((err) => {
  process.stderr.write(String(err) + "\n");
  process.exit(1);
});
