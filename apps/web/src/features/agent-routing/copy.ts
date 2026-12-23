/** Bilingual copy uses the same keyed FR/EN pairs as the ordinary shell. */
export const routerCopy = {
  title: ["Routeur IA", "AI Router"],
  intro: [
    "Décrivez votre besoin. Cette page vous conseille dans cet onglet : elle ne transmet rien et ne démarre aucun agent.",
    "Describe your task. Advice stays in this tab: nothing is sent and no agent is started.",
  ],
  identityUnavailable: [
    "L’identité n’a pas pu être confirmée. L’éditeur reste fermé.",
    "Your identity could not be confirmed. The editor remains closed.",
  ],
  editor: ["Votre demande originale", "Your original request"],
  interpretation: ["Indication d’intention", "Intent hint"],
  brief: [
    "Texte choisi pour préciser l’intention",
    "Selected text for the intent hint",
  ],
  interpret: ["Interpréter ce texte", "Interpret selected text"],
  cancelInterpretation: ["Annuler l’interprétation", "Cancel interpretation"],
  interpretationUnavailable: [
    "Interprétation indisponible. Vous pouvez utiliser les questions privées.",
    "Interpretation unavailable. You can still use the private questions.",
  ],
  interpretationCancelled: [
    "Interprétation annulée. Les questions privées restent disponibles.",
    "Interpretation cancelled. Private questions remain available.",
  ],
  details: ["Détails de la tâche", "Task details"],
  assess: ["Évaluer la demande", "Assess this request"],
  result: ["Conseil", "Advice"],
  withdrawn: [
    "Le texte ou les réponses ont changé. Vérifiez les détails, puis relancez l’évaluation.",
    "The request or answers changed. Check the details and assess again.",
  ],
  expired: [
    "Le conseil n’est plus actuel. Relancez l’évaluation.",
    "The advice is no longer current. Assess again.",
  ],
  intent: ["Activité souhaitée", "Intended activity"],
  priority: [
    "Priorité en cas de conflit",
    "Priority when preferences conflict",
  ],
  unspecified: ["Non précisé", "Not specified"],
  resource: ["Ressource concernée", "Named resource"],
  action: ["Action prévue", "Intended action"],
  purpose: ["Finalité", "Purpose"],
  hard: ["Exigences impératives", "Hard requirements"],
  destination: [
    "Destinations permises pour l’original",
    "Permitted destinations for the original",
  ],
  destinationHint: [
    "Ce choix restreint les destinations. Il ne prouve ni accès ni autorisation.",
    "This narrows destinations. It does not establish access or permission.",
  ],
  denyAll: ["Aucune destination", "No destination"],
  preferReadOnly: [
    "Préférer un environnement en lecture seule",
    "Prefer a read-only environment",
  ],
  options: {
    explore: ["Explorer un problème", "Explore a problem"],
    plan: ["Planifier un résultat convenu", "Plan an agreed outcome"],
    verify: ["Vérifier un résultat", "Verify a result"],
    fix: ["Corriger un problème", "Fix a problem"],
    design: ["Comparer des conceptions", "Compare designs"],
    other: ["Autre activité", "Something else"],
    persona: ["Adéquation du rôle", "Role fit"],
    "read-only": ["Environnement en lecture seule", "Read-only environment"],
  },
  capabilities: {
    text: ["Texte collé", "Pasted text"],
    hosted: ["Lire un dépôt nommé", "Read a named repository"],
    "read-only": ["Lecture seule garantie", "Guaranteed read-only"],
    edit: ["Modifier les fichiers", "Edit files"],
    unit: ["Exécuter des tests unitaires", "Run unit tests"],
    simulator: ["Simulateur iOS", "iOS simulator"],
  },
  questions: {
    resource: [
      "Quelle ressource est concernée ?",
      "Which resource is this about?",
    ],
    action: [
      "Quelle action voulez-vous effectuer ?",
      "What action do you intend to take?",
    ],
    purpose: [
      "Quel est l’objectif de cette demande ?",
      "What is the purpose of this request?",
    ],
    intent: [
      "Quelle activité souhaitez-vous accomplir ?",
      "What do you want to do?",
    ],
    priority: [
      "Quelle préférence compte le plus ?",
      "Which preference matters more?",
    ],
    destination: [
      "Où l’original peut-il être transféré ?",
      "Where may the original go?",
    ],
  },
  refusal: {
    empty: [
      "Aucun profil vérifié : le catalogue ne contient encore aucun profil admis.",
      "No verified match: no profiles have been admitted to the catalogue.",
    ],
    unverified: [
      "Aucun profil vérifié. Les éléments manquants ne peuvent pas être confirmés actuellement.",
      "No verified match. The missing evidence cannot currently be confirmed.",
    ],
    unsupported: [
      "Aucun profil ne satisfait les exigences impératives.",
      "No profile meets the hard requirements.",
    ],
    forbidden: [
      "La destination, la ressource ou l’action n’est pas autorisée.",
      "The destination, resource or action is not permitted.",
    ],
    unavailable: [
      "Un profil compatible est indisponible.",
      "A compatible profile is known to be unavailable.",
    ],
  },
  unavailable: [
    "Évaluation indisponible : les données ne permettent pas un conseil fiable.",
    "Assessment unavailable: the inputs cannot be assessed reliably.",
  ],
  confirm: [
    "À confirmer avant toute recommandation",
    "Confirmation needed before recommending",
  ],
  check: [
    "{{id}} : {{facet}} à confirmer par {{owner}}.",
    "{{id}}: {{facet}} must be checked by {{owner}}.",
  ],
  unknown: [
    "{{id}} : {{facet}} inconnu, sans responsable identifié.",
    "{{id}}: {{facet}} is unknown; no verifier is identified.",
  ],
  facets: {
    harness: ["environnement", "harness"],
    availability: ["disponibilité", "availability"],
    resource: ["accès à la ressource", "resource access"],
    authority: ["autorisation d’agir", "action authority"],
    disclosure: ["autorisation de partager", "disclosure permission"],
  },
  recommended: ["Profil recommandé", "Recommended profile"],
  tie: ["Profils également adaptés", "Equally suitable profiles"],
  tieHint: [
    "L’ordre n’est pas un classement. Sélectionnez vous-même un profil.",
    "Display order is not a ranking. Choose a profile yourself.",
  ],
  settings: {
    harness: ["Environnement d’exécution", "Execution environment"],
    model: ["Modèle", "Model"],
    effort: ["Niveau de réflexion", "Reasoning effort"],
    persona: ["Rôle", "Persona"],
  },
  destinationName: [
    "Destination à ouvrir vous-même : {{value}}.",
    "Destination to open yourself: {{value}}.",
  ],
  hardVerified: [
    "Les exigences et les autorisations applicables sont confirmées.",
    "The hard requirements and scoped permissions are confirmed.",
  ],
  matched: [
    "Préférences satisfaites : {{value}}.",
    "Matched preferences: {{value}}.",
  ],
  noPreference: [
    "Aucune préférence ne distingue ce choix.",
    "No soft preference distinguishes this choice.",
  ],
  unmet: [
    "Compromis : {{value}} non satisfait.",
    "Trade-off: {{value}} not met.",
  ],
  noUnmet: [
    "Aucune préférence exprimée n’est écartée.",
    "No stated preference is missed.",
  ],
  evidence: [
    "Éléments observés le {{from}}, valables jusqu’au {{to}}. Ce n’est pas un contrôle en direct.",
    "Evidence observed {{from}}, valid until {{to}}. This is not a live check.",
  ],
  choose: ["Choisir {{id}}", "Choose {{id}}"],
  offer: [
    "Afficher l’original pour un transfert manuel",
    "Show original for manual handoff",
  ],
  original: [
    "Original à transférer manuellement",
    "Original for manual handoff",
  ],
  manual: [
    "Ouvrez vous-même votre destination et copiez le texte si vous le souhaitez. Rien n’a été envoyé.",
    "Open your own destination and copy the text yourself if you wish. Nothing has been sent.",
  ],
} as const;
