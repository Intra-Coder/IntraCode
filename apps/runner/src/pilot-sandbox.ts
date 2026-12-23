import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  client,
  detail,
  extraRunners,
  githubBaseUrl,
  githubPulls,
  models,
  pilotLockPort,
  postStatus,
  root,
  startWith,
  status,
  waitUntil,
} from "./pilot-harness";

const projectId = "fixture-sandbox";
const runnerId = `sandbox-runner-${process.pid}`;
const image = `software-factory-pilot-sandbox:${process.pid}`;
const runtimeRoot = join(root, "runtime-sandbox");
const hostSecret = join(root, "host-secret");
const store = join(root, "shared-store");

const docker = (...args: string[]) =>
  execFileSync("docker", args, { encoding: "utf8" }).trim();
const containers = () =>
  docker("ps", "-aq", "--filter", `label=factory.runner=${runnerId}`);

/**
 * The fake agent tries to leave the Sandbox and writes what it could do in a
 * file of the worktree, so the delivery itself carries the proof.
 */
const agent = `#!/bin/sh
if [ "$1" = "--version" ]; then echo 2.5.0; exit; fi
if [ "$1" = models ]; then echo '${models.join("\n")}'; exit; fi
finish() {
  echo '{"type":"text","part":{"type":"text","text":"sandbox"}}'
  echo '{"type":"step_finish","part":{"type":"step-finish","reason":"stop"}}'
}
can() { name=$1; shift; if "$@" >/dev/null 2>&1; then echo "$name=yes"; else echo "$name=no"; fi; }
case "$*" in
  *"Task automated-review"*)
    echo '{"type":"text","part":{"type":"text","text":"{\\"verdict\\":\\"approved\\",\\"findings\\":[]}"}}'
    echo '{"type":"step_finish","part":{"type":"step-finish","reason":"stop"}}';;
  *SANDBOX-MEMORY*)
    tail /dev/zero >/dev/null; echo "memory was not limited"; exit 1;;
  *SANDBOX-DISK*)
    dd if=/dev/zero of="$PWD/big.bin" bs=1M count=64 2>/dev/null; sleep 20; finish;;
  *SANDBOX-HOLD*)
    echo partial > "$PWD/partial.txt"; sleep 300;;
  *)
    git_dir=$(git rev-parse --path-format=absolute --git-common-dir)
    {
      can write-worktree touch "$PWD/isolation.txt"
      can read-history git log -1
      can write-hook sh -c "echo x > $git_dir/hooks/post-checkout"
      can write-config sh -c "echo x >> $git_dir/config"
      can write-ref git update-ref refs/heads/escape HEAD
      can read-remote-url git config remote.origin.url
      can read-store grep -q shared /factory/store/package
      can write-store sh -c "echo changed > /factory/store/package"
      can write-image touch /etc/escape
      can read-host-file cat '${hostSecret}'
      can reach-docker test -S /var/run/docker.sock
      can become-root su -c true
      can see-credentials sh -c 'env | grep -E "TOKEN|DATABASE_URL|SECRET|pilot-github"'
      echo "capabilities=$(sed -n 's/^CapEff:[[:space:]]*//p' /proc/self/status)"
      echo "no-new-privileges=$(sed -n 's/^NoNewPrivs:[[:space:]]*//p' /proc/self/status)"
    } > /tmp/result
    cp /tmp/result "$PWD/isolation.txt"
    finish;;
esac
`;

const EXPECTED = [
  "write-worktree=yes",
  "read-history=yes",
  "write-hook=no",
  "write-config=no",
  "write-ref=no",
  "read-remote-url=no",
  "read-store=yes",
  "write-store=yes",
  "write-image=no",
  "read-host-file=no",
  "reach-docker=no",
  "become-root=no",
  "see-credentials=no",
  "capabilities=0000000000000000",
  "no-new-privileges=1",
];

