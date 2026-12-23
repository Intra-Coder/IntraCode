/** What the external sandboxes of the catalog have in common. */

/** How long a command may take. The agent waits for the answer. */
export const COMMAND_TIMEOUT_MS = 40_000;

export const COMMAND = {
  description:
    "Uma linha de shell, com até 40 s. Para algo longo, rode em segundo plano gravando em um arquivo e leia depois. Nunca escreva um segredo aqui: o serviço guarda os comandos.",
  required: true,
  pattern: /^[^\r\n\0]{1,4000}$/,
  example: "uname -a",
};

/** Always sent, so that no machine outlives a Run that stopped halfway. */
export const minutes = {
  description:
    "Em quantos minutos a máquina se apaga, de 1 a 120. Sem ele, 30.",
  pattern: /^([1-9]\d?|1[01]\d|120)$/,
  example: "15",
};
