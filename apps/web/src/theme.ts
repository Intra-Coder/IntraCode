import { useSyncExternalStore } from "react";

export const THEMES = [
  {
    id: "auto",
    label: "Automático",
    about: "Claro ou escuro, conforme o aparelho",
  },
  { id: "light", label: "Claro", about: "Fundo claro e neutro" },
  { id: "dark", label: "Escuro", about: "Para ambientes com pouca luz" },
  {
    id: "comfort",
    label: "Conforto",
    about: "Tons quentes de papel, para muitas horas de leitura",
  },
] as const;
export type Theme = (typeof THEMES)[number]["id"];

const subscribe = (listener: () => void) => {
  addEventListener("factory-theme", listener);
  return () => removeEventListener("factory-theme", listener);
};

/** The choice of this device. `/assets/theme.js` applies it. */
export const useTheme = () =>
  useSyncExternalStore(
    subscribe,
    () => (document.documentElement.dataset.themeChoice ?? "auto") as Theme,
  );

export function setTheme(theme: Theme) {
  localStorage.setItem("factory.theme", theme);
  dispatchEvent(new Event("factory-theme-choice"));
}
