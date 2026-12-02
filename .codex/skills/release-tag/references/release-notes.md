# GitHub release notes for Musical

Write Markdown for listeners and installers. Start with one short sentence describing the main user benefit. Use only sections that apply. Keep change bullets concrete, and state breaking changes or required upgrade steps when present. The comparison link should start at the latest **published** GitHub Release reachable from the branch, which may differ from the immediately preceding Git tag. Verify every claim against the release commit and every download link against published assets.

## Template

```markdown
One sentence describing the main user benefit.

## Fixes
- Describe a user-visible problem that was fixed.

## Improvements
- Describe another user-visible change, if any.

## Upgrade notes
- State any required action or compatibility change, if any.

[Full changelog](https://github.com/yaztak1227/musical/compare/PREVIOUS_RELEASE...vX.Y.Z)
```

Remove empty sections. After the build, the published GitHub Release body may add a `## Downloads` section with links to assets actually attached to that Release. Do not call CI artifacts GitHub Release downloads unless they are attached to the Release. Do not list an unverified platform or installer.

## Example: playback fix release

The following illustrates a completed GitHub Release body; verify the details and links for the actual release before using it. The versioned Markdown file committed before tagging would omit the Downloads section.

```markdown
Library edits no longer interrupt playback.

## Fixes
- Changing artwork, tags, or playlists preserves the current track, playback position, and queue.

## Improvements
- The MCP server runs inside Musical, so the separate Node sidecar is no longer needed.

## Downloads
- [Windows setup (.exe)](https://github.com/yaztak1227/musical/releases/download/v0.6.11/Musical_0.6.11_x64-setup.exe)
- [Windows MSI](https://github.com/yaztak1227/musical/releases/download/v0.6.11/Musical_0.6.11_x64_en-US.msi)

[Full changelog](https://github.com/yaztak1227/musical/compare/v0.6.8...v0.6.11)
```
