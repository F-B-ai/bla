import {
  collection,
  doc,
  addDoc,
  getDocs,
  deleteDoc,
  query,
  where,
  Timestamp,
} from 'firebase/firestore';
import { ref, uploadBytes } from 'firebase/storage';
import { httpsCallable } from 'firebase/functions';
import { db, storage, functions } from '../config/firebase';
import { VistaPostura } from '../domain/accessoPostura';
import { PosturalAssessment, PosturalFinding, PosturalArea } from '../types';
import { emitTwinEvent } from './twinEventService';
import { CONFIDENCE } from '../domain/twinEvents';

const ASSESSMENTS_COLLECTION = 'posturalAssessments';

export const createAssessment = async (
  assessment: Omit<PosturalAssessment, 'id'>
): Promise<string> => {
  const docRef = await addDoc(collection(db, ASSESSMENTS_COLLECTION), {
    ...assessment,
    date: Timestamp.fromDate(assessment.date),
  });

  // Dual-write twin (M3): findings sintetici per distretto (02 §3.3),
  // le foto e le note complete restano nel doc legacy via source_ref.
  const hasAi = !!assessment.aiAnalysis;
  emitTwinEvent(
    'posture.assessed',
    {
      findings: (assessment.findings || []).map((f) => ({
        area: f.area,
        severity: f.severity,
      })),
      ai_assisted: hasAi,
    },
    {
      subjectUid: assessment.studentId,
      source: hasAi ? 'ai' : 'coach',
      confidence: hasAi ? CONFIDENCE.aiPosture : CONFIDENCE.coach,
      sourceRef: { collection: ASSESSMENTS_COLLECTION, doc_id: docRef.id },
    }
  );

  return docRef.id;
};

export const getStudentAssessments = async (
  studentId: string
): Promise<PosturalAssessment[]> => {
  const q = query(
    collection(db, ASSESSMENTS_COLLECTION),
    where('studentId', '==', studentId)
  );
  const snapshot = await getDocs(q);
  const results = snapshot.docs.map(
    (d) => ({ ...d.data(), id: d.id } as PosturalAssessment)
  );
  results.sort((a, b) => {
    const da = a.date && typeof a.date === 'object' && 'seconds' in a.date
      ? (a.date as any).seconds : new Date(a.date as any).getTime() / 1000;
    const db2 = b.date && typeof b.date === 'object' && 'seconds' in b.date
      ? (b.date as any).seconds : new Date(b.date as any).getTime() / 1000;
    return db2 - da;
  });
  return results;
};

/**
 * Carica una foto e restituisce il suo PERCORSO nell'archivio
 * («postural/…»), non un link.
 *
 * 13 dicembre 2026: fino a oggi si salvava il link (getDownloadURL),
 * che apre la foto a chiunque lo abbia, qualunque cosa dicano le
 * regole. Adesso la foto la consegna solo il server, a chi segue
 * l'allievo: vedi `fotoPosturaDalServer`.
 */
export const uploadPosturalImage = async (
  studentId: string,
  imageUri: string,
  view: VistaPostura
): Promise<string> => {
  const timestamp = Date.now();
  const percorso = `postural/${studentId}/${view}_${timestamp}.jpg`;
  const imageRef = ref(storage, percorso);

  const response = await fetch(imageUri);
  const blob = await response.blob();
  await uploadBytes(imageRef, blob, { contentType: blob.type || 'image/jpeg' });

  return percorso;
};

// ------------------------------------------------------------
// LE FOTO, DAL SERVER
// ------------------------------------------------------------
// La foto arriva dal server come dati (data URI), solo a chi ha
// diritto: il titolare, l'allievo, chi lo segue. Si tengono in
// memoria le ultime, così riaprire lo storico non le richiede tutte.

const MASSIMO_IN_MEMORIA = 40;
const fotoInMemoria = new Map<string, Promise<string | null>>();

