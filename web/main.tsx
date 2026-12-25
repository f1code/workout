import { createRoot } from "react-dom/client";
import { PATTERNS } from "../core/schema.ts";

createRoot(document.getElementById("root")!).render(
  <main>
    <h1>Workout</h1>
    <ul>
      {PATTERNS.map((pattern) => (
        <li key={pattern}>{pattern}</li>
      ))}
    </ul>
  </main>,
);
