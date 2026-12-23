import { setTheme, THEMES, useTheme } from "../theme";
import { Page } from "../ui";

/** Each option is a small picture of the panel in that theme. */
export function ThemePicker() {
  const theme = useTheme();
  return (
    <div className="themes" role="group" aria-label="Aparência">
      {THEMES.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          aria-pressed={id === theme}
          onClick={() => setTheme(id)}
        >
          <span className="swatch" data-swatch={id} aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span>{label}</span>
        </button>
      ))}
    </div>
  );
}

export function Appearance() {
  const chosen = useTheme();
  const theme = THEMES.find(({ id }) => id === chosen)!;
  return (
    <Page
      title="Aparência"
      lead="Vale só neste aparelho, e também na tela de entrada."
    >
      <div className="card themes-card">
        <ThemePicker />
      </div>
      <p className="foot">
        <b className="cl">{theme.label}.</b> {theme.about}.
      </p>
    </Page>
  );
}
