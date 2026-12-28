#!/usr/bin/env node
// src/cli.ts — negplan CLI: init | validate | gate | render
//
// The agent shells out to this CLI; the ledger is a file on disk. No daemon,
// no second process beyond the agent itself.

import { readFileSync, existsSync, writeFileSync, renameSync, unlinkSync, accessSync, constants } from "node:fs";
import { basename, dirname, join } from "node:path";
import readline from "node:readline/promises";
import { stdin } from "node:process";
import { Command } from "commander";
import {
  parseLedger,
  validateLedger,
  templatePath,
  packageRoot,
  yamlQuote,
  mergeLedgerDocument,
  LedgerError,
  type Ledger,
} from "./ledger.js";
import { gateDiff, creepReason } from "./gate.js";
import { renderSummary, applyOverrides, overrideGateVerdict } from "./render.js";

const DEFAULT_LEDGER = ".negplan.md";
const VERSION = readVersion();

function readVersion(): string {
  try {
    const p = join(packageRoot(), "package.json");
    return JSON.parse(readFileSync(p, "utf8")).version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function prompt(question: string): Promise<string> {
  const rl = readline.createInterface({ input: stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

function fail(message: string, code = 1): never {
  process.stderr.write(`negplan: ${message}\n`);
  process.exit(code);
}

interface InitOptions {
  task?: string;
  output?: string;
  force?: boolean;
  agent?: string;
}

async function runInit(opts: InitOptions): Promise<void> {
  const outPath = opts.output ?? DEFAULT_LEDGER;
  if (existsSync(outPath) && !opts.force) {
    fail(
      `${outPath} already exists — pass --force to overwrite, or --output to write elsewhere.`,
    );
  }
  let task = opts.task;
  if (!task) {
    if (stdin.isTTY) {
      task = await prompt("Task the agent should work on: ");
      if (!task) fail("a task is required (the ledger's will-not-implement list is per-task).");
    } else {
      fail(
        "no --task provided and stdin is not a terminal — pass --task \"<your task>\".",
      );
    }
  }
  const agent = opts.agent ?? "claude-code";
  const createdAt = new Date().toISOString();

  const template = readFileSync(templatePath(), "utf8");
  // the template's placeholders are bare YAML scalars; quoting is owned by
  // yamlQuote so task/agent text containing quotes or backslashes stays valid.
  // One single pass with a function replacer: a function's return value is
  // inserted literally (never read as `$&`/`$$` replacement patterns) and
  // inserted task text is never rescanned for the other placeholders.
  const placeholders: Record<string, string> = {
    "{{TASK}}": yamlQuote(task),
    "{{AGENT}}": yamlQuote(agent),
    "{{CREATED_AT}}": yamlQuote(createdAt),
  };
  const content = template.replace(/\{\{(?:TASK|AGENT|CREATED_AT)\}\}/g, (m) => placeholders[m] ?? m);

  writeFileSync(outPath, content, "utf8");
  process.stdout.write(`negplan: wrote ${outPath} (task: "${task}")\n`);
  process.stdout.write(
    `next: open it, then ask your agent to fill the will_implement + will_not_implement lists.\n`,
  );
}

interface ValidateOptions {
  file?: string;
}

function runValidate(opts: ValidateOptions): void {
  const path = opts.file ?? DEFAULT_LEDGER;
  if (!existsSync(path)) fail(`${path} not found — run "negplan init" first.`);
  const content = readFileSync(path, "utf8");
  let ledger: unknown;
  try {
    ledger = parseLedger(content);
  } catch (e) {
    if (e instanceof LedgerError) fail(`${path}: ${e.message}`);
    throw e;
  }
  const { valid, errors } = validateLedger(ledger);
  if (valid) {
    process.stdout.write(`negplan: ${path} is valid.\n`);
    process.exit(0);
  }
  process.stderr.write(`negplan: ${path} failed validation:\n`);
  for (const e of errors) process.stderr.write(`  - ${e}\n`);
  process.exit(1);
}

/** A validated ledger together with the document it was read from. */
interface LoadedLedger {
  ledger: Ledger;
  /** The on-disk text — the write-back base that keeps the human's prose. */
  text: string;
}

/** Parse + validate a ledger file, or fail with a usage-level error. */
function loadLedger(path: string, errorCode: number): LoadedLedger {
  if (!existsSync(path)) fail(`${path} not found — run "negplan init" first.`, errorCode);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    fail(`could not read ${path}: ${e instanceof Error ? e.message : String(e)}`, errorCode);
  }
  let ledger: Ledger;
  try {
    ledger = parseLedger(text);
  } catch (e) {
    if (e instanceof LedgerError) fail(`${path}: ${e.message}`, errorCode);
    throw e;
  }
  const { valid, errors } = validateLedger(ledger);
  if (!valid) fail(`${path} failed validation (the gate refuses an invalid ledger):\n  ${errors.join("\n  ")}`, errorCode);
  return { ledger, text };
}

/**
 * Persist a ledger back into the document it was read from: only the managed
 * tables and frontmatter change, so prose the human added survives. The merged
 * document is written to a sibling temp file and renamed over the ledger, so a
 * failed or interrupted write leaves the previous valid ledger intact. A ledger
 * that cannot be written is a usage/ledger error (exit 2) — never the exit-1
 * "hunks held as creep" code, which promises a verdict that was not recorded.
 */
function saveLedger(path: string, text: string, ledger: Ledger): void {
  let merged: string;
  try {
    merged = mergeLedgerDocument(text, ledger);
  } catch (e) {
    fail(`could not serialize ${path}: ${e instanceof Error ? e.message : String(e)}`, 2);
  }
  try {
    // rename(2) replaces even a read-only file, so refuse an unwritable ledger
    // explicitly instead of silently breaking a chmod 444 protection.
    accessSync(path, constants.W_OK);
  } catch {
    fail(`could not write ${path}: the ledger is not writable`, 2);
  }
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
  try {
    writeFileSync(tmp, merged, "utf8");
    renameSync(tmp, path);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      // temp file was never created or is already gone
    }
    fail(`could not write ${path}: ${e instanceof Error ? e.message : String(e)}`, 2);
  }
}

/**
 * Gate a unified diff (stdin) against the ledger's will_implement entries.
 * Exit codes: 0 = every hunk allowed (or no hunks), 1 = hunks held as creep,
 * 2 = usage or ledger error.
 */
async function runGate(file: string): Promise<void> {
  const path = file ?? DEFAULT_LEDGER;
  if (stdin.isTTY) {
    fail("no diff on stdin — pipe a unified diff, e.g. `git diff | negplan gate .negplan.md`", 2);
  }
  let diff: string;
  try {
    diff = await readStdin();
  } catch (e) {
    fail(`could not read diff from stdin: ${e instanceof Error ? e.message : String(e)}`, 2);
  }
  const { ledger, text } = loadLedger(path, 2);
  let entries: ReturnType<typeof gateDiff>;
  try {
    entries = gateDiff(ledger, diff);
  } catch (e) {
    // a malformed or unsupported diff is a usage/parse error, not a creep verdict
    fail(e instanceof Error ? e.message : String(e), 2);
  }
  if (entries.length === 0) {
    process.stdout.write("negplan: no hunks found in the diff — nothing to gate.\n");
    return;
  }
  ledger.gates = [...(ledger.gates ?? []), ...entries];
  saveLedger(path, text, ledger);

  let creep = 0;
  for (const e of entries) {
    if (e.verdict === "allowed") {
      process.stdout.write(`${e.change_id} ${e.file} ${e.hunk} -> allowed (${e.entry_id})\n`);
    } else {
      creep++;
      process.stdout.write(`${e.change_id} ${e.file} ${e.hunk} -> creep (${creepReason(e)})\n`);
    }
  }
  if (creep > 0) {
    process.stdout.write(
      `negplan: ${entries.length - creep} allowed, ${creep} held as creep — add a will_implement entry for the held hunks (or veto them) and re-gate.\n`,
    );
    process.exit(1);
  }
  process.stdout.write(`negplan: ${entries.length} hunk${entries.length === 1 ? "" : "s"} allowed.\n`);
}

interface RenderOptions {
  override?: string;
}

/**
 * Print the veto/allow summary; with --override, write the human's veto
 * overrides back into the ledger first (overridden items move into
 * will_implement).
 */
async function runRender(file: string, opts: RenderOptions): Promise<void> {
  const path = file ?? DEFAULT_LEDGER;
  let { ledger, text } = loadLedger(path, 1);
  if (opts.override !== undefined) {
    const ids = opts.override.split(",").map((s) => s.trim()).filter((s) => s !== "");
    if (ids.length === 0) {
      fail(`--override needs at least one will_not_implement id, e.g. --override n1,n2`);
    }
    let result;
    try {
      result = applyOverrides(ledger, ids);
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    }
    saveLedger(path, text, result.ledger);
    const note =
      result.already.length > 0
        ? ` (already overridden: ${result.already.join(", ")})`
        : "";
    process.stdout.write(
      `negplan: overrode ${result.applied.join(", ")}${note} — moved into will_implement.\n`,
    );
    // the printed summary must reflect what was just persisted, not the pre-override state
    ledger = result.ledger;
  }
  process.stdout.write(renderSummary(ledger) + "\n");
}

const program = new Command();

/**
 * Force a held creep hunk through: mark the gates row verdict "overridden"
 * with human_override: true and write the ledger back — the human's answer to
 * a hunk the gate held.
 */
function runOverride(changeId: string, file: string): void {
  const path = file ?? DEFAULT_LEDGER;
  const { ledger, text } = loadLedger(path, 1);
  let updated;
  try {
    updated = overrideGateVerdict(ledger, changeId);
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
  saveLedger(path, text, updated);
  process.stdout.write(
    `negplan: ${changeId} overridden (human_override: true) — held hunk forced through.\n`,
  );
  process.stdout.write(renderSummary(updated) + "\n");
}

program
  .name("negplan")
  .description("The will-not-implement ledger that gates coding-agent scope creep.")
  .version(VERSION);

program
  .command("init")
  .description("Write a fresh .negplan.md ledger (the plan opens as a will-not-implement list).")
  .option("-t, --task <text>", "the task the agent should work on")
  .option("-o, --output <path>", "ledger file to write", DEFAULT_LEDGER)
  .option("-f, --force", "overwrite an existing ledger")
  .option("--agent <name>", "agent drafting the ledger", "claude-code")
  .action(runInit);

program
  .command("validate")
  .description("Validate a .negplan.md ledger against the ledger schema.")
  .option("-f, --file <path>", "ledger file to validate", DEFAULT_LEDGER)
  .action(runValidate);

program
  .command("gate")
  .description("Gate a unified diff on stdin against the ledger's will_implement entries; hunks citing no entry are held as creep (exit 1).")
  .argument("[file]", "ledger file", DEFAULT_LEDGER)
  .action(runGate);

program
  .command("render")
  .description("Print the veto/allow summary; --override n1,n2 writes human overrides back into the ledger.")
  .argument("[file]", "ledger file", DEFAULT_LEDGER)
  .option("--override <ids>", "comma-separated will_not_implement ids the human overrode")
  .action(runRender);

program
  .command("override")
  .description("Force a held creep hunk through: mark gates row <change_id> verdict overridden with human_override: true.")
  .argument("<change_id>", "gates change id to override, e.g. g2")
  .argument("[file]", "ledger file", DEFAULT_LEDGER)
  .action(runOverride);

program.parseAsync().catch((e) => {
  fail(e instanceof Error ? e.message : String(e));
});
