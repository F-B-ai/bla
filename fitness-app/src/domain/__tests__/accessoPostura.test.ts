import {
  motivoAccessoPostura, puoVederePostura, chiSegue,
  percorsoFoto, percorsoVista, percorsiValutazione, percorsoDellAllievo,
} from '../accessoPostura';

// ============================================================
// 13 dicembre 2026 — CHI VEDE LA POSTURA
// ============================================================

const allievo = {
  id: 's1',
  assignedCollaboratorIds: ['coachA'],
  assignedManagerId: 'gius',
};

describe('chi può vedere foto e valutazioni posturali', () => {
  it('il titolare attivo vede tutto', () => {
    expect(motivoAccessoPostura({ uid: 'tit', role: 'owner' }, allievo)).toBe('titolare');
  });

  it('il titolare disattivato non vede niente', () => {
    expect(puoVederePostura({ uid: 'tit', role: 'owner', isActive: false }, allievo)).toBe(false);
  });

  it("l'allievo vede le proprie", () => {
    expect(motivoAccessoPostura({ uid: 's1', role: 'student' }, allievo)).toBe('allievo');
  });

  it("un altro allievo no", () => {
    expect(puoVederePostura({ uid: 's2', role: 'student' }, allievo)).toBe(false);
  });

  it('il coach assegnato vede', () => {
    expect(motivoAccessoPostura({ uid: 'coachA', role: 'collaborator' }, allievo)).toBe('coach assegnato');
  });

  it('il manager responsabile vede', () => {
    expect(motivoAccessoPostura({ uid: 'gius', role: 'manager' }, allievo)).toBe('coach assegnato');
  });

  it('un coach NON assegnato no — anche se è staff', () => {
    expect(puoVederePostura({ uid: 'coachB', role: 'collaborator' }, allievo)).toBe(false);
  });

  it('un manager che non segue quell\'allievo no', () => {
    expect(puoVederePostura({ uid: 'altroManager', role: 'manager' }, allievo)).toBe(false);
  });

  it('il vecchio campo assignedCollaboratorId vale ancora', () => {
    expect(puoVederePostura({ uid: 'vecchio', role: 'collaborator' }, { id: 's3', assignedCollaboratorId: 'vecchio' })).toBe(true);
  });

  it('un coach assegnato ma disattivato no', () => {
    expect(puoVederePostura({ uid: 'coachA', role: 'collaborator', isActive: false }, allievo)).toBe(false);
  });

  it('un allievo che compare per errore tra i coach non diventa staff', () => {
    expect(puoVederePostura({ uid: 'x', role: 'student' }, { id: 's4', assignedCollaboratorIds: ['x'] })).toBe(false);
  });

  it('dati rotti o mancanti: no, senza cadere', () => {
    expect(puoVederePostura(null, allievo)).toBe(false);
    expect(puoVederePostura({ uid: 'tit', role: 'owner' }, null)).toBe(false);
    expect(puoVederePostura({ uid: '', role: 'owner' }, allievo)).toBe(false);
    expect(chiSegue({ id: 's', assignedCollaboratorIds: 'non-un-elenco' as never })).toEqual([]);
  });

  it('chi segue: senza doppioni e senza vuoti', () => {
    expect(chiSegue({ id: 's', assignedCollaboratorIds: ['a', '', 'a'], assignedCollaboratorId: 'a', assignedManagerId: 'm' })).toEqual(['a', 'm']);
  });
});

describe('dove sta una foto', () => {
  const link = 'https://firebasestorage.googleapis.com/v0/b/essere-3fe6f.firebasestorage.app/o/postural%2Fs1%2Ffront_1700000000000.jpg?alt=media&token=abc-123';

  it('dal vecchio link si ricava il percorso, senza il gettone', () => {
    expect(percorsoFoto(link)).toBe('postural/s1/front_1700000000000.jpg');
  });

  it('un percorso resta un percorso', () => {
    expect(percorsoFoto('postural/s1/back_1.jpg')).toBe('postural/s1/back_1.jpg');
  });

  it('fuori dalla cartella della postura: niente', () => {
    expect(percorsoFoto('bia/s1/front.jpg')).toBeNull();
    expect(percorsoFoto('https://firebasestorage.googleapis.com/v0/b/x/o/patti%2Fs1%2Fpatto.pdf?alt=media')).toBeNull();
    expect(percorsoFoto('https://esempio.it/foto.jpg')).toBeNull();
  });

  it('niente risalite di cartella', () => {
    expect(percorsoFoto('postural/s1/../../patti/s1/patto.pdf')).toBeNull();
    expect(percorsoFoto('postural//x.jpg')).toBeNull();
  });

  it('vuoti e tipi sbagliati: niente', () => {
    expect(percorsoFoto('')).toBeNull();
    expect(percorsoFoto(undefined)).toBeNull();
    expect(percorsoFoto(42)).toBeNull();
  });

  it('la vista laterale sinistra legge anche il vecchio campo sideImageUrl', () => {
    expect(percorsoVista({ sideImageUrl: 'postural/s1/side_1.jpg' }, 'side_left')).toBe('postural/s1/side_1.jpg');
    expect(percorsoVista({ sideImageUrl: 'postural/s1/side_1.jpg' }, 'side_right')).toBeNull();
  });

  it('tutte le foto di una valutazione, senza doppioni', () => {
    expect(percorsiValutazione({
      frontImageUrl: link,
      backImageUrl: 'postural/s1/back_1.jpg',
      sideLeftImageUrl: '',
      sideRightImageUrl: 'postural/s1/back_1.jpg',
    })).toEqual(['postural/s1/front_1700000000000.jpg', 'postural/s1/back_1.jpg']);
  });

  it("il percorso deve stare nella cartella di quell'allievo", () => {
    expect(percorsoDellAllievo('postural/s1/front.jpg', 's1')).toBe(true);
    expect(percorsoDellAllievo('postural/s10/front.jpg', 's1')).toBe(false);
    expect(percorsoDellAllievo('postural/s1/front.jpg', '')).toBe(false);
  });
});
