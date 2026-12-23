export const PILOT_GROUPS = [
  "resources",
  "capacity",
  "review",
  "decisions",
  "proposals",
] as const;
/** Only run when asked for by name; most need Docker, Chromium or Mailpit. */
export const OPTIONAL_PILOT_GROUPS = [
  "sandbox",
  "browse",
  "vault",
  "qa",
  "dispatcher",
] as const;
const ALL_GROUPS = [...PILOT_GROUPS, ...OPTIONAL_PILOT_GROUPS];
export type PilotGroup = (typeof ALL_GROUPS)[number];

/** Ports and directories of a group come from this position. */
export const pilotGroupIndex = (group: PilotGroup) => ALL_GROUPS.indexOf(group);

export function parsePilotGroup(value: string | undefined): PilotGroup {
  const group = ALL_GROUPS.find((name) => name === value);
  if (!group)
    throw new Error(
      `unknown pilot group "${value}"; use ${ALL_GROUPS.join(", ")}`,
    );
  return group;
}
