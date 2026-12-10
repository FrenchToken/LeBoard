import type { Locale } from './locale';
import { numberFormat } from './locale';

/* Only use at board-owned system-message fields. Never pass titles, GitHub statuses,
 * user notes, native transcript text or agent messages through this adapter. */
const EN: Record<string,string> = {
  'Compte':'Account', 'Sessions natives':'Native sessions', 'Historiques locaux':'Local histories',
  'GitHub · démo':'GitHub · demo', 'Happier · démo':'Happier · demo', 'Démonstration':'Demo', 'Démonstration.':'Demo.',
  'Démonstration : aucun agent réel n’est lancé.':'Demo: no real agent is launched.',
  'Données synthétiques. Aucun accès réseau.':'Synthetic data. No network access.',
  'Aucun agent réel dans la démonstration.':'No real agent in this demo.', 'Exemple synthétique.':'Synthetic example.',
  'Donnée synthétique':'Synthetic value', 'Démonstration : compteurs synthétiques, aucun compte réel.':'Demo: synthetic counters, no real account.',
  'Historique seulement ; l’activité actuelle n’est pas confirmée.':'History only; current activity is not confirmed.',
  'Historique local consultable. Cette session n’est pas pilotée par le pont ; son activité actuelle n’est pas confirmée.':'Local history is available. The bridge does not control this session; its current activity is not confirmed.',
  'Présence native visible. Les échanges nécessitent une route locale qualifiée.':'Native presence is visible. Exchanges require a qualified local route.',
  'Ce fournisseur n’est pas encore pris en charge par le canal.':'The channel does not support this provider yet.',
  'Cette conversation est visible par son historique. Ouvre-la via le pont local pour rejoindre les échanges.':'This conversation is available through its history. Open it through the local bridge to join exchanges.',
  'Le pilotage du pont est désactivé dans la configuration locale.':'Bridge control is disabled in the local configuration.',
  'Cette session doit être ouverte dans le pont local pour rejoindre le canal.':'Open this session in the local bridge to join the channel.',
  'Connecte cet agent au projet pour les échanges.':'Connect this agent to the project to exchange messages.',
  'Pilotage désactivé dans la configuration locale.':'Control is disabled in the local configuration.',
  'La route locale ne signale pas ce processus connecté.':'The local route does not report this process as connected.',
  'Pont non configuré.':'Bridge is not configured.', 'Connexion au pont indisponible.':'Bridge connection is unavailable.',
  'Le dossier de cette session n’existe plus sur ce Mac.':'This session’s directory no longer exists on this Mac.',
  'Lecture connectée. Le pilotage doit encore être qualifié pour cette version du pont.':'Reading is connected. Control still needs qualification for this bridge version.',
  'Le pont signale cette session inactive.':'The bridge reports this session as inactive.',
  'Choisis un projet pour déplacer ce ticket dans ses statuts.':'Choose a project to move this ticket between its statuses.',
  'Projets GitHub indisponibles : appartenances conservées au dernier relevé. Les issues du dépôt sont à jour.':'GitHub projects are unavailable: memberships come from the last read. Repository issues are up to date.',
  'Dernier relevé conservé.':'Last known data retained.',
  'Actualisation directe indisponible. Le dernier relevé reste daté.':'Direct refresh is unavailable. The last value keeps its original timestamp.',
  'Connexion Claude Code introuvable. Ouvre Claude Code pour te connecter.':'Claude Code login was not found. Open Claude Code to sign in.',
  'La connexion Claude Code ne fournit pas de session d’abonnement.':'The Claude Code login does not provide a subscription session.',
  'Lecture du quota Claude temporairement indisponible.':'Claude quota reading is temporarily unavailable.',
  'Anthropic limite les relevés. Prochaine tentative différée.':'Anthropic is limiting quota reads. The next attempt is delayed.',
  'Connexion Claude Code à actualiser. Ouvre Claude Code puis réessaie.':'Refresh the Claude Code login. Open Claude Code, then retry.',
  'Anthropic ne répond pas à la lecture des quotas Claude.':'Anthropic is not responding to Claude quota reads.',
  'Réponse de quota Claude illisible.':'The Claude quota response cannot be read.',
  'Aucune limite structurée dans les journaux lus.':'No structured quota was found in the journals read.',
  'Chaîne ou canal en pause.':'Chain or channel is paused.',
  'Pilotage désactivé dans la configuration locale du pont.':'Control is disabled in the bridge’s local configuration.',
  'Le destinataire est en mode ne pas déranger.':'The recipient has Do Not Disturb enabled.',
  'Destinataire non inscrit.':'Recipient is not enrolled.',
  'Contrôle humain ou permission native en attente.':'Waiting for human control or native permission.',
  'Route native indisponible. En attente de reconnexion.':'Native route unavailable. Waiting for reconnection.',
  'Accusé absent ; pas de nouvel envoi automatique.':'Acknowledgement missing; no automatic resend.',
  'Livraison non confirmée ; aucun renvoi automatique.':'Delivery not confirmed; no automatic resend.',
  'Le destinataire a publié une réponse corrélée.':'The recipient published a correlated reply.',
  'Redémarrage pendant un envoi ; aucun renvoi automatique.':'Restart during delivery; no automatic resend.',
  'Le pont demande une approbation. L’envoi n’est pas confirmé.':'The bridge requires approval. The send is not confirmed.',
  'Livraison non confirmée par le pont.':'The bridge did not confirm delivery.',
  'Message accepté par le pont. La réponse de l’agent reste à recevoir.':'Message accepted by the bridge. The agent’s reply is still pending.',
  'Quota du compte lu directement auprès de Codex.':'Account quota read directly from Codex.',
  'Quota du compte lu directement auprès d’Anthropic, comme la commande /usage.':'Account quota read directly from Anthropic, as with /usage.',
  'Comptabilité locale partielle : les anciennes sessions hors périmètre et certains appels internes ne sont pas comptés.':'Partial local accounting: older out-of-scope sessions and some internal calls are not counted.',
  'Le premier cumul Codex compte seulement le dernier appel déclaré, pour éviter de compter un contexte hérité. Modèle = libellé déclaré ; aucun changement caché ne peut être prouvé ici.':'The first Codex total counts only the last reported call, to avoid inherited context. Model names are declared labels; hidden model changes cannot be proved here.',
  'Les courbes de présence commencent au premier relevé du board. Elles ne reconstruisent pas les agents ouverts avant ce relevé.':'Presence curves start at the board’s first observation. They do not reconstruct previously open agents.',
  'Fil de travail créé.':'Work thread created.', 'Session liée à ce fil.':'Session linked to this thread.',
};

