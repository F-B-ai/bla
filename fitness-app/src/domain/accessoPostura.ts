// ============================================================
// CHI PUÒ VEDERE LA POSTURA DI UN ALLIEVO — una regola, un posto
// ------------------------------------------------------------
// 13 dicembre 2026. Il titolare: foto e valutazioni posturali le
// vedono «solo il titolare e i coach assegnati».
//
// Fino a oggi le vedeva tutto lo staff, anche chi quell'allievo non
// lo segue. Sono dati sul corpo di una persona: si vedono per
// lavorarci, non per curiosità.
//
// Chi può:
//   - il titolare, con la scheda attiva;
//   - l'allievo stesso, sulle proprie;
//   - chi lo segue: uno dei coach in `assignedCollaboratorIds`, il
//     coach del vecchio campo `assignedCollaboratorId`, o il manager
//     in `assignedManagerId` — gli stessi che la schermata della
//     valutazione già mostrava a ciascuno (vedi `loadStudents`).
//
// Un manager NON vede tutto: vede solo gli allievi che segue. È la
// «scelta A» del 9 novembre: il manager non ha poteri da titolare.
//
// Questa regola la usano il server (functions/src/postura.ts, per
// dare le foto) e i test. Le regole del database dicono la stessa
// cosa con le loro parole (firestore.rules, `seguitoDa`).
// ============================================================

export const ACCESSO_POSTURA_VERSIONE = 1;

export const RUOLI_STAFF = ['owner', 'manager', 'collaborator'] as const;

/** Chi chiede: la sua scheda, come sta in `users/{uid}`. */
export interface Richiedente {
  uid: string;
  role?: string;
  isActive?: boolean;
}

/** L'allievo: i campi della sua scheda che dicono chi lo segue. */
export interface SchedaAllievo {
  id: string;
  assignedCollaboratorIds?: unknown;
  assignedCollaboratorId?: unknown;
  assignedManagerId?: unknown;
}

const attivo = (r: Richiedente): boolean => r.isActive !== false;

/** Gli id di chi segue l'allievo, senza vuoti e senza doppioni. */
export const chiSegue = (a: SchedaAllievo | null | undefined): string[] => {
  if (!a) return [];
  const ids: string[] = [];
  if (Array.isArray(a.assignedCollaboratorIds)) {
    for (const x of a.assignedCollaboratorIds) if (typeof x === 'string' && x) ids.push(x);
  }
  if (typeof a.assignedCollaboratorId === 'string' && a.assignedCollaboratorId) ids.push(a.assignedCollaboratorId);
  if (typeof a.assignedManagerId === 'string' && a.assignedManagerId) ids.push(a.assignedManagerId);
  return Array.from(new Set(ids));
};

export type MotivoAccesso = 'titolare' | 'allievo' | 'coach assegnato';

/**
 * Può `r` vedere foto e valutazioni posturali di `allievo`?
 * Restituisce il motivo, o `null` se no. Un account disattivato non
 * vede niente, nemmeno il titolare.
 */
export const motivoAccessoPostura = (
  r: Richiedente | null | undefined,
  allievo: SchedaAllievo | null | undefined
): MotivoAccesso | null => {
  if (!r || !r.uid || !allievo || !allievo.id) return null;
  if (!attivo(r)) return null;
  if (r.role === 'owner') return 'titolare';
  if (r.uid === allievo.id) return 'allievo';
  if (!(RUOLI_STAFF as readonly string[]).includes(String(r.role))) return null;
  return chiSegue(allievo).includes(r.uid) ? 'coach assegnato' : null;
};

export const puoVederePostura = (
  r: Richiedente | null | undefined,
  allievo: SchedaAllievo | null | undefined
): boolean => motivoAccessoPostura(r, allievo) !== null;

// ------------------------------------------------------------
// DOVE STA UNA FOTO
// ------------------------------------------------------------
// Fino al 13 dicembre la valutazione salvava il LINK della foto
// (getDownloadURL): un indirizzo con dentro un gettone, che apre la
// foto a chiunque lo abbia, qualunque cosa dicano le regole. Da oggi
// si salva il PERCORSO nell'archivio («postural/…»), e la foto la dà
// solo il server, a chi ha diritto.
//
// Le valutazioni vecchie hanno ancora il link: da lì si ricava il
// percorso, così una sola funzione serve entrambe.

export const CARTELLA_POSTURA = 'postural/';

export type VistaPostura = 'front' | 'side_left' | 'side_right' | 'back';

export const VISTE_POSTURA: readonly VistaPostura[] = ['front', 'side_left', 'side_right', 'back'];

/** Il campo della valutazione che porta la foto di ogni vista. */
export const CAMPO_VISTA: Record<VistaPostura, string> = {
  front: 'frontImageUrl',
  side_left: 'sideLeftImageUrl',
  side_right: 'sideRightImageUrl',
  back: 'backImageUrl',
};

/**
 * Il percorso nell'archivio, da un percorso o da un link di Firebase
 * Storage. `null` se il valore è vuoto o se non è una foto posturale:
 * il server non deve mai consegnare un file fuori da `postural/`.
 */
export const percorsoFoto = (valore: unknown): string | null => {
  if (typeof valore !== 'string') return null;
  const v = valore.trim();
  if (!v) return null;
  let percorso = v;
  const m = v.match(/\/o\/([^?#]+)/);
  if (/^https?:\/\//i.test(v)) {
    if (!m) return null;
    try {
      percorso = decodeURIComponent(m[1]);
    } catch {
      return null;
    }
  }
  if (!percorso.startsWith(CARTELLA_POSTURA)) return null;
  // Niente risalite di cartella, niente percorsi strani.
  if (percorso.includes('..') || percorso.includes('//') || percorso.includes('\\')) return null;
  return percorso;
};

/** Il percorso della foto di una vista, preso dalla valutazione. */
export const percorsoVista = (
  valutazione: Record<string, unknown> | null | undefined,
  vista: VistaPostura
): string | null => {
  if (!valutazione) return null;
  const campo = CAMPO_VISTA[vista];
  let v = valutazione[campo];
  // Le valutazioni più vecchie avevano un solo profilo, in `sideImageUrl`.
  if (!v && vista === 'side_left') v = valutazione.sideImageUrl;
  return percorsoFoto(v);
};

/** Tutti i percorsi di foto di una valutazione, senza doppioni. */
export const percorsiValutazione = (
  valutazione: Record<string, unknown> | null | undefined
): string[] => Array.from(new Set(
  VISTE_POSTURA.map((w) => percorsoVista(valutazione, w)).filter((p): p is string => !!p)
));

/** Il percorso appartiene davvero a quell'allievo? (`postural/{studentId}/…`) */
export const percorsoDellAllievo = (percorso: string, studentId: string): boolean =>
  !!studentId && percorso.startsWith(`${CARTELLA_POSTURA}${studentId}/`);
