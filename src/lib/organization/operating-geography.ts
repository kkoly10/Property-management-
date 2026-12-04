export const operatingGeography = {
  US: {
    label: "United States",
    locale: "en-US",
    currency: "USD",
    timeZones: ["America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles", "America/Anchorage", "Pacific/Honolulu"],
  },
  CA: {
    label: "Canada",
    locale: "en-CA",
    currency: "CAD",
    timeZones: ["America/Toronto", "America/Winnipeg", "America/Regina", "America/Edmonton", "America/Vancouver", "America/Halifax", "America/St_Johns"],
  },
  MX: {
    label: "Mexico",
    locale: "es-MX",
    currency: "MXN",
    timeZones: ["America/Mexico_City", "America/Cancun", "America/Chihuahua", "America/Mazatlan", "America/Tijuana"],
  },
} as const satisfies Record<string, { label: string; locale: string; currency: string; timeZones: readonly [string, ...string[]] }>;

type OperatingCountry = keyof typeof operatingGeography;

export function suggestedPropertyTimeZone(country: OperatingCountry, workspace?: { headquartersCountryCode?: OperatingCountry; defaultTimeZone?: string }) {
  return (workspace?.headquartersCountryCode === country ? workspace.defaultTimeZone : undefined)
    ?? operatingGeography[country].timeZones[0];
}
