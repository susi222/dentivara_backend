/**
 * The abbreviations each school is commonly known by, keyed by slug (see slugify in dataset.ts).
 * The first one is shown on the school's badge; all of them are matched by the school search,
 * so "UCSF", "NYU" or "HSDM" find the school even though its name is spelled out.
 *
 * Every school in prisma/data/dental_schools.csv needs an entry (tests/dataset.test.ts checks
 * this). Add one here when a school is added to the CSV, then run `npm run pipeline:load`.
 */
export const SCHOOL_ABBREVIATIONS: Record<string, readonly string[]> = {
  "university-of-alabama-at-birmingham-school-of-dentistry": ["UAB", "UABSOD"],
  "herman-ostrow-school-of-dentistry-of-usc": ["USC", "Ostrow"],
  "loma-linda-university-school-of-dentistry": ["LLU", "LLUSD"],
  "university-of-california-los-angeles-school-of-dentistry": ["UCLA"],
  "university-of-california-san-francisco-school-of-dentistry": ["UCSF"],
  "university-of-the-pacific-arthur-a-dugoni-school-of-dentistry": [
    "UOP",
    "Dugoni",
  ],
  "western-university-health-sciences-college-of-dental-medicine": [
    "WUHS",
    "WesternU",
  ],
  "university-of-colorado-school-of-dental-medicine": [
    "CU",
    "CU Anschutz",
    "CU SDM",
  ],
  "howard-university-college-of-dentistry": ["HU", "HUCD"],
  "nova-southeastern-university-college-of-dental-medicine": ["NSU", "NSU CDM"],
  "university-of-florida-college-of-dentistry": ["UF", "UFCD"],
  "southern-illinois-university-school-of-dental-medicine": [
    "SIU",
    "SIUE",
    "SIU SDM",
  ],
  "university-of-illinois-chicago-college-of-dentistry": ["UIC", "UIC COD"],
  "indiana-university-school-of-dentistry": ["IU", "IUSD"],
  "the-university-of-iowa-college-of-dentistry-and-dental-clinics": [
    "UI",
    "UIowa",
  ],
  "university-of-louisville-school-of-dentistry": ["UofL", "ULSD"],
  "louisiana-state-university-school-of-dentistry": ["LSU", "LSUSD", "LSUHSC"],
  "university-of-new-england-college-of-dental-medicine": ["UNE", "UNE CDM"],
  "boston-university-henry-m-goldman-school-of-dental-medicine": [
    "BU",
    "BUGSDM",
    "Goldman",
  ],
  "harvard-school-of-dental-medicine": ["HSDM", "Harvard Dental"],
  "tufts-university-school-of-dental-medicine": ["TUSDM", "Tufts Dental"],
  "university-of-michigan-school-of-dentistry": ["UM", "UMich", "U-M"],
  "university-of-minnesota-school-of-dentistry": ["UMN"],
  "a-t-still-missouri-school-of-dentistry-and-oral-health": [
    "ATSU",
    "MOSDOH",
    "ATSU-MOSDOH",
  ],
  "university-of-missouri-kansas-city-school-of-dentistry": ["UMKC"],
  "university-of-nebraska-medical-center-college-of-dentistry": ["UNMC"],
  "university-of-nevada-las-vegas-school-of-dental-medicine": [
    "UNLV",
    "UNLV SDM",
  ],
  "rutgers-school-of-dental-medicine": ["RSDM", "RU"],
  "columbia-university-college-of-dental-medicine": [
    "CDM",
    "Columbia CDM",
    "CUCDM",
  ],
  "new-york-university-college-of-dentistry": [
    "NYU",
    "NYUCD",
    "NYU Dentistry",
  ],
  "touro-college-of-dental-medicine-at-new-york-medical-college": [
    "TCDM",
    "Touro",
  ],
  "university-at-buffalo-school-of-dental-medicine": [
    "UB",
    "UBSDM",
    "SUNY Buffalo",
  ],
  "university-of-north-carolina-at-chapel-hill-adams-school-of-dentistry": [
    "UNC",
    "UNC Adams",
  ],
  "the-ohio-state-university-college-of-dentistry": ["OSU", "Ohio State"],
  "university-of-oklahoma-college-of-dentistry": ["OU", "OUCOD", "OUHSC"],
  "the-maurice-h-kornberg-school-of-dentistry-temple-university": [
    "TU",
    "Temple",
    "Kornberg",
  ],
  "university-of-pennsylvania-school-of-dental-medicine": [
    "Penn",
    "UPenn",
    "Penn Dental",
  ],
  "university-of-pittsburgh-school-of-dental-medicine": [
    "Pitt",
    "UPitt",
    "Pitt Dental",
  ],
  "ponce-health-sciences-university": ["PHSU"],
  "meharry-medical-college-school-of-dentistry": ["MMC", "Meharry"],
  "the-university-of-texas-at-san-antonio": [
    "UTSA",
    "UT Health SA",
    "UTHSCSA",
    "UT San Antonio",
  ],
  "uthealth-houston-school-of-dentistry": ["UTSD", "UTHealth", "UTHSC"],
  "virginia-commonwealth-university-school-of-dentistry": ["VCU", "VCUSOD"],
  "university-of-washington-school-of-dentistry": ["UW", "UW Dentistry"],
  "marquette-university-school-of-dentistry": ["MU", "MUSOD"],
};

/** The separator between abbreviations in the database column. */
export const ABBREVIATION_SEPARATOR = "; ";

/** A school's abbreviations as stored in the database ("UB; UBSDM; SUNY Buffalo"), or "". */
export function abbreviationsFor(slug: string): string {
  return (SCHOOL_ABBREVIATIONS[slug] ?? []).join(ABBREVIATION_SEPARATOR);
}
