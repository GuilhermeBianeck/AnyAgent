/**
 * SEA-aware `anyagent service` command (Phase 3 — P3.1).
 *
 * Installs, inspects, or uninstalls background services for Hub or Worker on:
 *   - macOS: ~/Library/LaunchAgents/com.anyagent.<role>.plist (launchctl bootstrap)
 *   - Linux: ~/.config/systemd/user/anyagent-<role>.service (systemctl --user)
 *
 * Automatically detects whether invoked from a Node 22 SEA binary (`anyagent`)
 * or a source checkout (`node <dir>/<role>/dist/index.js`) and emits clean,
 * non-root, headless-ready service definitions.
 */

import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { dirname, join, resolve } from 'path';
import { spawnSync } from 'child_process';

export type ServiceRole = 'hub' | 'worker';
export type ServicePlatform = 'darwin' | 'linux';

export interface ServiceSpec {
  role: ServiceRole;
  platform: ServicePlatform;
  workDir: string;
  programArgs: string[];
  env: Record<string, string>;
  logDir: string;
  unitPath: string;
  label: string;
}

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function systemdQuote(arg: string): string {
  if (/^[A-Za-z0-9_./:@=-]+$/.test(arg)) return arg;
  return `"${arg.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function detectIsSea(): boolean {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const sea = process.getBuiltinModule?.('node:sea') as { isSea?: () => boolean } | undefined;
    if (sea?.isSea) return sea.isSea();
  } catch { /* ignore */ }
  const base = process.execPath.split(/[/\\]/).pop()?.toLowerCase() ?? '';
  return base !== 'node' && base !== 'node.exe' && base !== 'tsx';
}

export function buildServiceSpec(opts: {
  role: ServiceRole;
  platform?: ServicePlatform;
  workDir?: string;
  configPath?: string;
  execPath?: string;
  isSea?: boolean;
  homeDir?: string;
}): ServiceSpec {
  const platform: ServicePlatform = opts.platform ?? (process.platform === 'darwin' ? 'darwin' : 'linux');
  const home = opts.homeDir ?? homedir();
  const workDir = resolve(opts.workDir ?? process.cwd());
  const isSea = opts.isSea ?? detectIsSea();
  const execPath = opts.execPath ?? process.execPath;
  const logDir = join(workDir, 'logs');
  const label = `com.anyagent.${opts.role}`;

  let programArgs: string[];
  if (isSea) {
    programArgs = [execPath, opts.role];
    if (opts.role === 'worker' && opts.configPath) {
      programArgs.push('--config', resolve(opts.configPath));
    }
  } else {
    const entryCandidates = [
      join(workDir, opts.role, 'dist', 'index.js'),
      join(workDir, 'dist', 'index.js'),
    ];
    const entry = entryCandidates.find(p => existsSync(p)) ?? entryCandidates[0];
    programArgs = [execPath];
    if (opts.role === 'hub') programArgs.push('--no-warnings=ExperimentalWarning');
    programArgs.push(entry);
    if (opts.role === 'worker' && opts.configPath) {
      programArgs.push('--config', resolve(opts.configPath));
    }
  }

  const env: Record<string, string> = {
    HOME: home,
    PATH: `${home}/.local/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
  };
  if (opts.role === 'hub') {
    env.ANYAGENT_HEADLESS = '1';
    env.ANYAGENT_HUB_DIR = workDir;
  } else if (opts.configPath) {
    env.ANYAGENT_CONFIG = resolve(opts.configPath);
  }

  const unitPath = platform === 'darwin'
    ? join(home, 'Library', 'LaunchAgents', `${label}.plist`)
    : join(home, '.config', 'systemd', 'user', `anyagent-${opts.role}.service`);

  return { role: opts.role, platform, workDir, programArgs, env, logDir, unitPath, label };
}

