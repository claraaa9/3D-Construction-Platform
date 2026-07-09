---
name: collab-handoff
description: Coordinate the Platform-3D Construction multi-agent project handoff. Use when Codex is acting as leader, joining as a project agent, creating or updating the collaboration ledger, reporting role status, assigning parallel agents, or preparing initialization prompts for frontend, backend, toolchain, QR, reviewer, or project-progress agents.
---

# Collab Handoff

This skill keeps the 3D generation platform collaboration organized as a signed handoff ledger. It is intentionally operational: read the ledger, identify the role, report status, do the assigned work, and leave the next agent enough context to continue.

## Core Files

- Main ledger: `/Users/lizitong/Documents/Platform-3D Construction/协作交接.md`
- Copyable role prompts: `references/agent-prompts.md`
- Existing progress source: `/Users/lizitong/Documents/Project-3D construction`
- Coordination workspace: `/Users/lizitong/Documents/Platform-3D Construction`

## Onboarding Loop

1. Read the main ledger from top to bottom.
2. Read only the role prompt in `references/agent-prompts.md` that matches your signature.
3. Confirm your signature, write scope, and whether your task is read-only or editing.
4. Check `STATE` and `Open Handoffs` for work assigned to your signature.
5. Do the smallest useful unit of work.
6. Update the ledger with:
   - status: `TODO`, `IN_PROGRESS`, `BLOCKED`, `DONE`, or `NEEDS_USER`
   - files read or changed
   - commands run and exact verification result
   - next handoff, with owner signature

## Role Signatures

Use these signatures exactly in ledger updates:

- `leader`: project lead and the user's eyes. Owns coordination, scope, and sequencing.
- `project-cartographer`: reads the existing project completely and summarizes progress, risks, and to-dos.
- `frontend-guardian`: supervises product UI, frontend workflow, and visual QA.
- `toolchain-scout`: finds real 3D generation, reconstruction, viewer, and QA toolchains.
- `backend-integrator`: connects selected real toolchains to backend adapters and APIs.
- `qr`: Quality & Requirements lead. Owns acceptance criteria, milestones, and project truth.
- `reviewer`: code review, smoke tests, regression checks, and release readiness.
- `docs-keeper`: keeps handoff, README, API docs, and setup notes consistent.

## Parallel Work Rules

- Run read-only discovery agents in parallel when they answer different questions.
- Split editing agents by disjoint write scope before they start.
- Start `backend-integrator` only after the target adapter and required credentials/runtime are clear.
- Start `reviewer` after code changes or when a smoke-test gate is requested.
- Do not let multiple agents edit the same file family unless `leader` explicitly serializes them.

## Project Guardrails

- Preserve the product goal: upload images/video/text -> choose modeling method -> generate -> preview/export/save -> browse assets.
- Treat QA and validation as auxiliary post-processing, not the core product surface.
- Keep `local_prompt_model.obj` and `image_relief_model.obj` as lightweight fallback outputs, not the main product story.
- Do not make the visible app feel like a debug console or evaluation dashboard.
- Keep texture/material output in scope, even if it is phased behind geometry generation.
- Ask before heavy downloads, paid API use, API key handling, GPU jobs, or Safari/GitHub account actions.
