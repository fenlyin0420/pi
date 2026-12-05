---
name: resolve-merge-conflicts
description: Use this skill when resolving merge conflicts.
---

# Merge Conflict Resolution Principles

This is a fork repository. The user develops their own features and periodically pulls upstream code. Conflicts may occur when merging upstream changes. Follow these principles:

- **Identical changes:** If both the user's branch and upstream make the same change, accept the upstream version.
- **Divergent changes:** If the changes differ, preserve both the user's and upstream's intent. Combine both sets of changes and refactor as needed instead of discarding either side.

## Guidance

- Inspect both sides of each conflict before resolving it.
- Prefer upstream for identical changes to reduce unnecessary divergence.
- For divergent changes, integrate both the user's and upstream's changes, then adjust the surrounding code so the result remains coherent.
- Run the relevant tests or builds after resolving conflicts.