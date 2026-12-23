const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

/** Decide what a program loads or where it looks for things. */
const RESERVED = new Set([
  ..."PATH HOME SHELL USER LOGNAME PWD OLDPWD SHLVL IFS ENV BASH_ENV".split(
    " ",
  ),
  ..."SHELLOPTS BASHOPTS PS4 PROMPT_COMMAND LANG TMPDIR PORT".split(" "),
  ..."NODE_OPTIONS NODE_PATH NODE_EXTRA_CA_CERTS NODE_REPL_EXTERNAL_MODULE".split(
    " ",
  ),
  ..."NODE_TLS_REJECT_UNAUTHORIZED PYTHONPATH PYTHONHOME PYTHONSTARTUP".split(
    " ",
  ),
  ..."PERL5LIB PERL5OPT RUBYLIB RUBYOPT JAVA_TOOL_OPTIONS".split(" "),
  ..."HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY".split(" "),
]);
const RESERVED_PREFIX =
  /^(LD|DYLD|BUN|GIT|SSH|XDG|NPM_CONFIG|FACTORY|OPENCODE)_/;
/** The names that the test accounts take. */
const SEED_PREFIX = /^SEED_/;

/** Why a project cannot declare this variable, or null. */
export function variableNameProblem(name: string): string | null {
  if (!NAME.test(name))
    return "o nome usa letras, números e _, e não começa com número";
  const upper = name.toUpperCase();
  if (SEED_PREFIX.test(upper))
    return "nomes com SEED_ vêm das contas de teste; cadastre a conta no cofre";
  if (RESERVED.has(upper) || RESERVED_PREFIX.test(upper))
    return `${name} é um nome reservado: a máquina ou a IntraCode o define`;
  return null;
}

/** What the project's seed reads to create one test account. */
export function seedVariables(account: string): {
  username: string;
  password: string;
} {
  const prefix = `SEED_${account.replaceAll("-", "_").toUpperCase()}`;
  return { username: `${prefix}_USERNAME`, password: `${prefix}_PASSWORD` };
}

export interface ExpectedVariable {
  name: string;
  comment: string | null;
  example: string | null;
}

/**
 * Reads what a project documents in its `.env.example`: each assignment and
 * the comment lines right above it. An assignment that is commented out is
 * optional, so nobody has to fill it.
 */
export function parseEnvExample(text: string): ExpectedVariable[] {
  const found = new Map<string, ExpectedVariable>();
  let comments: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const comment = /^\s*#+\s?(.*)$/.exec(line);
    const assignment =
      /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (comment && !/^\w+=/.test(comment[1]!)) {
      if (comment[1]!.trim()) comments.push(comment[1]!.trim());
      continue;
    }
    if (assignment) {
      const [, name, raw] = assignment as unknown as [string, string, string];
      const quoted = /^\s*(["'`])(.*?)\1\s*(?:#\s*(.*))?$/.exec(raw);
      const plain = /^(.*?)(?:\s+#\s*(.*))?$/.exec(raw)!;
      const inline = quoted ? quoted[3] : plain[2];
      found.set(name, {
        name,
        comment: [...comments, ...(inline ? [inline] : [])].join(" ") || null,
        example: (quoted ? quoted[2]! : plain[1]!.trim()) || null,
      });
    }
    comments = [];
  }
  return [...found.values()];
}
