import { useEffect, useRef, useState } from "react";
import { post, refresh, useResource } from "./api";
import { Chevron, Glyph, type GlyphName, Icon } from "./icons";
import { ACTOR, type Failure, failureOf } from "./operations";
import { useProjects } from "./project";
import { runLink } from "./router";
import { say } from "./toast";
import type { Dispatcher, DispatcherCommand, DispatcherTurn } from "./types";
import { Button, Loaded, Pick, Problem, Time } from "./ui";
import { capital, moment, reasonText } from "./words";

const COMMAND: Record<
  DispatcherCommand["state"],
  { glyph: GlyphName; label: string }
> = {
  running: { glyph: "s-run", label: "Fazendo" },
  waiting: { glyph: "s-wait", label: "Espera a sua autorização" },
  done: { glyph: "s-ok", label: "Feito" },
  refused: { glyph: "s-no", label: "A IntraCode recusou" },
  discarded: { glyph: "s-kept", label: "Descartado por você" },
};

/** Authorizes or discards what the Dispatcher asked for. */
export function CommandAnswer({ id, about }: { id: string; about: string }) {
  const [failure, setFailure] = useState<Failure | null>(null);
  const [sending, setSending] = useState(false);
  async function decide(decision: "authorize" | "discard") {
    setSending(true);
    setFailure(null);
    try {
      const { state, reason } = await post<DispatcherCommand>(
        `/api/dispatcher/commands/${encodeURIComponent(id)}`,
        { decision, actor: ACTOR },
      );
      // The request leaves the list, so what came of it has to be said.
      say(
        state === "refused"
          ? `A IntraCode recusou. ${capital(reasonText(reason ?? ""))}`
          : `${COMMAND[state].label}. ${about}`,
      );
      refresh();
    } catch (error) {
      setFailure(failureOf(error));
    } finally {
      setSending(false);
    }
  }
  return (
    <>
      {failure && <Problem {...failure} />}
      <Button
        tone="fill"
        disabled={sending}
        aria-label={`Autorizar: ${about}`}
        onClick={() => void decide("authorize")}
      >
        Autorizar
      </Button>
      <Button
        disabled={sending}
        aria-label={`Agora não: ${about}`}
        onClick={() => void decide("discard")}
      >
        Agora não
      </Button>
    </>
  );
}

function Command({ command }: { command: DispatcherCommand }) {
  const { glyph, label } = COMMAND[command.state];
  return (
    <div className="cmd" role="group" aria-label={`${label}: ${command.label}`}>
      <p className={command.state === "waiting" ? "cmd-st ask" : "cmd-st"}>
        <Glyph name={glyph} />
        {label}
        {command.decidedAt && <Time at={command.decidedAt} />}
      </p>
      <p className="cmd-t">{command.label}</p>
      {command.detail && <p className="cmd-note">{command.detail}</p>}
      {command.runId && (
        <p className="cmd-job">
          <a className="stretch" href={runLink(command.runId)}>
            Abrir o trabalho
          </a>
          <Chevron />
        </p>
      )}
      {command.reason && (
        <p className="cmd-note">{capital(reasonText(command.reason))}</p>
      )}
      {command.state === "waiting" && (
        <div className="cmd-act">
          <CommandAnswer id={command.id} about={command.label} />
        </div>
      )}
    </div>
  );
}

function Turn({ turn }: { turn: DispatcherTurn }) {
  return (
    <div className="turn">
      <p className="day">{moment(turn.at)}</p>
      <div className="msg me">
        <span className="sr">Você: </span>
        <p>{turn.message}</p>
      </div>
      {turn.status === "thinking" ? (
        <p className="typing">
          <span className="dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          Lendo a IntraCode…
        </p>
      ) : turn.status === "failed" ? (
        <Problem
          message={turn.error ?? "O Despachante não conseguiu responder."}
        />
      ) : (
        <div className="msg ag">
          <span className="sr">Despachante: </span>
          {(turn.reply ?? "").split(/\n{2,}/).map((paragraph, index) => (
            <p key={index}>{paragraph}</p>
          ))}
        </div>
      )}
      {turn.sources.length > 0 && (
        <p className="srcs">
          Li em
          {turn.sources.map(({ label, path }) => (
            <a key={path} href={`#/${path}`}>
              <span>
                {label}
                <Chevron />
              </span>
            </a>
          ))}
        </p>
      )}
      {turn.commands.map((command) => (
        <Command key={command.id} command={command} />
      ))}
    </div>
  );
}

const IDEAS = [
  "O que mudou desde ontem à noite?",
  "O que está parado e por quê?",
  "Quanto gastei nos últimos 30 dias?",
];
/** What was being written survives closing the panel. */
let draft = "";

