/** What the panel tells about each setting, taken from its documentation. */
export const SETTINGS_SOURCE = "docs/reference/environment.md";
export const SETTINGS_OUTPUT = "apps/orchestrator/src/factory-settings.json";

const ENTRY =
  /^## <a id="(\w+)"><\/a>\w+\n\n```text\n\w+\npadrão: (.*)\nexemplo: (.*)\n```\n\n([\s\S]*?)\n\n\*\*Learn:/gm;

export function renderSettings(markdown: string): string {
  const entries = [...markdown.matchAll(ENTRY)].map(
    ([, name, fallback, example, description]) => [
      name,
      {
        default: /^(sem padrão|vazio)/.test(fallback!) ? null : fallback,
        example,
        description: description!
          .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
          .replaceAll("`", "")
          .replace(/\s+/g, " "),
      },
    ],
  );
  const documented = markdown.match(/^## <a id="/gm)?.length ?? 0;
  if (entries.length !== documented)
    throw new Error(
      `${SETTINGS_SOURCE}: ${documented - entries.length} entries are not in the expected form`,
    );
  return `${JSON.stringify(Object.fromEntries(entries), null, 2)}\n`;
}
