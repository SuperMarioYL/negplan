// test/ledger.test.ts — round-trip, validation, and init tests for the ledger.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import {
  parseLedger,
  serializeLedger,
  mergeLedgerDocument,
  validateLedger,
  packageRoot,
  templatePath,
  yamlQuote,
  LedgerError,
} from "../src/ledger.js";

const EXAMPLE = join(packageRoot(), "examples", "example-ledger.md");
const exampleText = readFileSync(EXAMPLE, "utf8");
const CLI = join(packageRoot(), "dist", "src", "cli.js");

test("parseLedger parses the hand-written example", () => {
  const ledger = parseLedger(exampleText);
  assert.equal(ledger.task, "Build the login page");
  assert.equal(ledger.agent, "claude-code");
  assert.equal(ledger.created_at, "2026-08-28T10:00:00Z");
  assert.equal(ledger.status, "negotiating");
  assert.equal(ledger.will_implement.length, 2);
  assert.equal(ledger.will_not_implement.length, 3);
  assert.equal(ledger.gates.length, 0);
  assert.deepEqual(ledger.will_implement[0], {
    id: "w1",
    summary: "Add POST /login route",
    rationale: "Core requirement of this task",
  });
  assert.equal(ledger.will_not_implement[0].overridden, false);
  assert.equal(ledger.will_not_implement[0].id, "n1");
});

test("validateLedger passes on the hand-written example", () => {
  const { valid, errors } = validateLedger(parseLedger(exampleText));
  assert.ok(valid, errors.join("; "));
});

test("serializeLedger round-trips: parse(serialize(parsed)) deep-equals parsed", () => {
  const parsed = parseLedger(exampleText);
  const reparsed = parseLedger(serializeLedger(parsed));
  assert.deepEqual(reparsed, parsed);
});

test("a fresh init ledger (empty tables) validates green", () => {
  const template = readFileSync(templatePath(), "utf8")
    .replaceAll("{{TASK}}", yamlQuote("Ship the dashboard"))
    .replaceAll("{{AGENT}}", yamlQuote("claude-code"))
    .replaceAll("{{CREATED_AT}}", yamlQuote("2026-08-28T10:00:00Z"));
  const ledger = parseLedger(template);
  assert.equal(ledger.will_implement.length, 0);
  assert.equal(ledger.will_not_implement.length, 0);
  assert.equal(ledger.gates.length, 0);
  const { valid, errors } = validateLedger(ledger);
  assert.ok(valid, errors.join("; "));
});

test("CLI init: a task containing double quotes produces a ledger that validates", () => {
  // regression: the template used to pre-quote the placeholders, so a raw
  // substitution broke the frontmatter and validate failed on the fresh file
  const dir = mkdtempSync(join(tmpdir(), "negplan-init-"));
  const out = join(dir, ".negplan.md");
  const task = 'build the "login" page';
  const r = spawnSync(process.execPath, [CLI, "init", "--task", task, "--output", out], {
    encoding: "utf8",
  });
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  const ledger = parseLedger(readFileSync(out, "utf8"));
  assert.equal(ledger.task, task);
  const { valid, errors } = validateLedger(ledger);
  assert.ok(valid, errors.join("; "));
});

test("CLI init: a task containing a backslash round-trips", () => {
  const dir = mkdtempSync(join(tmpdir(), "negplan-init-"));
  const out = join(dir, ".negplan.md");
  const task = "cache path C:\\tmp\\cache";
  const r = spawnSync(process.execPath, [CLI, "init", "--task", task, "--output", out], {
    encoding: "utf8",
  });
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  const ledger = parseLedger(readFileSync(out, "utf8"));
  assert.equal(ledger.task, task);
  // and the serialized form stays valid too
  const { valid } = validateLedger(parseLedger(serializeLedger(ledger)));
  assert.ok(valid);
});