export function renderLaunchdPlist(spec: ServiceSpec): string {
  const argsXml = spec.programArgs
    .map(a => `        <string>${xmlEscape(a)}</string>`)
    .join('\n');
  const envXml = Object.entries(spec.env)
    .map(([k, v]) => `        <key>${xmlEscape(k)}</key>\n        <string>${xmlEscape(v)}</string>`)
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${xmlEscape(spec.label)}</string>
    <key>ProgramArguments</key>
    <array>
${argsXml}
    </array>
    <key>WorkingDirectory</key>
    <string>${xmlEscape(spec.workDir)}</string>
    <key>EnvironmentVariables</key>
    <dict>
${envXml}
    </dict>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <dict>
        <key>SuccessfulExit</key>
        <false/>
        <key>Crashed</key>
        <true/>
    </dict>
    <key>ThrottleInterval</key>
    <integer>5</integer>
    <key>StandardOutPath</key>
    <string>${xmlEscape(join(spec.logDir, `${spec.role}.out.log`))}</string>
    <key>StandardErrorPath</key>
    <string>${xmlEscape(join(spec.logDir, `${spec.role}.err.log`))}</string>
    <key>ProcessType</key>
    <string>Background</string>
</dict>
</plist>
`;
}

export function renderSystemdUnit(spec: ServiceSpec): string {
  const execStart = spec.programArgs.map(systemdQuote).join(' ');
  const envLines = Object.entries(spec.env)
    .map(([k, v]) => `Environment=${systemdQuote(`${k}=${v}`)}`)
    .join('\n');

  return `[Unit]
Description=AnyAgent ${spec.role === 'hub' ? 'Hub (MCP/A2A + WSS gateway)' : 'Worker (4-driver agent runner)'}
Documentation=https://github.com/GuilhermeBianeck/AnyAgent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${spec.workDir}
${envLines}
ExecStart=${execStart}
Restart=always
RestartSec=5
TimeoutStopSec=30
NoNewPrivileges=true
PrivateTmp=true
StandardOutput=journal
StandardError=journal
SyslogIdentifier=anyagent-${spec.role}

[Install]
WantedBy=default.target
`;
}

export function renderServiceUnit(spec: ServiceSpec): string {
  return spec.platform === 'darwin' ? renderLaunchdPlist(spec) : renderSystemdUnit(spec);
}

function getFlag(argv: string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : undefined;
}

function printServiceHelp(): void {
  process.stdout.write(`anyagent service — manage Hub or Worker background service (SEA & source aware)

USAGE
  anyagent service install <hub|worker> [--dir <path>] [--config <anyagent.yaml>] [--dry-run] [--platform darwin|linux]
  anyagent service uninstall <hub|worker> [--dry-run]
  anyagent service status [hub|worker]

NOTES
  macOS: installs a per-user LaunchAgent at ~/Library/LaunchAgents/com.anyagent.<role>.plist
  Linux: installs a per-user systemd unit at ~/.config/systemd/user/anyagent-<role>.service (no sudo)
`);
}

export async function runService(argv: string[]): Promise<number> {
  const sub = argv[0];
  if (!sub || sub === '--help' || sub === '-h' || sub === 'help') {
    printServiceHelp();
    return 0;
  }

  const dryRun = argv.includes('--dry-run');
  const platFlag = getFlag(argv, '--platform');
  const platform: ServicePlatform | undefined =
    platFlag === 'darwin' || platFlag === 'linux' ? platFlag : undefined;
  const workDir = getFlag(argv, '--dir');
  const configPath = getFlag(argv, '--config');

  if (sub === 'install') {
    const role = argv[1] as ServiceRole | undefined;
    if (role !== 'hub' && role !== 'worker') {
      console.error('Usage: anyagent service install <hub|worker> [--dir <path>] [--config <anyagent.yaml>] [--dry-run]');
      return 1;
    }
    if (!platform && process.platform !== 'darwin' && process.platform !== 'linux') {
      console.error(`Unsupported platform: ${process.platform}. Only macOS (launchd) and Linux (systemd --user) are supported.`);
      return 1;
    }
    const spec = buildServiceSpec({ role, platform, workDir, configPath });
    const content = renderServiceUnit(spec);
    if (dryRun) {
      process.stdout.write(`# Target unit: ${spec.unitPath}\n${content}`);
      return 0;
    }

    mkdirSync(dirname(spec.unitPath), { recursive: true });
    mkdirSync(spec.logDir, { recursive: true, mode: 0o700 });
    writeFileSync(spec.unitPath, content, { mode: 0o644 });

    if (spec.platform === 'darwin') {
      const uid = process.getuid?.() ?? 0;
      const domain = `gui/${uid}`;
      spawnSync('launchctl', ['bootout', `${domain}/${spec.label}`], { stdio: 'ignore' });
      const res = spawnSync('launchctl', ['bootstrap', domain, spec.unitPath], { stdio: 'inherit' });
      if (res.status !== 0) {
        spawnSync('launchctl', ['load', '-w', spec.unitPath], { stdio: 'inherit' });
      }
      console.log(`Installed and started ${spec.label} (${spec.unitPath})`);
      console.log(`Logs: ${join(spec.logDir, `${spec.role}.out.log`)}`);
    } else {
      spawnSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'inherit' });
      spawnSync('systemctl', ['--user', 'enable', '--now', `anyagent-${spec.role}.service`], { stdio: 'inherit' });
      console.log(`Installed and started anyagent-${spec.role}.service (${spec.unitPath})`);
      console.log(`Logs: journalctl --user -u anyagent-${spec.role} -f`);
    }
    return 0;
  }

  if (sub === 'uninstall') {
    const role = argv[1] as ServiceRole | undefined;
    if (role !== 'hub' && role !== 'worker') {
      console.error('Usage: anyagent service uninstall <hub|worker> [--dry-run]');
      return 1;
    }
    const spec = buildServiceSpec({ role, platform, workDir });
    if (dryRun) {
      console.log(`Would unload and remove ${spec.unitPath}`);
      return 0;
    }
    if (spec.platform === 'darwin') {
      const uid = process.getuid?.() ?? 0;
      spawnSync('launchctl', ['bootout', `gui/${uid}/${spec.label}`], { stdio: 'ignore' });
    } else {
      spawnSync('systemctl', ['--user', 'disable', '--now', `anyagent-${spec.role}.service`], { stdio: 'ignore' });
    }
    if (existsSync(spec.unitPath)) unlinkSync(spec.unitPath);
    if (spec.platform === 'linux') {
      spawnSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' });
    }
    console.log(`Uninstalled ${spec.role} service (${spec.unitPath})`);
    return 0;
  }

  if (sub === 'status') {
    const roles: ServiceRole[] = argv[1] === 'hub' || argv[1] === 'worker' ? [argv[1]] : ['hub', 'worker'];
    for (const role of roles) {
      const spec = buildServiceSpec({ role, platform, workDir });
      const installed = existsSync(spec.unitPath);
      console.log(`${role}: ${installed ? 'installed' : 'not installed'} (${spec.unitPath})`);
    }
    return 0;
  }

  console.error(`Unknown service subcommand '${sub}'. Run 'anyagent service --help'.`);
  return 1;
}
