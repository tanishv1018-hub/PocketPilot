export const defaultAppearance = Object.freeze({
  accent: 'violet',
  fontSize: 'standard',
  density: 'comfortable',
});

const choices = {
  accent: ['violet', 'blue', 'teal', 'rose'],
  fontSize: ['standard', 'large', 'extra-large'],
  density: ['comfortable', 'compact'],
};

export function normaliseAppearance(value) {
  return Object.fromEntries(Object.entries(choices).map(([key, options]) => [
    key, options.includes(value?.[key]) ? value[key] : defaultAppearance[key],
  ]));
}