test("validateLedger rejects an id that violates the w<n> / n<n> / g<n> pattern", () => {
  const ledger = {
    task: "t",
    status: "drafting",
    will_implement: [{ id: "x1", summary: "a", rationale: "b" }],
    will_not_implement: [],
    gates: [],
  };
  const { valid, errors } = validateLedger(ledger);
  assert.ok(!valid);
  assert.ok(errors.some((e) => e.includes("x1") && e.includes("/")));
});

test("validateLedger rejects an unknown status enum", () => {
  const ledger = {
    task: "t",
    status: "vibing",
    will_implement: [],
    will_not_implement: [],
    gates: [],
  };
  const { valid } = validateLedger(ledger);
  assert.ok(!valid);
});

test("validateLedger rejects a missing required field", () => {
  const ledger = {
    status: "drafting",
    will_implement: [],
    will_not_implement: [],
    gates: [],
  };
  const { valid, errors } = validateLedger(ledger);
  assert.ok(!valid);
  assert.ok(errors.some((e) => e.includes("task")));
});

test("validateLedger rejects additional frontmatter properties", () => {
  const ledger = {
    task: "t",
    status: "drafting",
    surprise: "no",
    will_implement: [],
    will_not_implement: [],
    gates: [],
  };
  const { valid, errors } = validateLedger(ledger);
  assert.ok(!valid);
  assert.ok(errors.some((e) => e.includes("surprise")));
});

test("validateLedger accepts a gate entry with null entry_id and null override", () => {
  const ledger = {
    task: "t",
    status: "gating",
    will_implement: [{ id: "w1", summary: "a", rationale: "b" }],
    will_not_implement: [],
    gates: [
      {
        change_id: "g1",
        file: "src/a.ts",
        hunk: "@@ -1,1 +1,2 @@",
        entry_id: null,
        verdict: "creep",
        human_override: null,
      },
    ],
  };
  const { valid, errors } = validateLedger(ledger);
  assert.ok(valid, errors.join("; "));
});

test("parseLedger throws on a document without frontmatter", () => {
  assert.throws(() => parseLedger("just some prose\nno ledger here"), LedgerError);
});

test("parseLedger honors escaped pipes in table cells", () => {
  const text = [
    "---",
    'task: "t"',
    "status: drafting",
    "---",
    "",
    "## will_implement",
    "",
    "| id | summary | rationale |",
    "| --- | --- | --- |",
    "| w1 | Use A \\| B | Core \\| reason |",
    "",
  ].join("\n");
  const ledger = parseLedger(text);
  assert.deepEqual(ledger.will_implement[0], {
    id: "w1",
    summary: "Use A | B",
    rationale: "Core | reason",
  });
});

test("serializeLedger escapes pipes and round-trips pipe-bearing cells losslessly", () => {
  const text = parseLedger(
    [
      "---",
      'task: "t"',
      "status: gating",
      "---",
      "",
      "## will_implement",
      "",
      "| id | summary | rationale |",
      "| --- | --- | --- |",
      "| w1 | Add A\\|B switch | Keep both \\| C branches |",
      "",
    ].join("\n"),
  );
  assert.equal(text.will_implement[0].summary, "Add A|B switch");
  assert.equal(text.will_implement[0].rationale, "Keep both | C branches");
  const out = serializeLedger(text);
  // the pipe inside each cell is escaped on write
  assert.ok(out.includes("Add A\\|B switch"));
  assert.ok(out.includes("Keep both \\| C branches"));
  // and the round trip is lossless
  assert.deepEqual(parseLedger(out), text);
});

test("unescaped pipes still split columns — escape them (\\|) to keep a literal pipe", () => {
  // a row with more columns than the section header keeps only the first N
  // cells; escape the pipe if it is meant to be cell content
  const ledger = parseLedger(
    [
      "---",
      'task: "t"',
      "status: drafting",
      "---",
      "",
      "## will_implement",
      "",
      "| id | summary | rationale |",
      "| --- | --- | --- |",
      "| w1 | Use A | B |",
      "",
    ].join("\n"),
  );
  assert.deepEqual(ledger.will_implement[0], { id: "w1", summary: "Use A", rationale: "B" });
});

