/**
 * Reads what a school asks for from its published requirement text (the dataset columns), so
 * readiness can be judged per school. Every parser is forgiving: when the text does not say,
 * the requirement is treated as unknown rather than guessed.
 */
/** Credential evaluation services tracked in the profile. */
export type Evaluator = "ECE" | "WES";

const UNAVAILABLE = /^\s*(not (published|found|stated)|-?\s*$)/i;

/** True when the school does not publish this requirement. */
export function isUnpublished(text: string): boolean {
  return !text || UNAVAILABLE.test(text);
}

export type ToeflRequirement = {
  published: boolean;
  /** Minimum TOEFL iBT total (0-120), when stated. */
  minIbt: number | null;
  /** Minimum on the new 1-6 band scale, when stated. */
  minBand: number | null;
  /**
   * The score is a preferred or competitive level, not a hard minimum ("5 or higher preferred
   * (lower scores considered)", "95+ seriously considered"); lower scores can still be accepted.
   */
  preferred: boolean;
};

/**
 * "90 iBT minimum" -> { minIbt: 90 }; "4.5 overall minimum, new format only" -> { minBand: 4.5 };
 * "iBT: 5 (new scale) or 100 (previous scale)" -> both; "No fixed minimum" -> neither.
 */
export function toeflRequirement(text: string): ToeflRequirement {
  if (isUnpublished(text)) {
    return { published: false, minIbt: null, minBand: null, preferred: false };
  }
  // "No fixed minimum, judged competitively; accepted applicants average 100": no minimum.
  if (/no fixed minimum/i.test(text)) {
    return { published: true, minIbt: null, minBand: null, preferred: false };
  }
  // iBT totals are whole numbers from 60 to 120 (years such as 2026 and small counts are ignored).
  const ibt = [...text.matchAll(/(?<![\d.])(\d{2,3})(?![\d.])/g)]
    .map((m) => Number(m[1]))
    .find((n) => n >= 60 && n <= 120);
  // New band scores (1-6), most specific first: "5 overall" (not a per-section score),
  // a decimal ("4.5"), "5 (new scale)", then "5 or higher".
  const bandMatch =
    /(?<![\d.])([1-6](?:\.\d)?)\s+overall/i.exec(text) ??
    /(?<![\d.])([1-6]\.\d)(?!\d)/.exec(text) ??
    /(?<![\d.])([1-6])\s*\((?:on the )?new\b/i.exec(text) ??
    /(?<![\d.])([1-6])\s+or (?:higher|above)/i.exec(text);
  return {
    published: true,
    minIbt: ibt ?? null,
    minBand: bandMatch ? Number(bandMatch[1]) : null,
    preferred:
      /\b(preferred|recommended|competitive|seriously considered)\b/i.test(
        text,
      ) && !/\bminimum\b/i.test(text),
  };
}

export type CredentialRequirement = {
  published: boolean;
  /** Evaluation services the school accepts, or "any" when it does not limit them. */
  accepts: Evaluator[] | "any";
  /** Minimum U.S. GPA from the evaluation, when stated. */
  minGpa: number | null;
};

/**
 * "ECE course-by-course only (WES not accepted)" -> ECE; "ECE or WES" -> both;
 * "NACES-approved" -> any (ECE and WES are NACES members); "Minimum GPA of 2.50" -> 2.5.
 */
export function credentialRequirement(text: string): CredentialRequirement {
  if (isUnpublished(text)) {
    return { published: false, accepts: "any", minGpa: null };
  }
  const gpa =
    /GPA[^0-9;]{0,25}(\d\.\d{1,2})/i.exec(text) ??
    /(\d\.\d{1,2})\s*(?:GPA|or higher|minimum)/i.exec(text);
  const minGpa = gpa ? Number(gpa[1]) : null;

  let accepts: Evaluator[] | "any";
  if (/NACES/i.test(text)) accepts = "any";
  else {
    const ece = /\bECE\b/.test(text);
    const wes = /\bWES\b/.test(text) && !/WES (is )?not accepted/i.test(text);
    if (ece && wes) accepts = ["ECE", "WES"];
    else if (ece) accepts = ["ECE"];
    else if (wes) accepts = ["WES"];
    else accepts = "any";
  }
  return { published: true, accepts, minGpa };
}

/** Typical number of recommendation letters when a school does not say. */
export const DEFAULT_LETTERS = 3;

/** "3: your dental school dean and two faculty" -> 3; "Two letters" -> 2; otherwise 3. */
export function lettersRequired(text: string): number {
  if (isUnpublished(text)) return DEFAULT_LETTERS;
  const words: Record<string, number> = {
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
  };
  const digit = /^\s*(\d)\b/.exec(text) ?? /\b(\d)\s+letters?\b/i.exec(text);
  if (digit) return Math.min(Math.max(Number(digit[1]), 1), 6);
  const word = /\b(one|two|three|four|five)\b(?=[^;]*letter)/i.exec(text);
  return word ? words[word[1].toLowerCase()] : DEFAULT_LETTERS;
}

export type BoardRequirement = {
  published: boolean;
  /** The school requires the DAT (one school in the dataset does). */
  requiresDat: boolean;
  /** The older NBDE Part I and II is accepted in place of the INBDE. */
  acceptsNbde: boolean;
};

/** "NBDE Part I and II, or INBDE" -> NBDE accepted; "DAT required (not waived)…" -> DAT. */
export function boardRequirement(text: string): BoardRequirement {
  if (isUnpublished(text)) {
    return { published: false, requiresDat: false, acceptsNbde: true };
  }
  return {
    published: true,
    requiresDat: /\bDAT required\b/i.test(text),
    acceptsNbde: /(?<!I)NBDE/.test(text),
  };
}
