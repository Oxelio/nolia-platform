const translations = {
  title: ["Account and notifications", "Compte et notifications"],
  account: ["Account summary", "Résumé du compte"],
  loadAccount: ["Show account summary", "Afficher le résumé du compte"],
  identifier: ["Account", "Compte"],
  verification: ["Email verification", "Vérification de l’adresse e-mail"],
  verified: ["Verified", "Vérifiée"],
  unverified: ["Unverified", "Non vérifiée"],
  creationDate: ["Created on", "Date de création"],
  preferences: [
    "Optional notification preferences",
    "Préférences de notification facultatives",
  ],
  readPreferences: [
    "Read current preferences",
    "Lire les préférences actuelles",
  ],
  delivery: [
    "Delivery depends on configured destinations, providers and eligibility. Mandatory security notifications remain governed by their existing policy.",
    "La livraison dépend des destinations, des fournisseurs configurés et de l’éligibilité. Les notifications de sécurité obligatoires restent régies par leur politique.",
  ],
  readonly: [
    "These preferences are read-only with the current connection.",
    "Ces préférences sont en lecture seule avec la connexion actuelle.",
  ],
  email: ["Email", "E-mail"],
  slack: ["Slack", "Slack"],
  sms: ["SMS", "SMS"],
  enabled: ["Enabled", "Activé"],
  disabled: ["Disabled", "Désactivé"],
  enable: ["Enable", "Activer"],
  disable: ["Disable", "Désactiver"],
  connecting: ["Connecting to the host…", "Connexion à l’hôte…"],
  busy: ["Waiting for the operation…", "Opération en cours…"],
  saved: [
    "Preference change confirmed.",
    "Modification de la préférence confirmée.",
  ],
  refreshed: [
    "Current preferences retrieved.",
    "Préférences actuelles récupérées.",
  ],
  authentication: [
    "Reconnect the application to continue.",
    "Reconnectez l’application pour continuer.",
  ],
  permission: [
    "The current connection does not allow this operation.",
    "La connexion actuelle ne permet pas cette opération.",
  ],
  channel: [
    "This notification channel is not supported.",
    "Ce canal de notification n’est pas pris en charge.",
  ],
  unavailable: [
    "The operation is temporarily unavailable.",
    "L’opération est temporairement indisponible.",
  ],
  unconfirmed: [
    "The outcome of the change is unknown. Read the current preferences to check the resulting state.",
    "Le résultat de la modification est inconnu. Lisez les préférences actuelles pour vérifier leur état.",
  ],
} as const satisfies Record<string, readonly [en: string, fr: string]>;

type MessageKey = keyof typeof translations;

function messagesAt(index: 0 | 1): Record<MessageKey, string> {
  return Object.fromEntries(
    Object.entries(translations).map(([key, pair]) => [key, pair[index]]),
  ) as Record<MessageKey, string>;
}

export function viewLanguage(locale?: string): keyof typeof messages {
  return locale?.toLowerCase().split("-")[0] === "en" ? "en" : "fr";
}

export const messages = { en: messagesAt(0), fr: messagesAt(1) };
