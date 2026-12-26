/**
 * The body of Settings' Sign Out confirm.
 *
 * There is no password: after signing out, the only way back to this family's
 * exposure log on this device is Join Family with its invite code, and no
 * other screen shows that code. Join also rejects the name the parent signed
 * in with ("Name Already Taken"), so they must join under a different one. A
 * bare "Are you sure?" hid all of that (critique-2026-12-25 #1).
 *
 * `inviteCode` is null when the family row could not be read; the warning
 * still shows, without a code.
 */
export function describeSignOut(inviteCode: string | null): string {
  const intro =
    'Nothing is deleted, but there is no password. To get back to this family\'s log on this device, ' +
    'choose Join Family, enter the invite code and use a different name.';
  if (inviteCode) {
    return `${intro}\n\nInvite code: ${inviteCode}\n\nWrite it down before you sign out.`;
  }
  return `${intro}\n\nThe invite code could not be loaded. Cancel and try again to see it.`;
}
