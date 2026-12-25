# 0003: Draft-First Release Pipeline for Multi-OS Matrix Builds

- **Status:** Accepted
- **Date:** 2026-12-25

## Context

In `.github/workflows/release.yml`, the release job ran a 2-OS matrix (`macos-latest` and `windows-latest`) invoking `tauri-apps/tauri-action@v1` with `releaseDraft: false` and `generateReleaseNotes: true`.

When `macos-latest` finished first, it called `POST /releases` (`createRelease`) with `generate_release_notes: true`, which generated and appended release notes to `releaseBody`. When `windows-latest` finished later, `tauri-action@v1` saw the existing published release and called `PATCH /releases/{id}` (`updateRelease`) with `body: releaseBody` and `generate_release_notes: true`. Because GitHub's `PATCH` release endpoint ignores `generate_release_notes`, it silently overwrote the body with only the static `releaseBody` string, wiping out the auto-generated notes.

## Decision

Split the release workflow into three sequential jobs:
1. **`create-release` (`ubuntu-latest`):** Uses `softprops/action-gh-release@v2` with `draft: true` and `generate_release_notes: true` to create the draft release once and expose `outputs.release_id` (`steps.create.outputs.id`).
2. **`release` (`needs: create-release`, matrix `[macos-latest, windows-latest]`):** Passes `releaseId` to `tauri-apps/tauri-action@v1` so both OS builds only upload assets and never call `updateRelease`.
3. **`publish-release` (`needs: [create-release, release]`, `ubuntu-latest`):** Publishes the draft release with `PATCH /releases/{id}` (`draft=false`) without touching the body.

## Consequences

- **Positive:** Auto-generated release notes are preserved, re-running a failed workflow reuses the existing draft cleanly (`softprops/action-gh-release@v2`), and half-complete releases are never published if one OS build fails.
- **Trade-off:** Adds one additional third-party GitHub Action (`softprops/action-gh-release@v2`) tracked by Dependabot.
