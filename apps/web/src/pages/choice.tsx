import { useState } from "react";
import { Glyph } from "../icons";
import {
  createdBy,
  type Failure,
  failureOf,
  submitOperation,
} from "../operations";
import { runLink, setQuery, useRoute } from "../router";
import { say } from "../toast";
import type { Choice } from "../types";
import {
  Empty,
  Field,
  Group,
  Loaded,
  Options,
  Page,
  Problem,
  Row,
  Section,
  Sheet,
  Time,
} from "../ui";
import { KeepOrChange, REVIEWED, useChoices, useWorkTitles } from "./decisions";

const OTHER = "\0other";

function ChangeSheet({ choice, onClose }: { choice: Choice; onClose(): void }) {
  const [picked, setPicked] = useState(choice.alternatives[0] ?? OTHER);
  const [text, setText] = useState("");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [sending, setSending] = useState(false);
  const answer = picked === OTHER ? text.trim() : picked;
  async function send() {
    setSending(true);
    setFailure(null);
    try {
      const result = await submitOperation("review-choice", choice.projectId, {
        choiceId: choice.id,
        decision: "change",
        answer,
        reason: "Escolha mudada no painel",
      });
      say("Mudança enviada ao agente.", createdBy(result));
      onClose();
    } catch (error) {
      setFailure(failureOf(error));
      setSending(false);
    }
  }
  return (
    <Sheet
      title="Mudar a decisão"
      onClose={onClose}
      onSubmit={() => void send()}
      action={
        <button type="submit" className="go" disabled={!answer || sending}>
          {sending ? "Enviando…" : "Mudar"}
        </button>
      }
    >
      <p className="quote">{choice.question}</p>
      {failure && <Problem {...failure} />}
      <Options
        legend="O que deve valer"
        name="answer"
        value={picked}
        onChange={setPicked}
        options={[
          ...choice.alternatives.map((id) => ({ id, label: id })),
          { id: OTHER, label: "Outra resposta" },
        ]}
      />
      {picked === OTHER && (
        <Field
          label="Sua resposta"
          kind="long"
          rows={3}
          required
          autoFocus
          value={text}
          onChange={setText}
        />
      )}
      <p className="foot">
        {choice.changeEffect === "rework"
          ? "O agente corrige a mesma entrega com a sua resposta. O que já está guardado continua guardado."
          : "A entrega já foi integrada, então a mudança vira um novo trabalho."}
      </p>
    </Sheet>
  );
}

export function ChoicePage({ id }: { id: string }) {
  const route = useRoute();
  const choices = useChoices();
  const titles = useWorkTitles();
  return (
    <Loaded resource={choices}>
      {(data) => {
        const choice = data.choices.find((entry) => entry.id === id);
        if (!choice)
          return (
            <Page title="Decisão">
              <Empty>
                Esta decisão não está no projeto escolhido, ou não existe mais.
              </Empty>
            </Page>
          );
        return (
          <Page
            question
            eyebrow="Decidido por um agente"
            title={choice.question}
            lead={
              <>
                O agente escolheu <Time at={choice.at} /> e seguiu, porque não
                podia esperar.
              </>
            }
          >
            {choice.state === "pending" ? (
              <div className="actions">
                <KeepOrChange choice={choice} big />
              </div>
            ) : (
              <div className="done">
                <Group>
                  <Row
                    mark={
                      <Glyph
                        name={choice.state === "kept" ? "s-kept" : "s-edit"}
                      />
                    }
                    title={
                      REVIEWED[choice.state as keyof typeof REVIEWED] +
                      (choice.answer ? `: ${choice.answer}` : "")
                    }
                    text={choice.reviewedAt && <Time at={choice.reviewedAt} />}
                  />
                </Group>
              </div>
            )}
            <Section title="O que ele escolheu">
              <Group>
                <Row title={choice.chosen} text={choice.why} />
              </Group>
            </Section>
            {choice.alternatives.length > 0 && (
              <Section title="Alternativas">
                <Group>
                  {choice.alternatives.map((alternative) => (
                    <Row key={alternative} title={alternative} />
                  ))}
                </Group>
              </Section>
            )}
            <Section title="Dá para desfazer?">
              <Group>
                <Row
                  mark={
                    <svg className="i sec" aria-hidden="true">
                      <use href="#i-undo" />
                    </svg>
                  }
                  title={choice.undoable ? "Sim" : "Não sem perder algo"}
                  text={
                    <>
                      <b className="cl">Só o agente diz.</b>{" "}
                      {choice.changeEffect === "rework"
                        ? "Se você mudar agora, ele corrige a mesma entrega."
                        : "A entrega já foi integrada: mudar vira um novo trabalho."}
                    </>
                  }
                />
              </Group>
            </Section>
            <Section title="Trabalho">
              <Group>
                <Row
                  title={titles(choice.runId) ?? "Abrir o trabalho"}
                  href={runLink(choice.runId)}
                />
                {choice.resultRunId && (
                  <Row
                    title="O trabalho que aplica a sua mudança"
                    href={runLink(choice.resultRunId)}
                  />
                )}
              </Group>
            </Section>
            {route.query.get("change") && choice.state === "pending" && (
              <ChangeSheet
                choice={choice}
                onClose={() => setQuery(route, { change: "" })}
              />
            )}
          </Page>
        );
      }}
    </Loaded>
  );
}
