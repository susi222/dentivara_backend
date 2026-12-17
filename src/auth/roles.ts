import type { Role } from "../generated/prisma/client.js";

/**
 * Accounts listed on the admin Users page: applicants and instructors. Staff (admins and super
 * admins) are listed on the Admins page instead.
 */
export const PEOPLE_ROLES = [
  "user",
  "doctor_instructor",
  "general_instructor",
] as const satisfies readonly Role[];
export type PersonRole = (typeof PEOPLE_ROLES)[number];

/** The roles a super admin can give an account with the role dropdown. */
export const ASSIGNABLE_ROLES = [
  "user",
  "admin",
  "doctor_instructor",
  "general_instructor",
] as const satisfies readonly Role[];
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

/** How each role is named on screen and in the activity log. */
export const ROLE_NAMES: Record<Role, string> = {
  user: "User",
  admin: "Admin",
  super_admin: "Super admin",
  doctor_instructor: "Doctor instructor",
  general_instructor: "General instructor",
};

/** An applicant or instructor (listed on the Users page), not staff. */
export function isPerson(role: Role | null | undefined): role is PersonRole {
  return (PEOPLE_ROLES as readonly string[]).includes(role ?? "");
}