test("CLI init: a task containing a newline round-trips", () => {
  // regression: yamlQuote escaped quotes and backslashes but not line breaks,
  // so init exited 0 having written frontmatter the parser rejects
  const dir = mkdtempSync(join(tmpdir(), "negplan-init-"));
  const out = join(dir, ".negplan.md");
  const task = "line one\nline two\tafter a tab";
  const r = spawnSync(process.execPath, [CLI, "init", "--task", task, "--output", out], {
    encoding: "utf8",
  });
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  const ledger = parseLedger(readFileSync(out, "utf8"));
  assert.equal(ledger.task, task);
  const { valid, errors } = validateLedger(ledger);
  assert.ok(valid, errors.join("; "));
});

test("CLI init: tasks with replacement patterns or template placeholders round-trip verbatim", () => {
  // regression: sequential replaceAll calls interpreted `$&`, `$$`, `$'` and
  // backtick-`$`, and later placeholder passes rescanned the inserted task text,
  // silently altering the task or writing frontmatter that fails validation
  const tasks = [
    "Fix $& in sed replacement",
    "Fix $$ in sed replacement",
    "costs $' before the quote",
    "price is `$` in a task",
    "Use {{AGENT}} literally",
    "Use {{CREATED_AT}} and {{TASK}} literally",
    "Plain task",
    "port $5",
  ];
  for (const task of tasks) {
    const dir = mkdtempSync(join(tmpdir(), "negplan-init-"));
    const out = join(dir, ".negplan.md");
    const r = spawnSync(process.execPath, [CLI, "init", "--task", task, "--output", out], {
      encoding: "utf8",
    });
    assert.equal(r.status, 0, `task ${JSON.stringify(task)}: ${r.stderr}`);
    const ledger = parseLedger(readFileSync(out, "utf8"));
    assert.equal(ledger.task, task);
    const { valid, errors } = validateLedger(ledger);
    assert.ok(valid, `${JSON.stringify(task)}: ${errors.join("; ")}`);
  }
});

test("mergeLedgerDocument keeps prose and replaces only the managed tables", () => {
  const original = [
    "---",
    'task: "Build the login page"',
    "agent: claude-code",
    'created_at: "2026-08-28T10:00:00Z"',
    "status: negotiating",
    "---",
    "",
    "## Context",
    "",
    "Sessions only; SSO was ruled out with the human.",
    "",
    "## will_implement",
    "",
    "| id | summary | rationale |",
    "| --- | --- | --- |",
    "| w1 | Add POST /login route | Core requirement of this task |",
    "",
    "## will_not_implement",
    "",
    "| id | summary | rationale | overridden |",
    "| --- | --- | --- | --- |",
    "| n1 | OAuth/SSO providers | Out of scope for v0.1 | false |",
    "",
    "## gates",
    "",
    "| change_id | file | hunk | entry_id | verdict | human_override |",
    "| --- | --- | --- | --- | --- | --- |",
    "",
    "## Open questions",
    "",
    "- Should the session cookie be HttpOnly?",
    "",
  ].join("\n");
  const ledger = parseLedger(original);
  ledger.gates = [
    { change_id: "g1", file: "src/a.ts", hunk: "@@ -1,1 +1,2 @@ satisfies w1", entry_id: "w1", verdict: "allowed", human_override: null },
  ];

  const merged = mergeLedgerDocument(original, ledger);
  const reparsed = parseLedger(merged);

  // the verdict landed in the gates table ...
  assert.deepEqual(reparsed.gates, ledger.gates);
  // ... and every line the human wrote is still there, in order
  assert.ok(merged.includes("## Context\n\nSessions only; SSO was ruled out with the human.\n"));
  assert.ok(merged.includes("## Open questions\n\n- Should the session cookie be HttpOnly?\n"));
  assert.ok(validateLedger(reparsed).valid);
  // the untouched entries round-trip
  assert.deepEqual(reparsed.will_implement, ledger.will_implement);
  assert.deepEqual(reparsed.will_not_implement, ledger.will_not_implement);
});