interface RispostaFoto { vuota?: boolean; mancante?: boolean; mime?: string; base64?: string }

/** La foto di una vista, come data URI; `null` se quella vista non ha foto. */
export const fotoPosturaDalServer = (
  assessmentId: string,
  vista: VistaPostura
): Promise<string | null> => {
  const chiave = `${assessmentId}|${vista}`;
  const gia = fotoInMemoria.get(chiave);
  if (gia) return gia;
  const p = httpsCallable<{ assessmentId: string; vista: VistaPostura }, RispostaFoto>(functions, 'fotoPostura')(
    { assessmentId, vista }
  ).then((r) => {
    const d = r.data || {};
    if (d.vuota || !d.base64) return null;
    return `data:${d.mime || 'image/jpeg'};base64,${d.base64}`;
  });
  // Un errore non resta in memoria: la volta dopo si riprova.
  p.catch(() => fotoInMemoria.delete(chiave));
  fotoInMemoria.set(chiave, p);
  if (fotoInMemoria.size > MASSIMO_IN_MEMORIA) {
    const primo = fotoInMemoria.keys().next().value;
    if (primo !== undefined) fotoInMemoria.delete(primo);
  }
  return p;
};

/** Un errore del server, detto in modo che si capisca. */
export const spiegaErroreFoto = (err: unknown): string => {
  const codice = String((err as { code?: string })?.code || '');
  if (codice.includes('permission-denied')) return 'Puoi vedere solo le foto degli allievi che segui.';
  if (codice.includes('not-found')) return 'Valutazione non trovata.';
  if (codice.includes('unauthenticated')) return 'Sessione scaduta: esci e rientra.';
  if (codice.includes('unavailable') || codice.includes('deadline-exceeded')) return 'Il server non risponde: riprova.';
  return 'Foto non disponibile.';
};

/**
 * Elimina una valutazione E le sue foto. Solo il titolare: la fa il
 * server, che lo scrive nel Registro.
 */
export const eliminaValutazioneCompleta = async (assessmentId: string): Promise<{ foto: number }> => {
  const r = await httpsCallable<{ assessmentId: string }, { ok: boolean; foto: number }>(
    functions, 'eliminaValutazione'
  )({ assessmentId });
  for (const k of Array.from(fotoInMemoria.keys())) if (k.startsWith(`${assessmentId}|`)) fotoInMemoria.delete(k);
  return { foto: r.data?.foto ?? 0 };
};

/**
 * Registra il consenso alle foto posturali firmato su carta. Lo può
 * fare il titolare o chi segue l'allievo; resta scritto chi l'ha
 * raccolto e quando.
 */
export const registraConsensoCartaceo = async (studentId: string): Promise<void> => {
  await httpsCallable<{ studentId: string }, { ok: boolean }>(functions, 'registraConsensoCartaceo')({ studentId });
};

export interface EsitoProtezione {
  provaASecco: boolean;
  foto: number;
  fotoConLink: number;
  valutazioni: number;
  valutazioniConLink: number;
  linkSpenti?: number;
  valutazioniAggiornate?: number;
  errori?: number;
}

/**
 * Spegne i link vecchi delle foto posturali. Senza `conferma` conta e
 * basta (prova a secco). Solo il titolare.
 */
export const proteggiFotoPosturali = async (conferma: boolean): Promise<EsitoProtezione> => {
  const r = await httpsCallable<{ conferma: boolean }, EsitoProtezione>(functions, 'proteggiFotoPosturali')({ conferma });
  if (conferma) fotoInMemoria.clear();
  return r.data;
};

/**
 * @deprecated 13 dicembre 2026: cancellava la scheda e lasciava le foto
 * nell'archivio. Usa `eliminaValutazioneCompleta`.
 */
export const deleteAssessment = async (assessmentId: string): Promise<void> => {
  await deleteDoc(doc(db, ASSESSMENTS_COLLECTION, assessmentId));
};

