/** Bilingual copy uses the same keyed FR/EN pairs as the ordinary shell. */
export const routerCopy = {
  title: ["Routeur IA", "AI Router"],
  intro: [
    "Décrivez votre besoin. Cette page vous conseille dans cet onglet : elle ne transmet rien et ne démarre aucun agent.",
    "Describe your task. Advice stays in this tab: nothing is sent and no agent is started.",
  ],
  managedIntro: [
    "Le conseil manuel reste privé. Seul un extrait que vous autorisez explicitement peut être analysé sur cette installation. Aucun agent n’est lancé.",
    "Manual advice stays private. Only an excerpt you explicitly authorize can be analyzed on this installation. No agent is started.",
  ],
  managedTitle: [
    "Analyse facultative sur cette installation",
    "Optional analysis on this installation",
  ],
  managedHelp: [
    "Saisissez uniquement votre propre extrait autorisé. La vérification du reçu se fait dans cet onglet, sans envoi. Vous pouvez toujours utiliser les questions privées.",
    "Enter only your own authorized excerpt. Your receipt is checked in this tab without sending anything. You can always use the private questions.",
  ],
  managedProof: [
    "Reçu signé pour cet extrait exact",
    "Signed receipt for this exact excerpt",
  ],
  managedPreview: [
    "Vérifier et prévisualiser sans envoyer",
    "Verify and preview without sending",
  ],
  managedPurpose: [
    "But : classer l’intention. L’envoi est facultatif. Annuler après confirmation ignore la réponse mais ne rappelle pas le texte.",
    "Purpose: classify intent. Sending is optional. Cancelling after confirmation discards the reply, but cannot recall your text.",
  ],
  managedFirst: [
    "Premier destinataire : API Nolia. Elle reçoit aussi le cookie de session, l’origine et les métadonnées de connexion ordinaires.",
    "First recipient: Nolia API. It also receives the session cookie, origin and ordinary connection metadata.",
  ],
  managedSecond: [
    "Second destinataire : Ollama privé. Il voit la connexion interne depuis l’API, jamais votre identité, reçu ni cookie.",
    "Second recipient: private Ollama. It sees an internal connection from the API, never your identity, receipt or cookie.",
  ],
  managedConfirm: [
    "Autoriser et envoyer ces deux messages une fois",
    "Authorize and send these two messages once",
  ],
  managedRefuse: ["Ne rien envoyer", "Do not send"],
  managedRefused: ["Aucun message envoyé.", "Nothing was sent."],
  managedDenied: [
    "Aucun envoi : le reçu ne vérifie pas cet extrait pour votre session. Utilisez les questions privées.",
    "Nothing sent: the receipt does not verify this excerpt for your session. Use private questions instead.",
  ],
  managedExpired: [
    "Aucun envoi : la prévisualisation a expiré.",
    "Nothing sent: the preview expired.",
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
  personas: {
    "idea-analyst": ["Analyste d’idées", "Idea Analyst"],
    "project-planner": ["Planificateur de projet", "Project Planner"],
  },
  profileName: ["{{persona}} · {{harness}}", "{{persona}} · {{harness}}"],
  profileFit: {
    "idea-analyst": [
      "Pour explorer une idée à partir d’un texte.",
      "For exploring ideas from text.",
    ],
    "project-planner": [
      "Pour découper un objectif convenu en étapes à partir d’un texte.",
      "For turning an agreed outcome into steps from text.",
    ],
  },
  profileLimit: {
    remote: [
      "Ce profil ne lit pas de dépôt et n’exécute pas de tests. Cette fiche ne garantit pas que votre compte propose ce modèle et ce niveau.",
      "This profile does not read a repository or run tests. This declaration does not establish that your account offers this model and reasoning level.",
    ],
    local: [
      "Variante prévue : {{variant}}. Thinking reste requis. Ni l’installation, ni la prise en charge de Thinking, ni la qualité des réponses ne sont garanties.",
      "Intended variant: {{variant}}. Thinking remains required. Installation, Thinking support and answer quality are not guaranteed.",
    ],
  },
  conditional: [
    "Configuration possible, pas une recommandation vérifiée. Aucun transfert n’est proposé.",
    "Possible configuration, not a verified recommendation. No handoff is available.",
  ],
  observationsTitle: [
    "Vos observations pour cette demande",
    "Your observations for this request",
  ],
  observationsHint: [
    "Ne confirmez que ce que vous avez constaté directement et dont vous êtes responsable. Un choix de destination n’est pas une autorisation. Chaque réponse s’applique au contexte indiqué pendant cinq minutes au maximum ; laissez « Inconnu » si vous ne pouvez pas l’attester. Rien n'est envoyé ou enregistré.",
    "Only record what you have observed directly and are responsible for. Choosing a destination is not permission. Each answer applies to the identified context for at most five minutes; leave it unknown if you cannot attest to it. Nothing is sent or saved.",
  ],
  observationScope: [
    "Ressource : {{resource}} · Action : {{action}} · But : {{purpose}}.",
    "Resource: {{resource}} · Action: {{action}} · Purpose: {{purpose}}.",
  ],
  observeProfile: ["Observations : {{name}}", "Observations: {{name}}"],
  observationTuple: [
    "Destination : {{destination}} ({{location}}) · {{harness}} · {{model}} · Variante : {{variant}} · Réflexion : {{effort}} · Persona : {{persona}}",
    "Destination: {{destination}} ({{location}}) · {{harness}} · {{model}} · Variant: {{variant}} · Reasoning: {{effort}} · Persona: {{persona}}",
  ],
  noVariant: ["Non précisée", "Not specified"],
  environmentContext: [
    "Contexte identifié pour cette demande",
    "Identified environment for this request",
  ],
  notIdentified: [
    "Je n’ai pas identifié le contexte",
    "I have not identified the environment",
  ],
  currentContext: {
    account: [
      "Mon compte {{harness}} actuel pour {{destination}}",
      "My current {{harness}} account for {{destination}}",
    ],
    local: [
      "Mon installation locale {{harness}} pour {{destination}}",
      "My local {{harness}} installation for {{destination}}",
    ],
    hosted: [
      "Mon instance distante {{harness}} pour {{destination}}",
      "My hosted {{harness}} instance for {{destination}}",
    ],
  },
  otherContext: {
    account: [
      "Un autre compte {{harness}} que je gère pour {{destination}}",
      "Another {{harness}} account I manage for {{destination}}",
    ],
    local: [
      "Une autre installation locale {{harness}} que je gère pour {{destination}}",
      "Another local {{harness}} installation I manage for {{destination}}",
    ],
    hosted: [
      "Une autre instance distante {{harness}} que je gère pour {{destination}}",
      "Another hosted {{harness}} instance I manage for {{destination}}",
    ],
  },
  contextHint: [
    "N’indiquez aucun identifiant. Si le compte, le poste ou sa configuration change, réinitialisez ce choix avant de poursuivre.",
    "Do not enter an account identifier. If the account, host or its configuration changes, reset this choice before continuing.",
  ],
  observedFacts: {
    harness: [
      "Cet environnement accepte {{model}} avec le réglage {{effort}}.",
      "This environment supports {{model}} with {{effort}}.",
    ],
    availability: [
      "Cette configuration est disponible maintenant dans ce contexte.",
      "This exact configuration is available in this environment now.",
    ],
    resource: [
      "Ce contexte peut accéder à la ressource indiquée.",
      "This environment can access the named resource.",
    ],
    authority: [
      "L’action indiquée est autorisée pour ce but.",
      "The stated action is authorized for this purpose.",
    ],
    disclosure: [
      "L’original peut être communiqué à cette destination pour ce but.",
      "The original may be disclosed to this destination for this purpose.",
    ],
  },
  factAnswer: {
    unknown: ["Inconnu / non attesté", "Unknown / not attested"],
    confirmed: ["Oui, je le confirme", "Yes, I confirm"],
    denied: ["Non, je le constate", "No, I confirm the opposite"],
  },
  owners: {
    "environment-owner": [
      "la personne responsable du compte ou de l’installation",
      "the person responsible for the account or installation",
    ],
    "resource-owner": [
      "la personne responsable de la ressource",
      "the person responsible for the resource",
    ],
    "action-owner": [
      "la personne habilitée à autoriser l’action",
      "the person authorized to approve the action",
    ],
    "disclosure-owner": [
      "la personne habilitée à en autoriser le partage",
      "the person authorized to approve disclosure",
    ],
  },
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