test("mergeLedgerDocument appends a managed section the document is missing", () => {
  const original = [
    "---",
    'task: "t"',
    "agent: claude-code",
    'created_at: "2026-08-28T10:00:00Z"',
    "status: drafting",
    "---",
    "",
    "## will_implement",
    "",
    "| id | summary | rationale |",
    "| --- | --- | --- |",
    "| w1 | a | b |",
    "",
  ].join("\n");
  const merged = mergeLedgerDocument(original, parseLedger(original));
  const reparsed = parseLedger(merged);
  assert.equal(reparsed.will_implement.length, 1);
  assert.deepEqual(reparsed.will_not_implement, []);
  assert.deepEqual(reparsed.gates, []);
  assert.ok(validateLedger(reparsed).valid);
});

const tables = (gatesRows: string[] = []) => [
  "## will_implement",
  "",
  "| id | summary | rationale |",
  "| --- | --- | --- |",
  "| w1 | Add route | Core requirement |",
  "",
  "## will_not_implement",
  "",
  "| id | summary | rationale | overridden |",
  "| --- | --- | --- | --- |",
  "| n1 | SSO | Out of scope | false |",
  "",
  "## gates",
  "",
  "| change_id | file | hunk | entry_id | verdict | human_override |",
  "| --- | --- | --- | --- | --- | --- |",
  ...gatesRows,
  "",
];

test("parseLedger accepts frontmatter with only task and status", () => {
  const text = ['---', 'task: "Minimal task"', "status: drafting", "---", "", ...tables()].join("\n");
  const ledger = parseLedger(text);
  assert.equal(ledger.task, "Minimal task");
  assert.equal("agent" in ledger, false);
  assert.equal("created_at" in ledger, false);
  const { valid, errors } = validateLedger(ledger);
  assert.ok(valid, errors.join("; "));
});

test("parseLedger treats omitted or null optional frontmatter fields as absent", () => {
  const frontmatters = [
    ['task: "t"', "status: drafting", "agent: claude-code"],
    ['task: "t"', "status: drafting", 'created_at: "2026-08-28T10:00:00Z"'],
    ['task: "t"', "status: drafting", "agent: null", "created_at: null"],
  ];
  for (const fm of frontmatters) {
    const text = ["---", ...fm, "---", "", ...tables()].join("\n");
    const ledger = parseLedger(text);
    const { valid, errors } = validateLedger(ledger);
    assert.ok(valid, `${fm.join("; ")} -> ${errors.join("; ")}`);
    if (!fm.some((l) => l.startsWith("agent: claude-code"))) {
      assert.equal("agent" in ledger, false, fm.join("; "));
    }
    if (!fm.some((l) => l.startsWith("created_at: \""))) {
      assert.equal("created_at" in ledger, false, fm.join("; "));
    }
  }
});

test("CLI validate/render accept a minimal ledger with only task and status", () => {
  const dir = mkdtempSync(join(tmpdir(), "negplan-minimal-"));
  const path = join(dir, ".negplan.md");
  writeFileSync(path, ["---", 'task: "Minimal task"', "status: drafting", "---", "", ...tables()].join("\n"));
  const validate = spawnSync(process.execPath, [CLI, "validate", "--file", path], { encoding: "utf8" });
  assert.equal(validate.status, 0, validate.stderr);
  assert.match(validate.stdout, /is valid/);
  const render = spawnSync(process.execPath, [CLI, "render", path], { encoding: "utf8" });
  assert.equal(render.status, 0, render.stderr);
  assert.match(render.stdout, /Minimal task/);
});

