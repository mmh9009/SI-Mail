# SI-Mail

- Bump the application version for every change set, including fixes and documentation updates. Use a patch bump by default: `npm version patch --no-git-tag-version --ignore-scripts`.
- Include both `package.json` and `package-lock.json` in the same change. The build takes the engine and Chromium manifest versions from `package.json`.
