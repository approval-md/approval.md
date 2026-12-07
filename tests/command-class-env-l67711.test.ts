/**
 * The rows plan's L67668 M3 and the lead's RULED L67711 name, quoted in #723's
 * READY: a steering name in front of an npm read (`NODE_OPTIONS`, `MANPAGER`,
 * `PATH`), an npm configuration name in front of `npm help`, a steering name
 * set earlier on the line, and the same shapes in front of a command that is
 * not a read (a writer, a project script, the toolchain), which is #723's
 * ground. Each answers `refused unclassified` here; `npm config edit` stays
 * its own opaque. Their controls keep their class.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { classifyCommand } from "../src/core/command-class.js";

/** Every segment as `class rule`, joined; a refusal as `refused <code>`. */
function answer(command: string): string {
  const result = classifyCommand(command);
  return result.ok ? result.segments.map((segment) => `${segment.class} ${segment.rule}`).join(" | ") : `refused ${result.code}`;
}

const REFUSED: readonly (readonly [command: string, code: string, ground: string])[] = [
  // L67668 M3: in front of an npm read (#722's ground, kept here).
  ["NODE_OPTIONS=--require=./x npm ls", "unclassified", "#722"],
  ["MANPAGER=./x npm help x", "unclassified", "#722"],
  ["PATH=. npm ls", "unclassified", "#722"],
  ["PATH=. npm --version", "unclassified", "#722"],
  ["NODE_OPTIONS=--require=./x npm view x", "unclassified", "#723"],
  // L67711 (1) and (2) in front of a read.
  ["npm_config_viewer=browser npm help x", "unclassified", "#722"],
  ["npm_config_viewer=browser; npm help x", "unclassified", "#722"],
  ["RIPGREP_CONFIG_PATH=./c; rg x f", "unclassified", "#722"],
  // The same shapes in front of a command that is not a read: #723's ground.
  ["NODE_OPTIONS=--require=./x npm test", "unclassified", "#723"],
  ["MANPAGER=./x man ls", "unclassified", "#723"],
  ["PATH=. npm test", "unclassified", "#723"],
  ["PATH=. touch x", "unclassified", "#723"],
  ["PATH=. make", "unclassified", "#723"],
  ["npm_config_viewer=browser npm test", "unclassified", "#723"],
  ["npm_config_viewer=browser npm install", "unclassified", "#723"],
  ["npm_config_script_shell=./s npm run build", "unclassified", "#723"],
  ["RIPGREP_CONFIG_PATH=./c; touch x", "unclassified", "#723"],
  ["RIPGREP_CONFIG_PATH=./c; npm test", "unclassified", "#723"],
  ["npm_config_viewer=browser; npm test", "unclassified", "#723"],
  ["NODE_OPTIONS=--require=./x; npm test", "unclassified", "#723"],
  ["OPENSSL_CONF=./c; make", "unclassified", "#723"],
  ["GH_PAGER=./x; gh pr create", "unclassified", "#723"],
  ["Npm_Config_Viewer=browser; npm run build", "unclassified", "#723"],
  ["FOO=1 touch x", "unclassified", "#723"],
  // A rule that already runs the editor stays its own refusal.
  ["npm_config_editor=./e npm config edit", "opaque", "#721"],
];

for (const [command, code, ground] of REFUSED) {
  test(`L67668/L67711 (${ground}): refused: ${command}`, () => {
    assert.equal(answer(command), `refused ${code}`, command);
  });
}

const KEPT: readonly (readonly [command: string, expected: string])[] = [
  ["npm test", "files.write.workspace npm-script"],
  ["NODE_ENV=test npm test", "files.write.workspace npm-script"],
  ["LC_ALL=C npm test", "files.write.workspace npm-script"],
  ["NO_COLOR=1 touch x", "files.write.workspace workspace-write"],
  ["touch x", "files.write.workspace workspace-write"],
  ["npm help x", "read.shell npm-list"],
];

for (const [command, expected] of KEPT) {
  test(`L67668/L67711: unmoved: ${command}`, () => {
    assert.equal(answer(command), expected, command);
  });
}
