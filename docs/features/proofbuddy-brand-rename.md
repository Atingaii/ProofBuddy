# ProofBuddy brand rename

## Goals

- Use ProofBuddy throughout the web app, PWA, CLI output, Android display name,
  release branding, notifications, Skill and current documentation.
- Rename the GitHub repository to `Atingaii/ProofBuddy` and update current
  repository links. Publish the immutable `proofbuddy-skill-v1.2.0` tag.
- Use the owner's Q.E.D. artwork for the official web, PWA and Android icons
  and the English and Chinese README headers.

## Non-goals

- No production deployment, DNS migration or Android APK publication in this
  change. `proofbridge.sparkon.cn` remains the configured production address.
- No changes to service unit names, the `codex-bridge` executable, Go module,
  Android application ID, MCP keys, tool names, credentials, storage names or
  identity. They are compatibility contracts for installed clients and servers.

## Data and protocol impact

Browser keys, sessions, orchestration run IDs, Bridge enrollments and the
legacy Skill installation directory retain their identity. The new Skill lists
the old product names as aliases and resolves the
same MCP tools. The MCP server advertises `ProofBuddy` as its optional display
title. Existing pinned releases retain their published contents.

## Implementation steps

1. Bring the deployed orchestration revision into `main` by fast-forward.
2. Update active product copy and links. Keep historical release notes and
   validation records accurate. Update the embedded Skill and checksums.
3. Rebuild the dynamic embedded frontend and verify the public metadata,
   setup templates and Go runtime. Publish the new Skill tag with the rebrand.
4. Export the approved artwork with a light background for contrast. Use it
   in the public web icons, product headers, and the Android legacy and adaptive
   launchers. Retain `/icon.svg` as an alias for cached web clients.
5. Lead both READMEs with the logo, product description and entry points,
   followed by the workflows, machine setup and links to operator guides.

## Exit gates

- The rebuilt HTML, PWA manifest, CLI help, Android label and notification
  templates show ProofBuddy. Current repository links use the new slug.
- Existing endpoint identity, MCP configuration keys, Skill upgrade path and
  published release names keep working.
- Frontend tests and dynamic build, Go tests and build, and documentation lint
  pass. The new GitHub tag supplies the matching installer and Skill assets.
- The browser and installed PWA load the new artwork. The 512 px maskable icon
  keeps the artwork inside the safe circle. Android's manifest reaches the new
  launcher assets on API 24–25 and the adaptive assets on API 26 and later.
- Both README headers reference the same artwork and walk readers through the
  actual Hub and Bridge setup.

## Reviewer Q&A

**Why keep some old spellings?** They identify existing installations, APIs,
deployment locations or historical artifacts. Keeping them preserves access to
existing work during the brand change.

**Why do the icon exports have different padding?** Browser tabs have limited
space. PWA and adaptive Android launchers reserve extra space for system masks.
