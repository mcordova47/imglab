# Contributing

How to build, test and find your way around the code is in [CLAUDE.md](CLAUDE.md). This page is about pull requests.

## Pull requests

One branch and one pull request per feature or fix. Before opening it, run `npm run check` and `npm run test:golden`, and the self-test after renderer or UI changes (CLAUDE.md → Commands).

## Release notes

Every pull request has a **Release note** section (the template puts it there). It's one line for the "What's new" of the next release, so write it for people who use the app, not for developers:

- Start with **New**, **Improved** or **Fixed**.
- Say what changed for them, not how it was built.
- Write **none** for changes they won't notice: tests, CI, docs, refactors.

Examples:

- New: text can follow a curved path.
- Improved: the brush panel takes less room.
- Fixed: undone brush strokes no longer flash back when you paint again.

When a release is cut, `npm run release` puts its "What's new" together from these lines, grouped New, Improved, Fixed, and leaves out the "none"s (see CLAUDE.md → Releasing).
