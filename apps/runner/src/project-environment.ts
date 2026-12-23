import { seedVariables } from "@software-factory/core";
import { createSecretRedactor } from "@software-factory/vault";
import {
  createRecipient,
  hiddenParts,
  type SealedValue,
  type SecretBinding,
  WORKTREE_ORIGIN,
} from "@software-factory/vault/seal";

/** What the project's own processes receive in one Run, and nobody else. */
export interface ProjectEnvironment {
  /** Names only: the agent writes the code that reads them. */
  names: string[];
  /**
   * Asks for the secrets again for each process, so that a revoked grant
   * stops the next one. Fails when a secret that was offered is refused.
   */
  open(): Promise<Record<string, string>>;
  /** Every value that was opened in this Run and no text may show. */
  hidden(): string[];
  /** Takes them out of a text, also when they were encoded. */
  redact(text: string): string;
  /** Whether the lines that a diff adds contain one; a commit is not redacted. */
  isIn(diff: string): boolean;
}

export function createProjectEnvironment(input: {
  variables: Record<string, string>;
  secrets: readonly SecretBinding[];
  /** The Orchestrator decides and audits each release. */
  release(request: Record<string, unknown>): Promise<SealedValue>;
}): ProjectEnvironment {
  const opened = new Set<string>();
  const redact = (text: string) => createSecretRedactor([...opened])(text);
  return {
    names: [
      ...Object.keys(input.variables),
      ...input.secrets.flatMap(({ kind, name }) =>
        kind === "variable" ? [name] : Object.values(seedVariables(name)),
      ),
    ],
    async open() {
      const environment = { ...input.variables };
      for (const binding of input.secrets) {
        const recipient = await createRecipient();
        const sealed = await input.release({
          action: "process",
          name: binding.name,
          environment: binding.environment,
          origin: WORKTREE_ORIGIN,
          recipient: recipient.publicKey,
        });
        const value = await recipient.open(sealed, binding);
        for (const part of hiddenParts(binding.kind, value)) opened.add(part);
        if (binding.kind === "variable")
          environment[binding.name] = value.value!;
        else {
          const names = seedVariables(binding.name);
          environment[names.username] = value.username!;
          environment[names.password] = value.password!;
        }
      }
      return environment;
    },
    hidden: () => [...opened],
    redact,
    isIn(diff) {
      const added = diff.match(/^\+.*$/gm)?.join("\n") ?? "";
      return redact(added) !== added;
    },
  };
}