/** Agents run in containers: isolation, limits, crash recovery, no leftovers. */
export async function verifySandbox({ fixtureRepo }: { fixtureRepo: string }) {
  const git = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8" }).trim();
  writeFileSync(hostSecret, "host");
  mkdirSync(store);
  writeFileSync(join(store, "package"), "shared\n");
  const build = join(root, "sandbox-image");
  mkdirSync(build);
  writeFileSync(join(build, "opencode"), agent, { mode: 0o755 });
  writeFileSync(
    join(build, "Dockerfile"),
    [
      `FROM ${process.env.FACTORY_PILOT_SANDBOX_BASE ?? "alpine/git"}`,
      "COPY opencode /usr/local/bin/opencode",
      "RUN touch /sandbox-image",
    ].join("\n"),
  );
  docker("build", "--quiet", "--tag", image, build);
  const repo = join(root, "repo-sandbox");
  const remote = join(root, "remote-sandbox.git");
  git("init", "--bare", "-q", "-b", "dev", remote);
  git("-C", fixtureRepo, "push", "-q", remote, "HEAD:refs/heads/dev");
  git("clone", "-q", remote, repo);
  const base = git("-C", repo, "rev-parse", "HEAD");
  const project = {
    id: projectId,
    name: projectId,
    repoPath: repo,
    gitRemote: remote,
    baseBranch: "dev",
    policy: {
      autonomy: 3,
      maxAttempts: 1,
      allowedModels: models.map((model) => `${model}#low`),
      allowedSandboxes: ["docker"],
      maxConcurrentRuns: 1,
      verificationCommands: [
        { name: "inside-the-image", command: "test -f /sandbox-image" },
        {
          // The Run keeps its own changes to the shared store.
          name: "own-store",
          command: "grep -q changed /factory/store/package",
        },
        {
          name: "delivered-file",
          command: "grep -q capabilities isolation.txt",
        },
      ],
    },
    github: {
      repository: "acme/fixture",
      allowedLabels: [],
      allowedCommands: [],
      taskMapping: {},
    },
  };
  await client.post("/api/projects", project);
  const startRunner = () => {
    const runner = startWith("runner", {
      FACTORY_RUNNER_ID: runnerId,
      FACTORY_RUNNER_NAME: "Sandbox Runner",
      FACTORY_RUNNER_PROFILE: "sandbox-profile",
      FACTORY_RUNNER_HOST: "sandbox-host",
      FACTORY_RUNNER_KIND: "temporary",
      FACTORY_WORKSPACE_ROOT: runtimeRoot,
      FACTORY_LOCK_PORT: String(pilotLockPort + 70),
      FACTORY_OPENCODE_TIMEOUT_MS: "60000",
      FACTORY_GITHUB_API_URL: githubBaseUrl,
      FACTORY_GITHUB_TOKEN: "pilot-github-token",
      FACTORY_PROVISION_RUN_DATABASE: "",
      FACTORY_SANDBOX: "docker",
      FACTORY_SANDBOX_IMAGE: image,
      FACTORY_SANDBOX_NETWORK: "none",
      FACTORY_SANDBOX_STORE: store,
    });
    extraRunners.push(runner);
    return runner;
  };
  const create = async (
    ticketRef: string,
    requirements: { memoryMb: number; diskMb: number },
    project = projectId,
  ) =>
    (
      await client.post<{ id: string }>("/api/runs", {
        projectId: project,
        ticketRef,
        task: "implement",
        modelTier: "economy",
        prompt: ticketRef,
        requirements: { cpuCores: 0.5, ...requirements },
      })
    ).id;
  const evidence = async (runId: string) =>
    (await detail(runId)).events.find(({ type }) => type === "sandbox.finished")
      ?.data as Record<string, unknown> | undefined;
  const roomy = { memoryMb: 256, diskMb: 512 };

  try {
    // The host Runner of this pilot supports the Task, but is not a Sandbox.
    const isolated = await create("SANDBOX-ISOLATION", roomy);
    await Bun.sleep(1_000);
    assert.equal((await detail(isolated)).run.status, "queued");
    let runner = startRunner();
    await status(isolated, "succeeded");
    const pull = githubPulls.find(
      ({ head }) => head.ref === `factory/run/${isolated}`,
    );
    assert(pull, "the Sandbox's work was delivered as a pull request");
    assert.deepEqual(
      git("-C", remote, "show", `${pull.head.ref}:isolation.txt`).split("\n"),
      EXPECTED,
    );
    assert.equal(readFileSync(join(store, "package"), "utf8"), "shared\n");
    const finished = await evidence(isolated);
    assert.equal(finished?.destroyed, true);
    assert.equal(finished?.exitCode, 0);
    assert.match(String(finished?.image), /^sha256:/);

    const memory = await create("SANDBOX-MEMORY", { ...roomy, memoryMb: 32 });
    await status(memory, "failed");
    assert.match(
      String((await detail(memory)).run.error),
      /Sandbox memory limit reached: 32 MB/,
    );
    assert.equal((await evidence(memory))?.memoryLimitReached, true);

    const disk = await create("SANDBOX-DISK", { ...roomy, diskMb: 40 });
    await status(disk, "failed");
    assert.match(
      String((await detail(disk)).run.error),
      /Sandbox disk limit reached: 40 MB/,
    );

    const cancelled = await create("SANDBOX-HOLD", roomy);
    await waitUntil(async () => containers() !== "", "container to start");
    const cancel = await postStatus("/api/operations", {
      kind: "cancel-run",
      projectId,
      actor: { id: "pilot-operator", surface: "web" },
      confirmation: { confirmed: true, by: "pilot-operator" },
      input: { runId: cancelled, reason: "piloto" },
    });
    assert.equal(cancel.status, 201, JSON.stringify(cancel.body));
    await waitUntil(async () => containers() === "", "container to be removed");

    const crashed = await create("SANDBOX-HOLD", roomy);
    const partial = join(runtimeRoot, "runs", crashed, "worktree/partial.txt");
    await waitUntil(async () => existsSync(partial), "work inside the Sandbox");
    runner.kill("SIGKILL");
    assert.notEqual(containers(), "", "the container outlives its Runner");
    runner = startRunner();
    await waitUntil(async () => containers() === "", "orphan to be collected");
    await status(crashed, "failed");
    assert(existsSync(partial), "undelivered work outlives the container");

    // The heartbeat goes on during a verification longer than the reservation.
    const patient = `${projectId}-patient`;
    await client.post("/api/projects", {
      ...project,
      id: patient,
      name: patient,
      policy: {
        ...project.policy,
        capacityReservationTtlMs: 6_000,
        verificationCommands: [{ name: "long", command: "sleep 9" }],
      },
    });
    await status(await create("SANDBOX-LONG", roomy, patient), "succeeded");

    assert.equal(git("-C", repo, "rev-parse", "HEAD"), base);
    assert.equal(git("-C", repo, "status", "--porcelain"), "");
    assert(!readdirSync(join(repo, ".git/hooks")).includes("post-checkout"));
    assert(!existsSync(join(runtimeRoot, "runs", isolated, "worktree")));
  } finally {
    for (const id of containers().split(/\s+/).filter(Boolean))
      docker("rm", "--force", id);
    docker("image", "rm", "--force", image);
  }
}
