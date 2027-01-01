---
name: research
description: Investigate a question against high-trust primary sources and capture the findings as a Markdown file in the repo. Use when the user wants a topic researched, docs or API facts gathered, or reading legwork delegated to a background agent.
---

Spin up a **background agent** to do the research, so you keep working while it reads. Start it with a fresh context window.

On DeepSeek Harness, dispatch a fresh `subagent` (never `subagent_fork`) with the question and the job below in its prompt. The `subagent` call returns a name immediately and the child runs asynchronously; do not ask the child to load this skill again and spawn another agent. Keep working until the completion notice arrives, or use `wait_agent` when you are blocked on the findings.

Its job:

1. Investigate the question against **primary sources** (official docs, source code, specs, first-party APIs), not a secondary write-up of them. Follow every claim back to the source that owns it.
2. Write the findings to a single Markdown file, citing each claim's source.
3. Save it where the repo already keeps such notes; match the existing convention, and if there is none, put it somewhere sensible and say where.
