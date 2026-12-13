import * as admin from "firebase-admin";
import {randomUUID} from "crypto";
import {onCall, HttpsError} from "firebase-functions/v2/https";
import {
  motivoAccessoPostura, percorsoVista, percorsiValutazione, percorsoDellAllievo,
  percorsoFoto, VISTE_POSTURA, VistaPostura, CAMPO_VISTA, CARTELLA_POSTURA,
  Richiedente, SchedaAllievo,
} from "./domain/accessoPostura";
import {soloTitolareTracciato, tracciaAccesso, testoSicuro} from "./traccia";

// ============================================================
// LE FOTO POSTURALI — le dà il server, a chi ha diritto
// ------------------------------------------------------------
// 13 dicembre 2026. Prima di usare lo scanner con i clienti:
//
//  - le foto non si aprono più con un link che chiunque può girare:
//    le chiede l'app, il server guarda chi è e se segue quell'allievo,
//    e le consegna lui (fotoPostura);
//  - chi le apre resta scritto nel Registro, una riga per ora;
//  - cancellare una valutazione cancella anche le sue foto, e lo fa
//    solo il titolare (eliminaValutazione, eliminaTutteValutazioni);
//  - il consenso firmato su carta si registra dal server, con chi
//    l'ha raccolto e quando (registraConsensoCartaceo);
//  - i link vecchi, che aprivano le foto a chiunque li avesse, si
//    spengono (proteggiFotoPosturali): prima una prova a secco, poi
//    ogni foto viene ricopiata senza link e l'originale cancellato.
//
// Chi può vedere cosa lo decide una regola sola:
// src/domain/accessoPostura.ts.
// ============================================================

const db = () => admin.firestore();
const bucket = () => admin.storage().bucket();

const VALUTAZIONI = "posturalAssessments";
/** Una foto più grande di così non è una foto posturale normale. */
const MASSIMO_BYTE = 8 * 1024 * 1024;
/** Deve restare uguale a CONSENT_TEXT_VERSION in src/services/consentService.ts. */
const VERSIONE_TESTO_CONSENSI = 1;

const idValido = (x: unknown): string => {
  const s = testoSicuro(x, 128).trim();
  return s && !s.includes("/") ? s : "";
};

const leggiRichiedente = async (uid: string): Promise<Richiedente | null> => {
  const d = await db().collection("users").doc(uid).get();
  if (!d.exists) return null;
  const x = d.data() || {};
  return {uid, role: String(x.role || ""), isActive: x.isActive};
};

const leggiAllievo = async (id: string): Promise<(SchedaAllievo & {role?: string}) | null> => {
  if (!id) return null;
  const d = await db().collection("users").doc(id).get();
  if (!d.exists) return null;
  const x = d.data() || {};
  return {
    id,
    role: String(x.role || ""),
    assignedCollaboratorIds: x.assignedCollaboratorIds,
    assignedCollaboratorId: x.assignedCollaboratorId,
    assignedManagerId: x.assignedManagerId,
  };
};

const dataValutazione = (v: Record<string, unknown>): string => {
  const d = v.date as {toDate?: () => Date} | undefined;
  const data = d && typeof d.toDate === "function" ? d.toDate() : null;
  return data ? data.toLocaleDateString("it-IT", {timeZone: "Europe/Rome"}) : "data sconosciuta";
};

/** Cancella i file, uno per uno. Un file già sparito non è un errore. */
const cancellaFile = async (percorsi: string[]): Promise<number> => {
  let n = 0;
  for (const p of percorsi) {
    try {
      await bucket().file(p).delete({ignoreNotFound: true});
      n++;
    } catch (err) {
      console.error("Foto posturale non cancellata", p, err);
    }
  }
  return n;
};

