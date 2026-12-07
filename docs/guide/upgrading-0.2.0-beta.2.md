# Upgrading from 0.2.0-beta.1 to 0.2.0-beta.2

`0.2.0-beta.2` is a prerelease on the npm `beta` dist-tag. Use `npm create luxel@beta` for a new app.
The `latest` tag stays at `0.1.0-beta.1`.

## Upgrade steps

1. Update every `@luxel-framework/*` package your app uses to `0.2.0-beta.2` and refresh your app's lockfile.
2. Run `luxel build`, your app tests, and `luxel-host luxel.config.json --check` before starting the upgraded host.

If you are upgrading from `0.2.0-alpha.1`, follow the [beta.1 upgrade guide](upgrading-0.2.0-beta.1.md)
first for the breaking changes and PostgreSQL rollout steps. See the [beta.2 release notes](../release/notes-0.2.0-beta.2.md)
for changes and known limitations.
