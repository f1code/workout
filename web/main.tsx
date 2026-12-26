import "./style.css";
import { createRoot } from "react-dom/client";
import { ReloadButton } from "./ReloadButton.tsx";
import { Gate } from "./SignIn.tsx";
import { openDb, readAll } from "./store.ts";

const root = createRoot(document.getElementById("root")!);
try {
  const db = await openDb();
  root.render(<Gate db={db} initialDocs={await readAll(db)} />);
} catch (error) {
  root.render(
    <main>
      <h1>Cannot open local data</h1>
      <p role="alert">Reload the app. ({(error as Error).message})</p>
      <div className="actions">
        <ReloadButton />
      </div>
    </main>,
  );
}

if (import.meta.env.PROD) void navigator.serviceWorker?.register("/sw.js");
