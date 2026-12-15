# CLAUDE.md

@AGENTS.md

## Claude Code specifics

- `CLAUDE.local.md` (gitignored) may hold private context, the private reference app, and the personal-data denylist. Use it; never repeat it in tracked files, commits or pull requests.
- Commit trailer: `Co-Authored-By: Claude <model> <noreply@anthropic.com>` only, without session links. The `commit-msg` hook refuses `Claude-Session:` lines.
- Pull request bodies: no session links either. Check one with `node scripts/check-private.ts --stdin`.
- Subagents building a roadmap piece work in their own worktree and branch, and get these rules in their brief.
