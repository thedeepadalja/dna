#!/usr/bin/env node
/**
 * Public repository safety check.
 * Guards against leaking secrets, private workspace paths, or unintended
 * attribution trailers into the public repository.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const SKIP_DIRS = new Set(['node_modules', '.git'])
const SKIP_FILES = new Set([
  'scripts/check-public-safety.mjs',
  '.githooks/commit-msg',
  '.claude/hooks/block-unsafe-commit.sh',
  '.claude/project-board.local.md',
  'check-generic.config.json',
])

const RULES = [
  { name: 'private-repo-ref', re: /\b(?:prompt-to-both|ptb-lead)\b/i },
  { name: 'private-brain-ref', re: /\.brain\//i },
  { name: 'local-user-path', re: /\/Users\/deepadalja/i },
  { name: 'secret-token', re: /(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9]{20,}|figd_[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{20,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)/ },
  { name: 'ai-trailer', re: /^Co-Authored-By:.*\b(?:anthropic|claude|gemini|google|openai|chatgpt|copilot|cursor|bot)\b/i },
  { name: 'ai-model-name', re: /\b(?:anthropic|gemini|antigravity|sonnet|opus|haiku|openai|chatgpt)\b/i },
]

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full, out)
    } else if (entry.isFile()) {
      const rel = path.relative(ROOT, full).split(path.sep).join('/')
      if (!SKIP_FILES.has(rel)) out.push({ full, rel })
    }
  }
  return out
}

const files = walk(ROOT)
const hits = []

for (const { full, rel } of files) {
  let buf
  try { buf = fs.readFileSync(full) } catch { continue }
  if (buf.includes(0)) continue
  const lines = buf.toString('utf8').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    for (const rule of RULES) {
      if (rule.re.test(line)) {
        hits.push({ rel, line: i + 1, rule: rule.name, text: line.trim().slice(0, 120) })
      }
    }
  }
}

if (hits.length) {
  console.error(`\n✗ check:public-safety: ${hits.length} issue(s) found:`)
  for (const h of hits) console.error(`  [${h.rule}] ${h.rel}:${h.line}  ${h.text}`)
  process.exit(1)
}

console.log(`✓ check:public-safety: all ${files.length} files clean`)
