import { describe, expect, it } from "vitest";
import {
  email,
  newPassword,
  personName,
  registerSchema,
} from "../src/auth/validation";

const firstName = personName("First name");

describe("names", () => {
  it.each([
    ["Susmita"],
    ["Bhumireddy Susmita"],
    ["Mary-Jane"],
    ["O'Brien"],
    ["D’Souza"],
    ["J. R. R."],
    ["St. John"],
    ["Li"],
    ["A"],
    // Latin letters with accents, as many international applicants write their names.
    ["José"],
    ["Núñez"],
    ["Zoë"],
    ["Nguyễn Văn"],
    ["Łukasz"],
    ["Müller"],
    ["Ørsted"],
    ["Søren"],
    ["Çelik"],
    ["İbrahim"],
    ["François-Xavier"],
    ["D'Álvarez"],
    // The accent typed as a separate mark ("e" + "́"), as some keyboards do.
    ["Jose\u0301"],
  ])("accepts %s", (name) => {
    expect(firstName.safeParse(name).success).toBe(true);
  });

  it.each([
    ["<script>alert(1)</script>"],
    ["<b>Bold</b>"],
    ["Priya<img src=x onerror=alert(1)>"],
    ['"><svg onload=alert(1)>'],
    ["javascript:alert(1)"],
    ['=HYPERLINK("http://evil")'],
    ["+1234"],
    ["-Priya"],
    ["@Priya"],
    ["Priya123"],
    ["R2D2"],
    ["Priya 😀"],
    ["Priya_Sharma"],
    ["Priya/Sharma"],
    ["Priya&Co"],
    ["Priya;DROP TABLE"],
    ["Priya--Sharma"],
    ["Priya''"],
    ["'Priya"],
    ["Priya-"],
    ["..."],
    ["   "],
    [""],
    // Latin letters only: no other scripts.
    ["Анна"],
    ["Σοφία"],
    ["محمد"],
    ["דוד"],
    ["सुष्मिता"],
    ["ஸ்ரீ"],
    ["శ్రీనివాస్"],
    ["ശ്രീ"],
    ["王"],
    ["李小龙"],
    ["さくら"],
    ["김민준"],
    ["สมชาย"],
    ["Susmita सुष्मिता"],
    // Looks like "Anna", but the first letter is Cyrillic.
    ["\u0410nna"],
    // An accent mark on its own, or piled up on one letter.
    ["\u0301Jose"],
    ["Jose\u0301\u0301\u0301"],
    ["José123"],
  ])("rejects %s", (name) => {
    expect(firstName.safeParse(name).success).toBe(false);
  });

  it("tidies spaces", () => {
    expect(firstName.parse("  Mary    Ann  ")).toBe("Mary Ann");
  });

  it("allows 50 characters, not 51", () => {
    expect(firstName.safeParse("a".repeat(50)).success).toBe(true);
    const long = firstName.safeParse("a".repeat(51));
    expect(long.error?.issues[0].message).toBe(
      "First name must be 50 characters or fewer.",
    );
  });

  it("explains what is allowed", () => {
    expect(firstName.safeParse("<b>x</b>").error?.issues[0].message).toBe(
      "Use letters only (accents and - ' . allowed).",
    );
  });
});

describe("email", () => {
  it.each([
    ["priya@example.com"],
    ["priya.sharma+caapid@gmail.com"],
    ["p_sharma@university.ac.in"],
    ["dr.li@hospital.com.cn"],
    ["a@b.co"],
  ])("accepts %s", (value) => {
    expect(email.safeParse(value).success).toBe(true);
  });

  it.each([
    ["priya"],
    ["priya@"],
    ["@example.com"],
    ["priya@example"],
    ["priya@@example.com"],
    ["priya sharma@example.com"],
    ["priya@exam ple.com"],
    ["<script>@example.com"],
    ["priya..sharma@example.com"],
    ["priya@example..com"],
    [`${"a".repeat(65)}@example.com`],
    [`priya@${"a".repeat(250)}.com`],
  ])("rejects %s", (value) => {
    expect(email.safeParse(value).success).toBe(false);
  });

  it("trims and lower-cases", () => {
    expect(email.parse("  Priya@Example.COM ")).toBe("priya@example.com");
  });
});

describe("password", () => {
  it.each([
    ["dental2026"],
    ["Correct horse 9 battery"],
    ["пароль2026"],
    ["पासवर्ड2026"],
    ["密码密码密码12"],
    ["كلمةالسر٢٠٢٦"],
  ])("accepts %s", (value) => {
    expect(newPassword.safeParse(value).success).toBe(true);
  });

  it.each([
    ["short1", "Password must be at least 8 characters."],
    ["onlyletters", "Password must contain a number."],
    ["12345678", "Password must contain a letter."],
    ["Password1", "Too common. Pick a harder password."],
    [" dental2026", "Can't start or end with a space."],
    ["dental2026 ", "Can't start or end with a space."],
    [
      "dental\u00002026",
      "Password contains a character that can't be typed. Please retype it.",
    ],
    [`a1${"b".repeat(63)}`, "Password must be 64 characters or fewer."],
    [
      `1${"अ".repeat(30)}`,
      "Password is too long. Use fewer accented or non-Latin letters, or a shorter password.",
    ],
  ])("rejects %j", (value, message) => {
    const result = newPassword.safeParse(value);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.message)).toContain(message);
  });
});

describe("sign-up form", () => {
  const valid = {
    firstName: "Priya",
    lastName: "Sharma",
    email: "priya.sharma@example.com",
    phone: "+1 202 555 0123",
    password: "dental2026",
    confirmPassword: "dental2026",
    acceptTerms: "true",
  };

  it("accepts a complete form", () => {
    expect(registerSchema.safeParse(valid).success).toBe(true);
  });

  it("refuses a password containing the email name", () => {
    const result = registerSchema.safeParse({
      ...valid,
      password: "Priya.Sharma1",
      confirmPassword: "Priya.Sharma1",
    });
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({
        path: ["password"],
        message: "Can't include your email address.",
      }),
    );
  });

  it("refuses HTML in either name", () => {
    const result = registerSchema.safeParse({
      ...valid,
      firstName: "<script>alert(1)</script>",
      lastName: "<b>x</b>",
    });
    const paths = result.error?.issues.map((i) => i.path[0]);
    expect(paths).toEqual(expect.arrayContaining(["firstName", "lastName"]));
  });

  it("refuses mismatched passwords and unticked terms", () => {
    const result = registerSchema.safeParse({
      ...valid,
      confirmPassword: "dental2027",
      acceptTerms: undefined,
    });
    const paths = result.error?.issues.map((i) => i.path[0]);
    expect(paths).toEqual(
      expect.arrayContaining(["confirmPassword", "acceptTerms"]),
    );
  });

  it("refuses values that aren't text", () => {
    const result = registerSchema.safeParse({
      ...valid,
      firstName: ["Priya"],
      email: { $ne: "" },
      password: 12345678,
    });
    expect(result.success).toBe(false);
  });
});
