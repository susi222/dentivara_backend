/**
 * Creates the super admin account from the terminal. Super admins (and admins) are separate
 * from applicant accounts and can't sign up on the website:
 *
 *   npm run admin:create -- you@example.com "First" "Last"
 *
 * or, with SUPER_ADMIN_EMAIL, SUPER_ADMIN_FIRST_NAME, SUPER_ADMIN_LAST_NAME and
 * SUPER_ADMIN_PASSWORD in backend/.env.local (never in a committed file):
 *
 *   npm run admin:create
 *
 * You are asked for the password twice; each character shows as "*". The super admin then
 * signs in on the login page (/login) and adds admins from the Admins page.
 */
import { createInterface } from "node:readline";
import { hashPassword } from "../auth/password.js";
import { PASSWORD_RULES, personName } from "../auth/validation.js";
import { getPrisma } from "../db.js";

const ENTER = ["\r", "\n"];
const CTRL_C = "\u0003";
const BACKSPACE = ["\u007f", "\b"];

/**
 * Asks for a password. Each character shows as "*", so you can see it's being typed but not
 * what. Backspace deletes; Ctrl+C cancels.
 */
function askHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stdout.write(question);
    // Not a terminal (e.g. piped input): read a plain line.
    if (!stdin.isTTY) {
      const rl = createInterface({ input: stdin });
      rl.once("line", (line) => {
        rl.close();
        resolve(line);
      });
      return;
    }
    let input = "";
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (ENTER.includes(char)) {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          resolve(input);
          return;
        }
        if (char === CTRL_C) {
          process.stdout.write("\nCancelled.\n");
          process.exit(130);
        }
        if (BACKSPACE.includes(char)) {
          if (input.length > 0) {
            input = input.slice(0, -1);
            process.stdout.write("\b \b");
          }
          continue;
        }
        input += char;
        process.stdout.write("*");
      }
    };
    stdin.on("data", onData);
  });
}

async function main() {
  const args = process.argv.slice(2);
  const rawEmail = args[0] ?? process.env.SUPER_ADMIN_EMAIL;
  const rawFirstName = args[1] ?? process.env.SUPER_ADMIN_FIRST_NAME;
  const rawLastName = args[2] ?? process.env.SUPER_ADMIN_LAST_NAME;
  const email = (rawEmail ?? "").trim().toLowerCase();
  if (!email.includes("@") || !rawFirstName || !rawLastName) {
    console.error(
      'Usage: npm run admin:create -- <email> "<first name>" "<last name>"',
    );
    process.exit(1);
  }
  // The same name rules as the website.
  const first = personName("First name").safeParse(rawFirstName);
  const last = personName("Last name").safeParse(rawLastName);
  const nameError = first.error?.issues[0] ?? last.error?.issues[0];
  if (!first.success || !last.success) {
    console.error(`Name: ${nameError?.message}`);
    process.exit(1);
  }
  const firstName = first.data;
  const lastName = last.data;

  const prisma = getPrisma();
  const existing = await prisma.user.findUnique({
    where: { email },
    select: { role: true },
  });
  if (existing) {
    console.error(
      existing.role === "user"
        ? `${email} is already an applicant account. Use a different email for the super admin.`
        : `${email} is already a ${existing.role} account.`,
    );
    process.exit(1);
  }

  console.log(`Creating the super admin account for ${email}.`);
  console.log("Password: at least 8 characters, with a letter and a number.");
  const password =
    process.env.SUPER_ADMIN_PASSWORD ?? (await askHidden("Password: "));
  const failed = PASSWORD_RULES.filter((rule) => !rule.test(password));
  if (failed.length || password.length > 72) {
    console.error(
      failed.map((rule) => rule.message).join(" ") ||
        "Password must be 72 characters or fewer.",
    );
    process.exit(1);
  }
  if (!process.env.SUPER_ADMIN_PASSWORD) {
    const again = await askHidden("Type the password again: ");
    if (again !== password) {
      console.error("Passwords do not match.");
      process.exit(1);
    }
  }

  await prisma.user.create({
    data: {
      email,
      firstName,
      lastName,
      passwordHash: await hashPassword(password),
      role: "super_admin",
    },
  });
  console.log(
    `Super admin created: ${email}. Sign in at /login and add admins from the Admins page.`,
  );
  await prisma.$disconnect();
}

void main();
