// node server/enroll.ts <name>: prints a one-time enrollment link, creating the account when the name is new.
// node server/enroll.ts: lists the accounts.
import { DB, enrollmentLink, ORIGIN, openDb } from "./auth.ts";

const db = openDb(DB);
// Joined: an unquoted "Mary Ann" must not make a link for Mary.
const name = process.argv.slice(2).join(" ").trim();

if (name) {
  const { created, link } = enrollmentLink(db, ORIGIN, name);
  console.log(`${created ? "Created" : "Found"} account "${name}".`);
  console.log(link);
  console.log("Valid 24 h, for one passkey. Registering it removes the account's old passkey and signs its devices out.");
} else {
  const day = (at: unknown) => (at ? new Date(at as number).toISOString().slice(0, 10) : "never");
  const users = db
    .prepare(
      `SELECT name, created_at, last_used_at, EXISTS (SELECT 1 FROM passkeys WHERE user_id = users.id) AS passkey
       FROM users ORDER BY name`,
    )
    .all();
  console.table(
    users.map((user) => ({
      name: user.name,
      created: day(user.created_at),
      passkey: user.passkey ? "yes" : "no",
      "last use": day(user.last_used_at),
    })),
  );
}
db.close();
