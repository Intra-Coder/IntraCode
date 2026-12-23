import {
  ACCESS_SURFACES,
  type AccessSubject,
  type AccessSurface,
  issueAccessToken,
} from "@software-factory/core";
import { FactoryStore } from "@software-factory/store";

const USAGE = `IntraCode access tokens (runs on the Orchestrator host, against its database)

  bun run access issue --runner ID [--ttl-hours N]
  bun run access issue --operator ID [--surface api|cli|mcp|web] [--ttl-hours N]
  bun run access list
  bun run access revoke TOKEN_ID

The issued token goes to stdout once. Redirect it to a file with mode 600:
  (umask 077; bun run --silent access issue --runner mac-1 > ~/.software-factory/token)`;

/**
 * Whoever controls the database may issue tokens. Issuing is deliberately not
 * an HTTP route: a stolen token cannot create others for new identities.
 */
export async function runAccessAdmin(
  args: readonly string[],
  store: FactoryStore,
  now = new Date(),
): Promise<string> {
  const [action, positional] = args;
  const flag = (name: string): string | undefined => {
    const index = args.indexOf(`--${name}`);
    return index < 0 ? undefined : args[index + 1];
  };
  if (action === "issue") {
    const runnerId = flag("runner");
    const operatorId = flag("operator");
    if (!runnerId === !operatorId)
      throw new Error("issue requires either --runner or --operator");
    const surface = flag("surface") ?? "cli";
    if (!(ACCESS_SURFACES as readonly string[]).includes(surface))
      throw new Error(`--surface must be one of ${ACCESS_SURFACES.join(", ")}`);
    const subject: AccessSubject = runnerId
      ? { kind: "runner", runnerId }
      : {
          kind: "operator",
          operatorId: operatorId!,
          surface: surface as AccessSurface,
        };
    const hours = flag("ttl-hours");
    const issued = issueAccessToken({
      subject,
      now,
      ...(hours === undefined
        ? {}
        : { ttlMs: Math.round(Number(hours) * 3_600_000) }),
    });
    await store.createAccessToken(issued.record);
    return issued.token;
  }
  if (action === "list") {
    const records = await store.listAccessTokens();
    return records
      .map(({ id, subject, expiresAt, revokedAt }) => {
        const who =
          subject.kind === "runner"
            ? `runner:${subject.runnerId}`
            : `operator:${subject.operatorId}/${subject.surface}`;
        const end = revokedAt
          ? `revoked ${revokedAt}`
          : `${Date.parse(expiresAt) <= now.getTime() ? "expired" : "expires"} ${expiresAt}`;
        return `${id}  ${who}  ${end}`;
      })
      .join("\n");
  }
  if (action === "revoke" && positional) {
    const revoked = await store.revokeAccessToken(positional, now);
    if (!revoked) throw new Error("access token not found");
    return `revoked ${revoked.id} and every token rotated from it`;
  }
  throw new Error(USAGE);
}

if (import.meta.main) {
  const store = new FactoryStore(
    process.env.FACTORY_DATABASE_URL ??
      "postgres:///software_factory?host=/tmp",
  );
  try {
    await store.init();
    console.log(await runAccessAdmin(process.argv.slice(2), store));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "unknown error");
    process.exitCode = 1;
  } finally {
    await store.close();
  }
}
