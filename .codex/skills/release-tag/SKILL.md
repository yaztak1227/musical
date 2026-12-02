---
name: release-tag
description: Prepare and publish a Musical release when updating its version or creating and pushing a vX.Y.Z Git tag. Use for release commits and tag pushes, including the GitHub release notes and build follow-up.
---

# Musical release tag

1. Fetch Git tags. Inspect the release tags and published GitHub Releases reachable from the current branch. Choose the version from the latest applicable release tag, and use `v{major}.{minor}.{bugfix}`.
2. Compare the new tag's intended commit with the latest published release. Review the actual changes and write user-facing English release notes in `docs/releases/vX.Y.Z.md` before the release commit. Read [release-notes.md](references/release-notes.md) for the format and examples. Include only verified changes. Omit direct download links until the assets exist.
3. Complete the normal validation and the locale checks in `.codex/push.md`. Commit the release notes with the version changes, push the branch, then create and push the matching tag. Do not stage `tasklist/`.
4. Watch the tag build until it completes. Once the GitHub Release exists and its assets are available, publish the committed notes as its body (for example, `gh release edit vX.Y.Z --notes-file docs/releases/vX.Y.Z.md`). Add a Downloads section to the published body only if direct links are useful and the referenced assets are present. Inspect the published body and links. If the build or publication fails, report the failure and leave the notes file ready for the retry.