// ------------------------------------------------------------
// fotoPostura — una foto, a chi ha diritto
// ------------------------------------------------------------
export const fotoPostura = onCall(
  {region: "europe-west1", memory: "512MiB"},
  async (request) => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Devi essere autenticato.");
    }
    const uid = request.auth.uid;
    const {assessmentId, vista} = (request.data ?? {}) as {assessmentId?: unknown; vista?: unknown};
    const id = idValido(assessmentId);
    if (!id || !VISTE_POSTURA.includes(vista as VistaPostura)) {
      throw new HttpsError("invalid-argument", "Valutazione o vista non valida.");
    }

    const snap = await db().collection(VALUTAZIONI).doc(id).get();
    if (!snap.exists) throw new HttpsError("not-found", "Valutazione non trovata.");
    const v = snap.data() || {};
    const studentId = idValido(v.studentId);

    const [chi, allievo] = await Promise.all([leggiRichiedente(uid), leggiAllievo(studentId)]);
    const motivo = motivoAccessoPostura(chi, allievo);
    if (!motivo) {
      await tracciaAccesso({
        chi: uid,
        azione: "tentato",
        bersaglio: studentId,
        oggetto: "valutazione",
        tentativo: "aprire le foto posturali",
        dettaglio: "aprire le foto posturali: respinto, non segue questo allievo",
      });
      throw new HttpsError("permission-denied", "Puoi vedere solo le foto degli allievi che segui.");
    }

    const percorso = percorsoVista(v, vista as VistaPostura);
    if (!percorso) return {vuota: true};
    if (!percorsoDellAllievo(percorso, studentId)) {
      // Una valutazione che punta alla foto di un'altra persona: non si consegna.
      throw new HttpsError("failed-precondition", "Questa foto non appartiene all'allievo della valutazione.");
    }

    const file = bucket().file(percorso);
    let meta: {size?: string | number; contentType?: string};
    try {
      [meta] = await file.getMetadata();
    } catch (err) {
      if ((err as {code?: number})?.code === 404) return {vuota: true, mancante: true};
      throw new HttpsError("internal", "Non riesco a leggere la foto.");
    }
    if (Number(meta.size || 0) > MASSIMO_BYTE) {
      throw new HttpsError("resource-exhausted", "La foto è troppo grande per essere mostrata.");
    }
    const [buf] = await file.download();

    if (motivo !== "allievo") {
      await tracciaAccesso({
        chi: uid,
        azione: "visto",
        bersaglio: studentId,
        oggetto: "valutazione",
        dettaglio: `valutazione del ${dataValutazione(v)} (${motivo})`,
        unaVoltaPerOra: id,
      });
    }
    return {mime: String(meta.contentType || "image/jpeg"), base64: buf.toString("base64")};
  }
);

// ------------------------------------------------------------
// eliminaValutazione — la valutazione E le sue foto, solo il titolare
// ------------------------------------------------------------
const eliminaUna = async (
  id: string,
  v: Record<string, unknown>
): Promise<{foto: number}> => {
  const studentId = idValido(v.studentId);
  const percorsi = percorsiValutazione(v).filter((p) => percorsoDellAllievo(p, studentId));
  const foto = await cancellaFile(percorsi);
  await db().collection(VALUTAZIONI).doc(id).delete();
  return {foto};
};

export const eliminaValutazione = onCall({region: "europe-west1"}, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Devi essere autenticato.");
  const uid = request.auth.uid;
  const id = idValido((request.data ?? {}).assessmentId);
  await soloTitolareTracciato(uid, "eliminare una valutazione posturale", undefined, "valutazione");
  if (!id) throw new HttpsError("invalid-argument", "Valutazione non indicata.");

  const snap = await db().collection(VALUTAZIONI).doc(id).get();
  if (!snap.exists) throw new HttpsError("not-found", "Valutazione non trovata.");
  const v = snap.data() || {};
  try {
    const {foto} = await eliminaUna(id, v);
    await tracciaAccesso({
      chi: uid,
      azione: "eliminato",
      bersaglio: v.studentId,
      oggetto: "valutazione",
      dettaglio: `valutazione del ${dataValutazione(v)}, ${foto} foto cancellate`,
    });
    return {ok: true, foto};
  } catch (err) {
    if (err instanceof HttpsError) throw err;
    console.error("eliminaValutazione", err);
    throw new HttpsError("internal", "La valutazione non è stata eliminata del tutto. Riprova.");
  }
});

