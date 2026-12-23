import type { ComponentType } from "react";
import type { IconName } from "./icons";
import { Accounts } from "./pages/accounts";
import { Appearance } from "./pages/appearance";
import { Ask } from "./pages/ask";
import { Ci } from "./pages/ci";
import { Costs } from "./pages/costs";
import { Decisions } from "./pages/decisions";
import { Fleet } from "./pages/fleet";
import { Integrations } from "./pages/integrations";
import { WorkMap } from "./pages/map";
import { Overview } from "./pages/overview";
import { Planning } from "./pages/planning";
import { Projects } from "./pages/projects";
import { Qa } from "./pages/qa";
import { Rules } from "./pages/rules";
import { RunPage } from "./pages/run";
import { FactorySettings } from "./pages/settings";
import { Variables } from "./pages/variables";
import { VaultPage } from "./pages/vault";
import { Work } from "./pages/work";

interface Screen {
  id: string;
  label: string;
  icon: IconName;
  tone: string;
  component: ComponentType;
}
const screen = (
  id: string,
  label: string,
  icon: IconName,
  tone: string,
  component: ComponentType,
): Screen => ({ id, label, icon, tone, component });

export const GROUPS: { title: string; screens: Screen[] }[] = [
  {
    title: "Dia a dia",
    screens: [
      screen("overview", "Resumo", "i-house", "slate", Overview),
      screen("decisions", "Decisões", "i-decide", "", Decisions),
      screen("work", "Trabalhos", "i-tray", "indigo", Work),
    ],
  },
  {
    title: "Acompanhar",
    screens: [
      screen("map", "Mapa", "i-map", "teal", WorkMap),
      screen("ci", "Esteira de testes", "i-tests", "green", Ci),
      screen("qa", "QA", "i-qa", "orange", Qa),
    ],
  },
  {
    title: "Pedir e planejar",
    screens: [
      screen("ask", "Pedir algo", "i-plus", "green", Ask),
      screen("planning", "Planejar", "i-list", "orange", Planning),
    ],
  },
  {
    title: "Recursos",
    screens: [
      screen("costs", "Custos", "i-cost", "sand", Costs),
      screen("fleet", "Máquinas", "i-desk", "slate", Fleet),
    ],
  },
  {
    title: "Projeto",
    screens: [
      screen("projects", "Projetos", "i-folder", "sand", Projects),
      screen("rules", "Regras", "i-rules", "gray", Rules),
      screen("variables", "Variáveis", "i-vars", "teal", Variables),
      screen("accounts", "Contas de teste", "i-user", "indigo", Accounts),
    ],
  },
  {
    title: "IntraCode",
    screens: [
      screen("vault", "Cofre", "i-key", "gray", VaultPage),
      screen("integrations", "Integrações", "i-plug", "indigo", Integrations),
      screen("settings", "Ajustes", "i-gear", "slate", FactorySettings),
      screen("appearance", "Aparência", "i-theme", "", Appearance),
    ],
  },
];
export const SCREENS = GROUPS.flatMap(({ screens }) => screens);

/** Screens that open from another one; the menu marks where they belong. */
export const DETAILS: Record<string, string> = {
  runs: "work",
  choices: "decisions",
};
export { RunPage };