test("a prose heading containing 'will implement' is not the managed section", () => {
  for (const proseHeading of ["What we will implement", "Implementation notes"]) {
    const original = [
      "---",
      'task: "Add CSV export"',
      'agent: "claude-code"',
      'created_at: "2026-01-01T00:00:00.000Z"',
      "status: negotiating",
      "---",
      "",
      `## ${proseHeading}`,
      "",
      "These notes explain the implementation approach for humans reading this ledger.",
      "",
      "## will_implement",
      "",
      "| id | summary | rationale |",
      "| --- | --- | --- |",
      "| w1 | Export CSV | Requested feature |",
      "",
      "## will_not_implement",
      "",
      "| id | summary | rationale | overridden |",
      "| --- | --- | --- | --- |",
      "| n1 | Add PDF export | Out of scope for v1 | false |",
      "",
      "## gates",
      "",
      "| change_id | file | hunk | entry_id | verdict | human_override |",
      "| --- | --- | --- | --- | --- | --- |",
      "",
    ].join("\n");
    const ledger = parseLedger(original);
    assert.deepEqual(ledger.will_implement.map((e) => e.id), ["w1"]);
    ledger.will_implement = [
      ...ledger.will_implement,
      { id: "w2", summary: "Add PDF export", rationale: "human override of n1: Out of scope for v1" },
    ];
    ledger.will_not_implement = ledger.will_not_implement.map((e) =>
      e.id === "n1" ? { ...e, overridden: true } : e,
    );

    const merged = mergeLedgerDocument(original, ledger);
    assert.ok(
      merged.includes(`## ${proseHeading}\n\nThese notes explain the implementation approach for humans reading this ledger.\n`),
    );
    assert.equal(
      merged.split("\n").filter((l) => l.trim() === "| id | summary | rationale |").length,
      1,
    );
    const reparsed = parseLedger(merged);
    assert.deepEqual(reparsed.will_implement.map((e) => e.id), ["w1", "w2"]);
    assert.equal(reparsed.will_not_implement[0].overridden, true);
    assert.ok(validateLedger(reparsed).valid);
  }
});

test("duplicate managed headings or table blocks keep all gates rows through merge and re-parse", () => {
  const header = "| change_id | file | hunk | entry_id | verdict | human_override |";
  const sep = "| --- | --- | --- | --- | --- | --- |";
  const g1 = "| g1 | src/export.ts | @@ -1,1 +1,2 @@ satisfies w1 | w1 | allowed | null |";
  const g2 = "| g2 | src/style.css | @@ -1,1 +1,2 @@ | null | creep | null |";
  const fixtures = [
    [
      "---",
      'task: "Add CSV export"',
      "agent: claude-code",
      'created_at: "2026-08-28T10:00:00Z"',
      "status: gating",
      "---",
      "",
      "## will_implement",
      "",
      "| id | summary | rationale |",
      "| --- | --- | --- |",
      "| w1 | Add CSV export route | Core requirement of this task |",
      "",
      "## will_not_implement",
      "",
      "| id | summary | rationale | overridden |",
      "| --- | --- | --- | --- |",
      "| n1 | XLSX export | Out of scope for v0.4 | false |",
      "",
      "## gates",
      "",
      header,
      sep,
      g1,
      "",
      "## gates",
      "",
      header,
      sep,
      g2,
      "",
    ].join("\n"),
    [
      "---",
      'task: "Add CSV export"',
      "agent: claude-code",
      'created_at: "2026-08-28T10:00:00Z"',
      "status: gating",
      "---",
      "",
      "## will_implement",
      "",
      "| id | summary | rationale |",
      "| --- | --- | --- |",
      "| w1 | Add CSV export route | Core requirement of this task |",
      "",
      "## will_not_implement",
      "",
      "| id | summary | rationale | overridden |",
      "| --- | --- | --- | --- |",
      "| n1 | XLSX export | Out of scope for v0.4 | false |",
      "",
      "## gates",
      "",
      header,
      sep,
      g1,
      "",
      "Additional hand-written note between the two blocks.",
      "",
      header,
      sep,
      g2,
      "",
    ].join("\n"),
  ];

  for (const original of fixtures) {
    const ledger = parseLedger(original);
    assert.deepEqual(ledger.gates.map((g) => g.change_id), ["g1", "g2"]);

    // simulate an override of g2
    const overridden = {
      ...ledger,
      gates: ledger.gates.map((g) =>
        g.change_id === "g2" ? { ...g, verdict: "overridden" as const, human_override: true } : g,
      ),
    };
    const merged = mergeLedgerDocument(original, overridden);
    const reparsed = parseLedger(merged);
    assert.deepEqual(reparsed.gates.map((g) => g.change_id), ["g1", "g2"]);
    assert.equal(reparsed.gates[0].verdict, "allowed");
    assert.equal(reparsed.gates[1].verdict, "overridden");
    assert.equal(reparsed.gates[1].human_override, true);
    assert.ok(validateLedger(reparsed).valid);
    if (original.includes("Additional hand-written note")) {
      assert.ok(merged.includes("Additional hand-written note between the two blocks."));
    }

    // simulate a gate appending g3
    const appended = {
      ...ledger,
      gates: [
        ...ledger.gates,
        {
          change_id: "g3",
          file: "src/other.ts",
          hunk: "@@ -1,1 +1,2 @@",
          entry_id: null,
          verdict: "creep" as const,
          human_override: null,
        },
      ],
    };
    const reparsedGate = parseLedger(mergeLedgerDocument(original, appended));
    assert.deepEqual(reparsedGate.gates.map((g) => g.change_id), ["g1", "g2", "g3"]);
    assert.ok(validateLedger(reparsedGate).valid);
  }
});

