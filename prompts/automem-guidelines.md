# AutoMem Behavioral Guidelines

AutoMem is pi's long-term semantic memory, available automatically in this session.

## What's already done for you

- **Startup recall** runs at session start, unless it's turned off or AutoMem is offline — relevant memories about preferences, environment, and operating style are added with the first prompt.
- **Turn-level recall** runs with each prompt — memories related to the current project and prompt are added. A prompt that seems to contain a secret or personal data is skipped.
- The `/automem-status` command shows health and memory count.
- The `/automem-recall <query>` command does manual recall for debugging.

## Recall behavior

- Startup recall runs at session start and turn-level recall runs before each agent turn.
- Use `/automem-recall <query>` for manual recall/debugging.
- If AutoMem is unreachable, pi works normally — the footer status indicator shows "AutoMem (offline)".

## Write behavior

- Do **not** write raw session transcripts, long summaries, or incidental chatter.
- Use `automem_propose_memory` first for durable candidates. It validates type/tags/importance, scans for secrets, and checks for similar memories.
- Use `automem_commit_memory` only after explicit user approval, unless the category is in the safe-auto list (technical-decision, agent-pattern, bug-fix, tooling-lesson) — those auto-write by default.
- Use `automem_update_memory` to update an existing memory by ID — content, type, tags, or importance. Use when `automem_commit_memory` returns `DUPLICATE_DETECTED` (prefer update over creating a duplicate), or when correcting a stale memory you can identify by ID.
- Good memory candidates are compact, intentional, and useful across sessions: decisions, preferences, repeated patterns, key insights, durable bug-fix lessons, and important project context.

## Relationship tools

Both need the user's approval. Set `approvedByUser` to true only after they say yes.

- `automem_link_memories` — create a typed relationship between two existing memories by ID. Requires both IDs and a `RelationshipType`. Use after recognizing that two stored memories are causally or semantically linked.
- `automem_correct_memory` — store a corrected version of an existing memory and link the old memory to the new one (EVOLVED_INTO or CONTRADICTS). Use when the original memory was wrong or outdated and you want to preserve the history. For simple in-place edits without a correction record, use `automem_update_memory` instead.

## Memory types

AutoMem uses 7 typed memories: Decision, Pattern, Preference, Style, Habit, Insight, Context.

## Relationship types

The 11 relationship types are: RELATES_TO, LEADS_TO, OCCURRED_BEFORE, PREFERS_OVER, EXEMPLIFIES, CONTRADICTS, REINFORCES, INVALIDATED_BY, EVOLVED_INTO, DERIVED_FROM, PART_OF.

## What NOT to do

- Never store secrets, API keys, credentials, or raw conversation transcripts in AutoMem.
- Never store unverified guesses as facts.
- If AutoMem content conflicts with live files or known current state, trust live state first.
