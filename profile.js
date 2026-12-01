export function cleanName(value) {
  if (typeof value !== 'string') return '';
  const name = value.trim().replace(/\s+/gu, ' ');
  return name.length <= 80 && !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(name) ? name : '';
}

export function profileName(user) {
  return cleanName(user?.user_metadata?.full_name) || cleanName(user?.user_metadata?.name);
}

export function nameInitials(name) {
  const words = cleanName(name).split(' ').filter(Boolean);
  if (!words.length) return '';
  const first = (word) => [...word][0].toLocaleUpperCase();
  return first(words[0]) + (words.length > 1 ? first(words.at(-1)) : '');
}

const greetingPeriods = [
  { hour: 5, name: 'morning' },
  { hour: 12, name: 'afternoon' },
  { hour: 17, name: 'evening' },
];

export function greeting(name, time = new Date()) {
  const first = cleanName(name).split(' ')[0];
  if (!first) return 'Welcome to PocketPilot';
  const localHour = time.getHours();
  const period = greetingPeriods.findLast(({ hour }) => hour <= localHour) ?? greetingPeriods.at(-1);
  return `Good ${period.name}, ${first}`;
}

export function nextGreetingBoundary(time) {
  const localHour = time.getHours();
  const next = greetingPeriods.find(({ hour }) => hour > localHour);
  const boundary = new Date(time);
  if (!next) boundary.setDate(boundary.getDate() + 1);
  boundary.setHours(next?.hour ?? greetingPeriods[0].hour, 0, 0, 0);
  return boundary;
}

export function signupProfile(name, password, confirmation) {
  const fullName = cleanName(name);
  if (!fullName) throw new Error('Enter your full name using 80 characters or fewer.');
  if (password.length < 8) throw new Error('Use at least eight password characters.');
  if (password !== confirmation) throw new Error('Passwords do not match.');
  return { full_name: fullName };
}

export const profileOfferKey = (id) => `pocketpilot_profile_offer_v1:${id}`;
