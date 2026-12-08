/**
 * Schools whose website rules forbid automated tools (bots, scrapers), found in the manual
 * terms check (see "DentiVara: Legal, Privacy and Data-Use Guide"). The page checker never
 * reads these sites: their pages are listed for a person to check in a browser instead.
 *
 * Keyed by school slug. Add a school here as soon as its terms are found to forbid automated
 * access, with where the rule is and when it was checked. robots.txt is followed separately
 * for every site (see robots.ts).
 */
export const NO_AUTOMATED_ACCESS: Record<string, string> = {
  "howard-university-college-of-dentistry":
    "Howard's website terms prohibit robots and automated tools (checked Dec 2026)",
  "ponce-health-sciences-university":
    "Ponce's website terms prohibit automated access (checked Dec 2026)",
  "meharry-medical-college-school-of-dentistry":
    "Meharry's robots.txt blocks all but a few named search engines (checked Dec 2026)",
  "nova-southeastern-university-college-of-dental-medicine":
    "Nova Southeastern's university site rules ban scraping (sites.nova.edu, checked Dec 2026)",
};