export function DispatcherPanel({ onClose }: { onClose?(): void }) {
  const { projects, current } = useProjects();
  const [target, setTarget] = useState("");
  const project =
    current ?? projects.find(({ id }) => id === target) ?? projects[0];
  const chat = useResource<Dispatcher>(
    `/api/dispatcher?limit=50${project ? `&projectId=${encodeURIComponent(project.id)}` : ""}`,
  );
  const [from, setFrom] = useState(
    () => localStorage.getItem("factory.chat-from") ?? "",
  );
  const [message, setMessage] = useState(draft);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [sending, setSending] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const all = chat.data?.turns ?? [];
  const turns = all.filter(({ at }) => at > from);
  const last = turns.at(-1);
  const waiting = last?.status === "thinking";

  useEffect(() => {
    draft = message;
    const area = field.current!;
    area.style.height = "auto";
    area.style.height = `${Math.min(area.scrollHeight, 132)}px`;
  }, [message]);
  useEffect(() => {
    log.current?.scrollTo(0, log.current.scrollHeight);
  }, [turns.length, last?.status]);

  const start = (value: string) => {
    localStorage.setItem("factory.chat-from", value);
    setFrom(value);
    field.current?.focus();
  };
  async function send() {
    const text = message.trim();
    if (!text || !project || sending || waiting) return;
    setSending(true);
    setFailure(null);
    try {
      await post("/api/dispatcher/messages", {
        projectId: project.id,
        message: text,
        actor: ACTOR,
      });
      setMessage("");
      refresh();
    } catch (error) {
      setFailure(failureOf(error));
    } finally {
      setSending(false);
    }
  }

  const off = chat.data && !chat.data.available;
  return (
    <>
      <div className="desp-h">
        <div className="desp-tt">
          {onClose ? (
            <h2 className="dt">Despachante</h2>
          ) : (
            <h1 className="dt" tabIndex={-1}>
              Despachante
            </h1>
          )}
          <p>Ele pede aos agentes. A IntraCode autoriza.</p>
        </div>
        <button
          type="button"
          className="ibtn chrome"
          aria-label="Nova conversa"
          disabled={!turns.length}
          onClick={() => start(last?.at ?? "")}
        >
          <Icon name="i-compose" />
        </button>
        {onClose && (
          <button
            type="button"
            className="ibtn chrome"
            aria-label="Recolher o Despachante"
            onClick={onClose}
          >
            <Icon name="i-x" />
          </button>
        )}
      </div>
      <div
        className="log"
        role="log"
        aria-label="Conversa com o Despachante"
        tabIndex={0}
        ref={log}
      >
        {from && all.length > turns.length && (
          <Button tone="plain" onClick={() => start("")}>
            Mostrar a conversa anterior
          </Button>
        )}
        <Loaded resource={chat}>
          {() =>
            turns.length ? (
              turns.map((turn) => <Turn key={turn.id} turn={turn} />)
            ) : (
              <div className="empty">
                <p className="eh">Pergunte ou peça</p>
                <p className="ep">
                  Ele conhece os trabalhos, as decisões, as máquinas e os custos
                  de toda a IntraCode. O que ele pede passa pelas mesmas regras
                  que os seus botões.
                </p>
                <p className="lh">Para começar</p>
                <ul className="facts">
                  {IDEAS.map((idea) => (
                    <li key={idea}>
                      <button
                        type="button"
                        className="sug"
                        onClick={() => {
                          setMessage(idea);
                          field.current?.focus();
                        }}
                      >
                        <span className="rt">{idea}</span>
                        <Icon name="i-up" />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )
          }
        </Loaded>
        {failure && <Problem {...failure} />}
      </div>
      <form
        className="composer"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        {off ? (
          <p className="ctx wrap">{chat.data!.unavailable}</p>
        ) : !current && projects.length > 1 ? (
          <div className="ctx">
            Os pedidos vão para{" "}
            <Pick
              label="Projeto que recebe os pedidos"
              value={project?.id ?? ""}
              onChange={setTarget}
              options={projects.map(({ id, name }) => ({
                value: id,
                label: name,
              }))}
            />
          </div>
        ) : null}
        <div className="cfield">
          <textarea
            ref={field}
            rows={1}
            aria-label="Mensagem ao Despachante"
            placeholder="Pergunte ou peça algo"
            value={message}
            disabled={off}
            onChange={(event) => setMessage(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                void send();
              }
            }}
          />
          <button
            type="submit"
            className="send"
            aria-label="Enviar"
            disabled={!message.trim() || sending || waiting || off || !project}
          >
            <span>
              <Icon name="i-up" />
            </span>
          </button>
        </div>
      </form>
    </>
  );
}