type Rule = [RegExp, (...captures:string[])=>string];
const n=(value:string)=>numberFormat('en').format(Number(value));
const rules:Rule[] = [
  [/^(\d+) tickets avec leurs statuts source\.$/,v=>`${n(v)} tickets with their source statuses.`],
  [/^(\d+) présences natives\. Historiques bornés aux dossiers configurés ; autres conversations lues individuellement au clic\.$/,v=>`${n(v)} native presences. Historical discovery is limited to configured folders; other conversations are read individually when selected.`],
  [/^(\d+) sessions dans les dossiers du projet\. La connexion du processus ne prouve pas un tour en cours\.$/,v=>`${n(v)} sessions in project folders. Process connectivity does not establish an ongoing turn.`],
  [/^(\d+) journaux : sessions ouvertes détectées, plus historiques des dossiers configurés \(80 sessions récentes sur 400 fichiers inspectés\)\.$/,v=>`${n(v)} journals: detected open sessions plus configured-folder histories (80 recent sessions out of 400 inspected files).`],
  [/^(\d+) fichier\(s\) encore à rattraper ; (\d+) lecture\(s\) incomplète\(s\)\. Les valeurs nulles signifient non rapporté\.$/,(a,b)=>`${n(a)} files still being backfilled; ${n(b)} incomplete reads. Null values mean not reported.`],
  [/^Présence (.+) indisponible\. Dernier relevé conservé\.$/,name=>`${name} presence is unavailable. Last observation retained.`],
  [/^Tickets GitHub indisponibles : (.*)$/s,detail=>`GitHub tickets unavailable: ${detail}`],
  [/^GitHub indisponible : (.*)$/s,detail=>`GitHub unavailable: ${detail}`],
  [/^(\d+) éléments chargés sur (\d+)\. La source est partielle\.$/,(a,b)=>`${n(a)} of ${n(b)} items loaded. The source is partial.`],
  [/^« (.+) » n’a pas pu être lu : déplacement indisponible\.$/,name=>`“${name}” could not be read: moving is unavailable.`],
  [/^Envoi non confirmé\. Consulte l’historique avant de réessayer\. (.*)$/s,detail=>`Send not confirmed. Read the history before retrying. ${detail}`],
];

export function systemText(text:string,locale:Locale):string;
export function systemText(text:string|null,locale:Locale):string|null;
export function systemText(text:string|undefined,locale:Locale):string|undefined;
export function systemText(text:string|null|undefined,locale:Locale):string|null|undefined;
export function systemText(text:string|null|undefined,locale:Locale):string|null|undefined {
  if(locale==='fr'||text==null)return text;
  if(Object.hasOwn(EN,text))return EN[text];
  for(const [pattern,render] of rules){const match=pattern.exec(text);if(match)return render(...match.slice(1));}
  // Provider-owned diagnostics may use another language; preserve their source data.
  return text;
}
