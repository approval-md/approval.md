/**
 * How many words each option of npm, pnpm and yarn takes, for the reading of
 * which word is their subcommand (finding readers-run-code, #721; plan's S1 on
 * the cut, L67599). GENERATED: do not edit by hand.
 *
 * npm 11.19.1: from npm's own option table (`@npmcli/config`'s definitions
 * and shorthands), sorted by the rule its parser, nopt, applies
 * (`nopt/lib/nopt-lib.js`): a type of only Boolean (or null) takes no next
 * word but a literal `true`, `false` or `null`; a type holding Boolean and
 * anything else takes the next word only when it fits the other types
 * (`--color get` does not, `--browser get` does), so it is read both ways; any
 * other type takes the next word. Names are compared without their dashes,
 * as nopt does (`-json`, `--json`), and an exact option name comes before a
 * shorthand. Measured on npm 11.19.1: `npm --editor=<marker> config <option>
 * {get|list} edit` ran the marker for none of the 74 Boolean options and
 * 33 no-value shorthands, and for 108 of the 114 value options and
 * shorthands (of the other six, `--cafile` and `--userconfig` failed on the
 * file `get`, `--workspace` and `-w` on the workspace `get`, `--editor` made
 * `get` the editor, and `--color` does not take `get`: it is read both ways).
 *
 * pnpm 11.17.0: from the type table pnpm hands nopt (`dist/pnpm.mjs`,
 * `types2`), for the two readings that pick a word: the command
 * (`parseCliArgs`'s exploratory types: the global options, `add`'s and
 * `install`'s) and `config`'s verb (the global options and `config`'s own).
 * A name is a no-value option when it is a Boolean in both, or unknown there
 * and no abbreviation of an option that takes a value (nopt takes no value for
 * an unknown name). The value options are the global ones, each measured with
 * a marker (`pnpm <option> exec exec ./x` ran `./x`).
 *
 * yarn 1.22.22: measured with a marker (`yarn <option> exec ./x` ran `./x`
 * for each no-value option, `yarn <option> exec exec ./x` for each value
 * option). bun has no table: every option before its subcommand is read both
 * ways.
 *
 * Any option word not here is read both ways: it may take the next word.
 */

/** npm 11.19.1: option names without their dashes. */
export const NPM_OPTION_ARITY = {
  none: [
    "all", "allow-same-version", "allow-scripts-pending", "allow-scripts-pin", "audit", "bin-links",
    "bypass-2fa", "commit-hooks", "dangerously-allow-all-scripts", "description", "dev",
    "diff-ignore-all-space", "diff-name-only", "diff-no-prefix", "diff-text", "dry-run", "engine-strict",
    "expect-results", "force", "foreground-scripts", "format-package-lock", "fund", "git-tag-version",
    "global", "global-style", "if-present", "ignore-scripts", "include-attestations", "include-staged",
    "include-workspace-root", "init-private", "install-links", "json", "legacy-bundling", "legacy-peer-deps",
    "link", "long", "offline", "omit-lockfile-registry-resolved", "optional", "package-lock",
    "package-lock-only", "packages-all", "parseable", "prefer-dedupe", "prefer-offline", "prefer-online",
    "production", "progress", "provenance", "read-only", "rebuild-bundle", "save", "save-bundle", "save-dev",
    "save-exact", "save-optional", "save-peer", "save-prod", "shrinkwrap", "sign-git-commit", "sign-git-tag",
    "strict-allow-scripts", "strict-peer-deps", "strict-ssl", "timing", "unicode", "update-notifier",
    "usage", "version", "versions", "workspaces", "workspaces-update", "yes",
  ],
  either: [
    "browser", "color",
  ],
  value: [
    "_auth", "access", "allow-directory", "allow-file", "allow-git", "allow-remote", "allow-scripts", "also",
    "audit-level", "auth-type", "before", "ca", "cache", "cache-max", "cache-min", "cafile", "call", "cert",
    "cidr", "cpu", "depth", "diff", "diff-dst-prefix", "diff-src-prefix", "diff-unified", "editor",
    "expect-result-count", "expires", "fetch-retries", "fetch-retry-factor", "fetch-retry-maxtimeout",
    "fetch-retry-mintimeout", "fetch-timeout", "git", "globalconfig", "heading", "https-proxy", "include",
    "init-author-email", "init-author-name", "init-author-url", "init-license", "init-module", "init-type",
    "init-version", "init.author.email", "init.author.name", "init.author.url", "init.license",
    "init.module", "init.version", "install-strategy", "key", "libc", "local-address", "location",
    "lockfile-version", "loglevel", "logs-dir", "logs-max", "maxsockets", "message", "min-release-age",
    "min-release-age-exclude", "name", "node-gyp", "node-options", "noproxy", "omit", "only", "orgs",
    "orgs-permission", "os", "otp", "pack-destination", "package", "packages",
    "packages-and-scopes-permission", "password", "prefix", "preid", "provenance-file", "proxy", "registry",
    "replace-registry-host", "save-prefix", "sbom-format", "sbom-type", "scope", "scopes", "script-shell",
    "searchexclude", "searchlimit", "searchopts", "searchstaleness", "shell", "tag", "tag-version-prefix",
    "token-description", "umask", "user-agent", "userconfig", "viewer", "which", "workspace",
  ],
  /** Shorthands whose expansion takes no further word (`-s` is `--loglevel silent`). */
  shortNone: [
    "?", "B", "D", "E", "H", "O", "P", "S", "a", "d", "dd", "ddd", "desc", "f", "g", "h", "help", "iwr", "l",
    "local", "n", "no", "p", "porcelain", "q", "quiet", "readonly", "s", "silent", "v", "verbose", "ws", "y",
  ],
  /** Shorthands whose expansion ends on an option that takes the next word (`-w` is `--workspace`). */
  shortNext: [
    "C", "L", "c", "enjoy-by", "m", "reg", "w",
  ],
} as const;

