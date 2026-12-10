/**
 * `anyagent recipes` CLI subcommand (Phase 3 — P3.2).
 *
 * Subcommands:
 *   anyagent recipes list [--json]
 *   anyagent recipes show <name>
 *   anyagent recipes apply <name1,name2> [--out ./anyagent.yaml]
 *   anyagent recipes verify
 */

import { resolve } from 'path';
import {
  listRecipes,
  loadVerifiedRecipe,
  verifyAllRecipes,
  applyRecipesToYaml,
} from '../../../worker/src/recipes.js';

function getFlag(argv: string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : undefined;
}

function printHelp(): void {
  process.stdout.write(`anyagent recipes — SHA-256 verified worker agent recipes

USAGE
  anyagent recipes list [--json]
  anyagent recipes show <name>
  anyagent recipes apply <r1,r2> [--out ./anyagent.yaml]
  anyagent recipes verify

EXAMPLES
  anyagent recipes list
  anyagent recipes apply ollama,codex --out ./anyagent.yaml
  anyagent worker join anyagent://join/<token> --recipe ollama,codex
`);
}

export async function runRecipes(argv: string[]): Promise<number> {
  const sub = argv[0] ?? 'list';
  const dir = getFlag(argv, '--dir');

  if (sub === '--help' || sub === '-h' || sub === 'help') {
    printHelp();
    return 0;
  }

  if (sub === 'list') {
    const items = listRecipes(dir);
    if (argv.includes('--json')) {
      process.stdout.write(JSON.stringify(items, null, 2) + '\n');
      return 0;
    }
    for (const r of items) {
      const caps = r.capabilities.length ? ` [${r.capabilities.join(', ')}]` : '';
      console.log(`  ${r.name.padEnd(14)} (${r.driver.padEnd(9)})  ${r.description}${caps}`);
    }
    return 0;
  }

  if (sub === 'show') {
    const name = argv[1];
    if (!name) {
      console.error('Usage: anyagent recipes show <name>');
      return 1;
    }
    const loaded = loadVerifiedRecipe(name, dir);
    process.stdout.write(loaded.rawYaml);
    return 0;
  }

  if (sub === 'apply') {
    const rawNames = argv[1];
    if (!rawNames) {
      console.error('Usage: anyagent recipes apply <name1,name2> [--out ./anyagent.yaml]');
      return 1;
    }
    const outPath = resolve(getFlag(argv, '--out') ?? 'anyagent.yaml');
    const names = rawNames.split(',').map(s => s.trim()).filter(Boolean);
    const res = applyRecipesToYaml(names, outPath, { recipesDir: dir });
    console.log(`Applied verified recipe(s) [${res.appliedRecipes.join(', ')}] → ${res.path} (${res.totalAgents} agent(s))`);
    return 0;
  }

  if (sub === 'verify') {
    const res = verifyAllRecipes(dir);
    if (!res.ok) {
      for (const e of res.errors) console.error(`FAIL: ${e}`);
      return 1;
    }
    console.log(`Verified ${res.checked.length} recipes cleanly: ${res.checked.join(', ')}`);
    return 0;
  }

  console.error(`Unknown recipes subcommand '${sub}'. Run 'anyagent recipes --help'.`);
  return 1;
}
