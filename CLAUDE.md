@AGENTS.md

## Claude Code

- Invoke the repo skills with `/fix-issue` for triage, `/fix-issue <number>` to investigate a named issue, and `/silo-watch` when the maintainer asks for an upstream review. Use `/unslop` for the final prose pass required by the shared instructions.
- In Claude Code cloud sessions, use the GitHub REST commands in the `fix-issue` procedure. Those sessions block GitHub GraphQL, which `gh issue list` and `gh issue view` depend on.
- Claude Code may merge under the maintainer's 2026-12-27 rule once the build and tests pass, one independent review is done, and every review comment has an answer. Changes to parental controls or sign-in still require a physical TV check before merging. Follow the shared release TV checks.