/** pnpm 11.17.0: option names without their dashes. */
export const PNPM_OPTION_ARITY = {
  none: [
    "aggregate-output", "allow-same-version", "auto-install-peers", "bail", "bin-links",
    "block-exotic-subdeps", "ci", "commit-hooks", "config", "dangerously-allow-all-builds",
    "dedupe-direct-deps", "dedupe-injected-deps", "dedupe-peer-dependents", "dedupe-peers",
    "deploy-all-files", "description", "dev", "disallow-workspace-cycles", "dry-run", "embed-readme",
    "enable-global-virtual-store", "enable-modules-dir", "enable-pre-post-scripts", "engine-strict",
    "exclude-links-from-lockfile", "extend-node-path", "fail-if-no-match", "fix-lockfile", "force",
    "force-legacy-deploy", "frozen-lockfile", "frozen-store", "git-branch-lockfile", "git-checks",
    "git-tag-version", "global", "help", "hoist", "hoist-workspace-packages", "ignore-compatibility-db",
    "ignore-pnpmfile", "ignore-scripts", "ignore-workspace", "ignore-workspace-cycles",
    "ignore-workspace-root-check", "include-workspace-root", "init-package-manager",
    "inject-workspace-packages", "json", "legacy-dir-filtering", "lockfile", "lockfile-include-tarball-url",
    "lockfile-only", "long", "merge-git-branch-lockfiles", "minimum-release-age-ignore-missing-time",
    "minimum-release-age-strict", "node-experimental-package-map", "offline", "optimistic-repeat-install",
    "optional", "package-lock", "parseable", "prefer-frozen-lockfile", "prefer-offline",
    "prefer-symlinked-executables", "prefer-workspace-packages", "preserve-absolute-paths", "production",
    "progress", "provenance", "recursive", "recursive-install", "registry-supports-time-field",
    "reporter-hide-prefix", "resolution-only", "resolve-peers-from-workspace-root", "runtime", "save",
    "save-dev", "save-exact", "save-optional", "save-peer", "save-prod", "save-workspace-protocol",
    "shamefully-hoist", "shared-workspace-lockfile", "shell-emulator", "side-effects-cache",
    "side-effects-cache-readonly", "sign-git-tag", "skip-manifest-obfuscation", "sort", "stream",
    "strict-dep-builds", "strict-peer-dependencies", "strict-ssl", "strict-store-pkg-content-check",
    "symlink", "trust-lockfile", "unsafe-perm", "update-checksums", "update-notifier", "use-beta-cli",
    "use-stderr", "verify-deps-before-run", "verify-store-integrity", "version", "virtual-store-only",
    "workspace", "workspace-root", "yes",
  ],
  either: [
    "color", "link-workspace-packages",
  ],
  value: [
    "changed-files-ignore-pattern", "dir", "filter", "filter-prod", "loglevel", "pm-on-fail", "prefix",
    "reporter", "test-pattern", "workspace-packages",
  ],
  shortNone: [
    "?", "D", "E", "H", "L", "O", "P", "S", "d", "dd", "ddd", "development", "f", "g", "h", "i", "l",
    "local", "p", "porcelain", "prod", "q", "quiet", "r", "s", "silent", "usage", "v", "verbose", "w", "y",
  ],
  shortNext: [
    "C", "F",
  ],
} as const;

/** yarn 1.22.22: option words as spelled. */
export const YARN_OPTION_ARITY = {
  none: [
    "--check-files", "--disable-pnp", "--enable-pnp", "--flat", "--force", "--frozen-lockfile", "--har",
    "--ignore-engines", "--ignore-optional", "--ignore-platform", "--ignore-scripts", "--json",
    "--link-duplicates", "--no-bin-links", "--no-default-rc", "--no-lockfile", "--no-node-version-check",
    "--no-progress", "--non-interactive", "--offline", "--prefer-offline", "--pure-lockfile",
    "--skip-integrity-check", "--strict-semver", "--update-checksums", "--verbose", "-s", "--silent",
  ],
  value: [
    "--cache-folder", "--cwd", "--global-folder", "--https-proxy", "--link-folder", "--modules-folder",
    "--mutex", "--network-concurrency", "--network-timeout", "--otp", "--preferred-cache-folder", "--proxy",
    "--registry", "--use-yarnrc",
  ],
} as const;
