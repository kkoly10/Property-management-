export type OwnerApprovalLimitLocale = "en-US" | "es-MX";

export const OWNER_APPROVAL_LIMIT_COPY = {
  "en-US": {
    back: "Back to settings", settings: "Settings", heading: "Repair approvals",
    lead: "Choose when an owner must approve a repair before the work goes ahead.",
    cardTitle: "Owner approval limit",
    rules: [
      "A work order whose estimate is above this amount waits for the owner's approval before work starts.",
      "If the final cost comes in above it, the work order waits for the owner before it is marked complete.",
      "Owners approving a repair at or above it must use two-step verification.",
    ],
    applies: "It applies to every property in this workspace. You can still ask an owner to approve any single work order.",
    label: (currency: string) => `Limit (${currency})`, placeholder: "No limit",
    preview: (amount: string) => `Repairs over ${amount} go to the owner first.`,
    noLimit: "No limit: owners are asked only when you choose to ask them.",
    invalid: "Enter an amount such as 500 or 1,250.50, or leave it empty for no limit.",
    save: "Save limit", saved: "Saved.", notSaved: "Not saved", failed: "The approval limit could not be saved. Try again.",
    readOnly: "Only workspace admins can change this.", unavailable: "The approval limit could not be loaded.",
    denied: "You don't have access to this setting.",
  },
  "es-MX": {
    back: "Volver a configuración", settings: "Configuración", heading: "Aprobación de reparaciones",
    lead: "Elige cuándo un propietario debe aprobar una reparación antes de hacer el trabajo.",
    cardTitle: "Límite de aprobación del propietario",
    rules: [
      "Una orden de trabajo con un presupuesto mayor a este monto espera la aprobación del propietario antes de empezar.",
      "Si el costo final es mayor, la orden espera al propietario antes de marcarse como terminada.",
      "Los propietarios que aprueban una reparación de este monto o más deben usar la verificación en dos pasos.",
    ],
    applies: "Se aplica a todas las propiedades de este espacio de trabajo. Aún puedes pedir la aprobación del propietario para cualquier orden.",
    label: (currency: string) => `Límite (${currency})`, placeholder: "Sin límite",
    preview: (amount: string) => `Las reparaciones de más de ${amount} pasan primero por el propietario.`,
    noLimit: "Sin límite: solo se pregunta al propietario cuando tú lo decides.",
    invalid: "Escribe un monto como 500 o 1,250.50, o déjalo vacío para no tener límite.",
    save: "Guardar límite", saved: "Guardado.", notSaved: "No se guardó", failed: "No se pudo guardar el límite. Inténtalo de nuevo.",
    readOnly: "Solo los administradores del espacio de trabajo pueden cambiarlo.", unavailable: "No se pudo cargar el límite de aprobación.",
    denied: "No tienes acceso a esta configuración.",
  },
} satisfies Record<OwnerApprovalLimitLocale, Record<string, unknown>>;
