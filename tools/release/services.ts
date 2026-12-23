import path from "node:path";

export type Role = "orchestrator" | "runner";
export const ROLES: readonly Role[] = ["orchestrator", "runner"];

export interface ServiceInput {
  role: Role;
  /** IntraCode directory with the releases and one link per role. */
  home: string;
  bun: string;
  /** Services start with a minimal PATH; Git and OpenCode must be in it. */
  searchPath: string;
}

export const serviceName = (role: Role) => `software-factory-${role}`;
export const launchdLabel = (role: Role) => `dev.software-factory.${role}`;

/** Where launchd writes; systemd uses the journal. */
export const logFile = (home: string, role: Role) =>
  path.join(home, "logs", `${role}.log`);

/**
 * Secrets stay in the env file, which only Bun reads. Neither
 * `systemctl show` nor the launchd file reveals them.
 */
export const startCommand = ({ role, home, bun }: ServiceInput): string[] => [
  bun,
  "--no-env-file",
  `--env-file=${path.join(home, `${role}.env`)}`,
  path.join(home, role, "apps", role, "src/index.ts"),
];

/** A systemd user unit. */
export function systemdUnit(input: ServiceInput): string {
  const quote = (text: string) => {
    if (/["\\\n]/.test(text)) throw new Error(`unsupported path: ${text}`);
    return `"${text.replaceAll("%", "%%").replaceAll("$", "$$$$")}"`;
  };
  const environment = `PATH=${input.searchPath}`;
  if (/["\\\n]/.test(environment)) throw new Error("unsupported PATH");
  return `[Unit]
Description=IntraCode ${input.role}
StartLimitIntervalSec=300
StartLimitBurst=10

[Service]
ExecStart=${startCommand(input).map(quote).join(" ")}
Environment="${environment.replaceAll("%", "%%")}"
Restart=always
RestartSec=5
# The process ends its own children; systemd kills what is left.
KillMode=mixed
TimeoutStopSec=90
UMask=0077
NoNewPrivileges=true

[Install]
WantedBy=default.target
`;
}

/** A launchd user agent. */
export function launchdAgent(input: ServiceInput): string {
  const string = (text: string) =>
    `<string>${text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</string>`;
  const log = logFile(input.home, input.role);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${string(launchdLabel(input.role))}
  <key>ProgramArguments</key>
  <array>
${startCommand(input)
  .map((part) => `    ${string(part)}`)
  .join("\n")}
  </array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key>${string(input.searchPath)}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ExitTimeOut</key><integer>90</integer>
  <key>Umask</key><integer>63</integer>
  <key>StandardOutPath</key>${string(log)}
  <key>StandardErrorPath</key>${string(log)}
</dict>
</plist>
`;
}
