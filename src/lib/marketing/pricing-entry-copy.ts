import type { AuthEntryLocale } from "@/lib/auth/entry-locale";

const english = {
  billingGroup: "Billing period",
  countryGroup: "Country price book",
  monthly: "Monthly",
  annual: "Annual",
  monthlyPrice: "/month",
  annualPrice: "/year",
  currencyNotice: (currency: string, country: string) => `Prices are shown in ${currency} from the ${country} price book.`,
  startFree: "Start free",
  startPlan: "Start with",
  landlordWorkflow: "See the landlord workflow",
  compare: "What each plan includes",
  compareScroll: "Scroll the table sideways to compare all four plans.",
  compareRegion: "Plan feature comparison, scrollable",
  compareCaption: "Feature comparison across the Free, Starter, Growth and Pro plans",
  capability: "Capability",
  contact: "Questions before you start? Email",
};

export const PRICING_ENTRY_COPY: Record<AuthEntryLocale, typeof english> = {
  "en-US": english,
  "es-MX": {
    billingGroup: "Periodo de facturación",
    countryGroup: "Lista de precios por país",
    monthly: "Mensual",
    annual: "Anual",
    monthlyPrice: "/ mes",
    annualPrice: "/ año",
    currencyNotice: (currency, country) => `Los precios se muestran en ${currency} según la lista de precios de ${country}.`,
    startFree: "Comenzar gratis",
    startPlan: "Comenzar con",
    landlordWorkflow: "Ver cómo funciona para arrendadores",
    compare: "Qué incluye cada plan",
    compareScroll: "Desplaza la tabla hacia los lados para comparar los cuatro planes.",
    compareRegion: "Comparación de funciones de los planes, con desplazamiento horizontal",
    compareCaption: "Comparación de funciones de los planes Free, Starter, Growth y Pro",
    capability: "Función",
    contact: "¿Tienes preguntas antes de empezar? Escribe a",
  },
};