// ------------------------------------------------------------
// eliminaTutteValutazioni — il diritto all'oblio di un allievo
// ------------------------------------------------------------
export const eliminaTutteValutazioni = onCall(
  {region: "europe-west1", timeoutSeconds: 300},
  async (request) => {
    if (!request.auth) throw new HttpsError("unauthenticated", "Devi essere autenticato.");
    const uid = request.auth.uid;
    const studentId = idValido((request.data ?? {}).studentId);
    await soloTitolareTracciato(uid, "eliminare tutte le valutazioni posturali di un allievo", studentId, "valutazione");
    if (!studentId) throw new HttpsError("invalid-argument", "Allievo non indicato.");

    const q = await db().collection(VALUTAZIONI).where("studentId", "==", studentId).get();
    let valutazioni = 0;
    let foto = 0;
    for (const d of q.docs) {
      const r = await eliminaUna(d.id, d.data() || {});
      valutazioni++;
      foto += r.foto;
    }
    // Le foto rimaste orfane nella sua cartella: caricate e mai salvate
    // in una valutazione, o rimaste da cancellazioni di prima.
    const [restanti] = await bucket().getFiles({prefix: `${CARTELLA_POSTURA}${studentId}/`});
    foto += await cancellaFile(restanti.map((f) => f.name));

    await tracciaAccesso({
      chi: uid,
      azione: "eliminato",
      bersaglio: studentId,
      oggetto: "valutazione",
      dettaglio: `tutte le valutazioni: ${valutazioni} valutazioni, ${foto} foto cancellate`,
    });
    return {ok: true, valutazioni, foto};
  }
);

// ------------------------------------------------------------
// registraConsensoCartaceo — il consenso firmato su carta
// ------------------------------------------------------------
// L'allievo non sempre ha dato i consensi dall'app: in studio firma
// il modulo di carta. Il coach che lo segue (o il titolare) lo
// registra qui. Si aggiunge SOLO il consenso alle foto posturali,
// gli altri restano come sono; e resta scritto chi l'ha raccolto,
// quando, e su quale versione del testo.
// Se poi l'allievo revoca dall'app, vale la revoca.
export const registraConsensoCartaceo = onCall({region: "europe-west1"}, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Devi essere autenticato.");
  const uid = request.auth.uid;
  const studentId = idValido((request.data ?? {}).studentId);
  if (!studentId) throw new HttpsError("invalid-argument", "Allievo non indicato.");

  const [chi, allievo] = await Promise.all([leggiRichiedente(uid), leggiAllievo(studentId)]);
  const motivo = motivoAccessoPostura(chi, allievo);
  if (!motivo || motivo === "allievo") {
    await tracciaAccesso({
      chi: uid,
      azione: "tentato",
      bersaglio: studentId,
      oggetto: "consenso",
      tentativo: "registrare un consenso cartaceo",
      dettaglio: "registrare un consenso cartaceo: respinto, non segue questo allievo",
    });
    throw new HttpsError("permission-denied", "Puoi registrare il consenso solo per gli allievi che segui.");
  }
  if (allievo?.role !== "student") {
    throw new HttpsError("failed-precondition", "Il consenso si registra solo per un allievo.");
  }

  const adesso = admin.firestore.Timestamp.now();
  const registrazione = {
    fonte: "cartaceo",
    operatore: uid,
    quando: adesso,
    versioneTesto: VERSIONE_TESTO_CONSENSI,
  };
  await db().collection("consents").doc(studentId).set({
    choices: {posturalAI: true},
    cartaceo: {posturalAI: registrazione},
    history: {[`cartaceo_${Date.now()}`]: {choices: {posturalAI: true}, at: adesso, fonte: "cartaceo", operatore: uid}},
  }, {merge: true});

  await tracciaAccesso({
    chi: uid,
    azione: "registrato",
    bersaglio: studentId,
    oggetto: "consenso",
    dettaglio: `consenso firmato su carta, testo versione ${VERSIONE_TESTO_CONSENSI}`,
  });
  return {ok: true};
});

// ------------------------------------------------------------
// proteggiFotoPosturali — spegnere i link vecchi
// ------------------------------------------------------------
// Fino al 13 dicembre ogni foto si salvava col suo link permanente.
// Chi ha quel link vede la foto, qualunque cosa dicano le regole.
//
// Il link vale finché esiste il file con il suo «gettone». Cambiare
// il gettone NON basta in ogni caso: sull'emulatore il gettone nuovo si
// AGGIUNGE a quello vecchio, che resta valido (provato il 13 dicembre).
// Quindi qui non si toccano i gettoni: ogni foto con un link viene
// RICOPIATA in un file nuovo, senza gettone, con un nome nuovo nella
// stessa cartella; le valutazioni passano a puntare al file nuovo
// (come percorso, mai più come link); SOLO ALLA FINE si cancella il
// file vecchio. Il link vecchio punta a un file che non c'è più.
//
// L'ordine conta: se qualcosa si interrompe a metà, la foto originale
// è ancora al suo posto e la valutazione punta a una foto che esiste.
//
// Senza `conferma: true` conta soltanto e non tocca niente: è la
// prova a secco.

