/**
 * Sets a new password for a user, from the terminal.
 *   npm run user:reset-password -- someone@example.com
 * The password is typed at a hidden prompt (never on the command line, so it
 * stays out of shell history). Clears any lockout and signs the user out.
 */
import { closeDb, getDb } from "../src/db";
import { AuthError } from "../src/lib/auth/errors";
import { getUserByEmail, setPassword } from "../src/lib/auth/users";

function askHidden(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    if (!stdin.isTTY) return reject(new Error("Run this in an interactive terminal."));
    process.stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          return resolve(value);
        }
        if (ch === "\u0003") {
          stdin.setRawMode(false);
          process.stdout.write("\n");
          process.exit(130); // Ctrl+C
        }
        if (ch === "\u007f" || ch === "\b") {
          if (value.length > 0) {
            value = [...value].slice(0, -1).join("");
            process.stdout.write("\b \b");
          }
        } else if (ch >= " ") {
          value += ch;
          process.stdout.write("*");
        }
      }
    };
    stdin.on("data", onData);
  });
}

async function main() {
  const email = process.argv[2];
  if (!email) {
    console.error("Usage: npm run user:reset-password -- <email>");
    process.exitCode = 1;
    return;
  }
  const db = getDb();
  const user = await getUserByEmail(db, email);
  if (!user) {
    console.error(`No user with email ${email}.`);
    process.exitCode = 1;
    return;
  }
  console.log(`Setting a new password for ${user.name} <${user.email}>.`);
  const first = await askHidden("New password: ");
  const second = await askHidden("Confirm password: ");
  if (first !== second) {
    console.error("The passwords do not match. Nothing changed.");
    process.exitCode = 1;
    return;
  }
  try {
    await setPassword(db, user.id, first);
  } catch (err) {
    if (err instanceof AuthError) {
      console.error(`${err.message} Nothing changed.`);
      process.exitCode = 1;
      return;
    }
    throw err;
  }
  console.log("Password updated. Any lockout is cleared and old sessions are signed out. You can sign in now.");
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(closeDb);