test("parseLedger ignores one leading UTF-8 BOM and keeps interior U+FEFF as content", () => {
  const plain = parseLedger(exampleText);
  const withBom = parseLedger("\uFEFF" + exampleText);
  assert.deepEqual(withBom, plain);
  const { valid, errors } = validateLedger(withBom);
  assert.ok(valid, errors.join("; "));

  const interior = parseLedger(['---', 'task: "a\uFEFFb"', "status: drafting", "---", ""].join("\n"));
  assert.equal(interior.task, "a\uFEFFb");
});

test("mergeLedgerDocument accepts a BOM-prefixed ledger", () => {
  const original = "\uFEFF" + exampleText;
  const ledger = parseLedger(original);
  ledger.gates = [
    { change_id: "g1", file: "src/a.ts", hunk: "@@ -1,1 +1,2 @@ satisfies w1", entry_id: "w1", verdict: "allowed", human_override: null },
  ];
  const reparsed = parseLedger(mergeLedgerDocument(original, ledger));
  assert.deepEqual(reparsed.gates, ledger.gates);
  assert.ok(validateLedger(reparsed).valid);
});

test("table cells with pipes, backslashes and newlines round-trip without splitting rows", () => {
  const file = "src/line\nbreak.txt";
  const ledger = parseLedger(exampleText);
  ledger.gates = [
    {
      change_id: "g1",
      file,
      hunk: "@@ -0,0 +1 @@ satisfies w1",
      entry_id: "w1",
      verdict: "allowed",
      human_override: null,
    },
  ];
  const merged = mergeLedgerDocument(exampleText, ledger);
  assert.equal(merged.split("\n").filter((l) => l.startsWith("| g1 ")).length, 1);
  const reparsed = parseLedger(merged);
  assert.equal(reparsed.gates.length, 1);
  assert.equal(reparsed.gates[0].file, file);
  assert.deepEqual(reparsed.gates, ledger.gates);
  assert.ok(validateLedger(reparsed).valid);
  assert.deepEqual(parseLedger(serializeLedger(ledger)), ledger);

  const tricky = parseLedger(exampleText);
  tricky.will_implement = [
    { id: "w1", summary: "path C:\\tmp | note", rationale: "line1\r\nline2 tab\t \\| end" },
  ];
  const trickyOut = serializeLedger(tricky);
  assert.deepEqual(parseLedger(trickyOut), tricky);
});