/** Il nome nuovo: stessa cartella e stessa vista, un suffisso casuale. */
const nomeProtetto = (p: string): string => {
  const barra = p.lastIndexOf("/");
  const punto = p.lastIndexOf(".");
  const base = punto > barra ? p.slice(0, punto) : p;
  const estensione = punto > barra ? p.slice(punto) : "";
  return `${base}_p${randomUUID().slice(0, 8)}${estensione}`;
};

const CAMPI_FOTO = [...Object.values(CAMPO_VISTA), "sideImageUrl"];

export const proteggiFotoPosturali = onCall(
  {region: "europe-west1", timeoutSeconds: 540, memory: "1GiB"},
  async (request) => {
    if (!request.auth) throw new HttpsError("unauthenticated", "Devi essere autenticato.");
    const uid = request.auth.uid;
    const conferma = (request.data ?? {}).conferma === true;
    await soloTitolareTracciato(uid, "proteggere le foto posturali", undefined, "valutazione");

    const [files] = await bucket().getFiles({prefix: CARTELLA_POSTURA});
    const conGettone = files.filter((f) => {
      const m = (f.metadata?.metadata || {}) as Record<string, unknown>;
      return !!m.firebaseStorageDownloadTokens;
    });
    const nomiConGettone = new Set(conGettone.map((f) => f.name));

    const valutazioni = await db().collection(VALUTAZIONI).get();
    const daAggiornare = valutazioni.docs.filter((d) => {
      const v = d.data() || {};
      return CAMPI_FOTO.some((campo) => {
        const val = v[campo];
        if (typeof val !== "string" || !val) return false;
        const p = percorsoFoto(val);
        return /^https?:\/\//i.test(val) || (!!p && nomiConGettone.has(p));
      });
    });

    const conto = {
      foto: files.length,
      fotoConLink: conGettone.length,
      valutazioni: valutazioni.size,
      valutazioniConLink: daAggiornare.length,
    };
    if (!conferma) return {provaASecco: true, ...conto};

    // 1. Ogni foto con un link: una copia nuova, senza gettone.
    const copia = new Map<string, string>();
    let errori = 0;
    for (const f of conGettone) {
      try {
        const [buf] = await f.download();
        const dest = nomeProtetto(f.name);
        await bucket().file(dest).save(buf, {
          resumable: false,
          contentType: String(f.metadata?.contentType || "image/jpeg"),
        });
        copia.set(f.name, dest);
      } catch (err) {
        errori++;
        console.error("Foto non ricopiata: resta com'era", f.name, err);
      }
    }

    // 2. Le valutazioni puntano alle copie, come percorso.
    let valutazioniAggiornate = 0;
    for (let i = 0; i < daAggiornare.length; i += 400) {
      const b = db().batch();
      let n = 0;
      for (const d of daAggiornare.slice(i, i + 400)) {
        const v = d.data() || {};
        const campi: Record<string, string> = {};
        for (const campo of CAMPI_FOTO) {
          const val = v[campo];
          const p = percorsoFoto(val);
          if (!p) continue;
          const dest = copia.get(p) || p;
          if (dest !== val) campi[campo] = dest;
        }
        if (Object.keys(campi).length) {
          b.update(d.ref, campi);
          n++;
        }
      }
      await b.commit();
      valutazioniAggiornate += n;
    }

    // 3. Solo adesso si cancellano gli originali: il loro link muore.
    let linkSpenti = 0;
    for (const vecchio of copia.keys()) {
      try {
        await bucket().file(vecchio).delete({ignoreNotFound: true});
        linkSpenti++;
      } catch (err) {
        errori++;
        console.error("Originale non cancellato", vecchio, err);
      }
    }

    await tracciaAccesso({
      chi: uid,
      azione: "modificato",
      oggetto: "valutazione",
      dettaglio: `foto protette: ${linkSpenti} link spenti, ${valutazioniAggiornate} valutazioni aggiornate` +
        (errori ? `, ${errori} da riprovare` : ""),
    });
    return {provaASecco: false, ...conto, linkSpenti, valutazioniAggiornate, errori};
  }
);
