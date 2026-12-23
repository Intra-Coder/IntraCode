// Runs before the first paint, so that the page never flashes in another
// theme. A file of its own because the panel accepts no inline script.
(() => {
  const root = document.documentElement;
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const apply = () => {
    let choice = null;
    try {
      choice = localStorage.getItem("factory.theme");
    } catch {
      // Without storage, the device decides.
    }
    const theme = ["light", "dark", "comfort"].includes(choice)
      ? choice
      : dark.matches
        ? "dark"
        : "light";
    root.dataset.theme = theme;
    root.dataset.themeChoice = theme === choice ? choice : "auto";
    document.querySelector('meta[name="theme-color"]').content = {
      light: "#f2f2f7",
      dark: "#000000",
      comfort: "#e6e0d3",
    }[theme];
    dispatchEvent(new Event("factory-theme"));
  };
  if (/Mac|iPhone|iPad|iPod/.test(navigator.platform)) root.classList.add("sf");
  dark.addEventListener("change", apply);
  addEventListener("storage", apply);
  addEventListener("factory-theme-choice", apply);
  apply();
})();