// Analisi posturale base tramite punti di riferimento
export const analyzePosture = (
  findings: PosturalFinding[]
): {
  summary: string;
  riskAreas: PosturalArea[];
  recommendations: string[];
} => {
  const riskAreas: PosturalArea[] = [];
  const recommendations: string[] = [];

  for (const finding of findings) {
    if (finding.severity === 'moderate' || finding.severity === 'severe') {
      riskAreas.push(finding.area);
    }
  }

  // Raccomandazioni base per area
  const areaRecommendations: Record<PosturalArea, string> = {
    head_neck: 'Esercizi di retrazione cervicale e stretching del trapezio superiore',
    shoulders: 'Rinforzo dei muscoli scapolari e stretching dei pettorali',
    upper_back: 'Esercizi di estensione toracica e mobilità',
    lower_back: 'Core stability e stretching dei flessori dell\'anca',
    pelvis: 'Esercizi di allineamento pelvico e rinforzo glutei',
    knees: 'Rinforzo del quadricipite e propriocezione',
    ankles_feet: 'Esercizi di mobilità della caviglia e rinforzo intrinseci del piede',
    spine_alignment: 'Programma posturale globale con focus sull\'allineamento',
  };

  for (const area of riskAreas) {
    recommendations.push(areaRecommendations[area]);
  }

  const severeCount = findings.filter((f) => f.severity === 'severe').length;
  const moderateCount = findings.filter((f) => f.severity === 'moderate').length;

  let summary = 'Valutazione posturale: ';
  if (severeCount > 0) {
    summary += `${severeCount} area/e con problematiche importanti. `;
  }
  if (moderateCount > 0) {
    summary += `${moderateCount} area/e con problematiche moderate. `;
  }
  if (severeCount === 0 && moderateCount === 0) {
    summary += 'Postura nella norma con eventuali lievi compensi.';
  } else {
    summary += 'Si consiglia un programma correttivo mirato.';
  }

  return { summary, riskAreas, recommendations };
};

export const generateProgressReport = (
  assessments: PosturalAssessment[]
): { timeline: { date: Date; severityScore: number; areas: string[] }[]; improvements: string[]; persistent: string[] } => {
  const sorted = [...assessments].sort((a, b) => {
    const da = a.date && typeof a.date === 'object' && 'seconds' in a.date
      ? (a.date as any).seconds : new Date(a.date as any).getTime() / 1000;
    const db2 = b.date && typeof b.date === 'object' && 'seconds' in b.date
      ? (b.date as any).seconds : new Date(b.date as any).getTime() / 1000;
    return da - db2;
  });

  const severityScore = (f: PosturalFinding[]): number => {
    return f.reduce((score, finding) => {
      const weights = { normal: 0, mild: 1, moderate: 2, severe: 3 };
      return score + (weights[finding.severity] || 0);
    }, 0);
  };

  const timeline = sorted.map((a) => ({
    date: a.date,
    severityScore: severityScore(a.findings),
    areas: a.findings.filter((f) => f.severity !== 'normal').map((f) => f.area),
  }));

  const improvements: string[] = [];
  const persistent: string[] = [];

  if (sorted.length >= 2) {
    const first = sorted[0];
    const last = sorted[sorted.length - 1];

    const firstAreas = new Map(first.findings.map((f) => [f.area, f.severity]));
    const lastAreas = new Map(last.findings.map((f) => [f.area, f.severity]));
    const severityOrder = ['normal', 'mild', 'moderate', 'severe'];

    for (const [area, firstSev] of firstAreas) {
      const lastSev = lastAreas.get(area);
      if (lastSev && severityOrder.indexOf(lastSev) < severityOrder.indexOf(firstSev)) {
        improvements.push(area);
      } else if (lastSev && severityOrder.indexOf(lastSev) >= severityOrder.indexOf(firstSev) && firstSev !== 'normal') {
        persistent.push(area);
      }
    }
  }

  return { timeline, improvements, persistent };
};
