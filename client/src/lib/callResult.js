// The Call Result the softphone writes when a call ends (agents don't pick it).
// The phone only reports ringing / answered / ended, so a hang-up on the handset
// counts as the contact's.
export function callResultFor({ answered, rang, agentHungUp }) {
  if (answered) return agentHungUp ? 'Talked - Hang_up_by_Agent' : 'Talked - Hang_up_by_Contact';
  return rang ? 'Contact_Unanswered - No_Answer' : 'Contact_Unanswered - No_RingBack_Tone';
}

// A promise to pay: "PTP", or "... Promise to Pay" but not "No Promise to Pay".
const isPtp = (s) => /\bptp\b/i.test(s) || (/promise\s*to\s*pay/i.test(s) && !/\bno\s+promise/i.test(s));
export const PTP_FILL = '#ffff00';

// The end-of-call form marks the row yellow when every field is filled and the
// Call Disposition and Party columns both say PTP. valueOf(field) -> typed value.
export function isCompletePtp(fields, valueOf) {
  if (!fields.length || fields.some((f) => !String(valueOf(f) || '').trim())) return false;
  const values = (re) => fields.filter((f) => re.test(f.header)).map(valueOf);
  const dispo = values(/disposition/i);
  const party = values(/party/i);
  return dispo.length > 0 && party.length > 0 && dispo.every(isPtp) && party.every(isPtp);
}
