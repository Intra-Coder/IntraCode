import { useState } from "react";
import { signIn, useSignedOut } from "./api";
import { Icon, IconSheet } from "./icons";
import { useLiveRefresh } from "./live";
import { OperationProvider } from "./operations";
import { ThemePicker } from "./pages/appearance";
import { Shell } from "./shell";
import { Button, Field } from "./ui";

function SignIn() {
  const [token, setToken] = useState("");
  return (
    <main className="sign-in">
      <IconSheet />
      <form
        onSubmit={(event) => {
          event.preventDefault();
          signIn(token.trim());
        }}
      >
        <span className="app-mark" aria-hidden="true">
          <Icon name="i-box" />
        </span>
        <h1>IntraCode</h1>
        <p className="lead">Entre com o seu token de operador.</p>
        <Field
          label="Token de operador"
          value={token}
          onChange={setToken}
          secret
          required
          autoFocus
          hint={
            <>
              Ele fica só nesta aba. Para criar um, rode no servidor:{" "}
              <code>bun run access issue --operator ID --surface web</code>
            </>
          }
        />
        <Button tone="fill" big type="submit">
          Entrar
        </Button>
      </form>
      <ThemePicker />
    </main>
  );
}

export function App() {
  const signedOut = useSignedOut();
  useLiveRefresh(!signedOut);
  if (signedOut) return <SignIn />;
  return (
    <OperationProvider>
      <Shell />
    </OperationProvider>
  );
}
